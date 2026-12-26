// ═══════════════════════════════════════════════════════════════
// FootStats — ML Inference Engine (Kafka Consumer + BullMQ Worker)
// ═══════════════════════════════════════════════════════════════
//
// Listens on the `ml.inference.trigger` Kafka topic. For each
// trigger message:
//
//   1. Load the match from PostgreSQL (team ELOs, pre-match λ).
//   2. If pre-match predictions don't exist, run the Poisson model.
//   3. Run the live win-probability engine (recalculate every trigger).
//   4. Run the momentum calculator using recent events.
//   5. Persist:
//        - match.predictions (JSONB) ← pre-match + live
//        - match_probability_ticks (time-series row)
//        - match_momentum_ticks     (time-series row)
//   6. Publish prediction delta to Redis channel for WebSocket push.
//

import { createConsumer } from '../infra/kafka';
import { getRedis } from '../infra/redis';
import { query, queryOne } from '@footstats/db';
import { KafkaTopics, RedisChannels } from '@footstats/shared-types';
import type { EachMessagePayload } from 'kafkajs';

import {
  runPoissonModel,
  calibrateLeagueParameters,
  MODEL_VERSION,
} from './poisson';
import { calculateLiveWinProbability, defaultTeamRatings } from './live-probability';
import { calculateMomentum, type MomentumEvent, type MatchStats as MomentumMatchStats } from './momentum';

// ─── Types ───────────────────────────────────────────────────

interface InferenceTrigger {
  matchProviderId: string;
  providerName?: string;
  minute: number;
  homeScore: number;
  awayScore: number;
  stats?: Record<string, unknown> | null;
  triggerReason: 'NEW_MATCH' | 'STATE_CHANGE';
  timestamp: string;
}

interface DbMatch {
  id: string;
  competition_id: string | null;
  season_id: string | null;
  competition_name: string | null;
  home_team_id: string;
  away_team_id: string;
  status: string;
  minute: number | null;
  added_time: number;
  home_score: number;
  away_score: number;
  predictions: Record<string, unknown> | null;
  stats: Record<string, unknown> | null;
  home_elo: number;
  away_elo: number;
}

interface DbEvent {
  event_type: string;
  minute: number;
  added_time: number;
  is_home: boolean | null;
}

// ─── Consumer Group ──────────────────────────────────────────

const ML_CONSUMER_GROUP = 'footstats-ml-inference';

// ─── League Average Goals ────────────────────────────────────

/**
 * Hardcoded league averages (goals per match, home + away combined).
 * In Phase 5, these will be computed dynamically from the DB.
 */
const LEAGUE_AVG_GOALS: Record<string, number> = {
  default: 2.65,
  'Premier League': 2.80,
  'La Liga': 2.60,
  'Serie A': 2.55,
  'Bundesliga': 3.10,
  'Ligue 1': 2.60,
  'Champions League': 2.85,
};

function getLeagueAvg(competitionName?: string | null): number {
  if (competitionName && LEAGUE_AVG_GOALS[competitionName]) {
    return LEAGUE_AVG_GOALS[competitionName]!;
  }
  return LEAGUE_AVG_GOALS['default']!;
}

// ─── Post-Match Rating Recompute ─────────────────────────────

const FINISHED_STATUSES = new Set(['FT', 'AET', 'AP']);
const ELO_K_FACTOR = 32;
const ROLLING_MATCH_WINDOW = 20;

/** In-memory guard to prevent duplicate rating recomputes for the same FT match. */
const recomputedMatchIds = new Set<string>();

/** Cached table column sets so recompute adapts cleanly to the live DB schema. */
let tableColumnsCache: Map<string, Set<string>> | null = null;

async function getTableColumns(tableName: string): Promise<Set<string>> {
  if (!tableColumnsCache) {
    tableColumnsCache = new Map();
  }
  const cached = tableColumnsCache.get(tableName);
  if (cached) return cached;

  const rows = await query<{ column_name: string }>(`
    SELECT column_name
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = $1
  `, [tableName]);

  const cols = new Set(rows.map((r) => r.column_name));
  tableColumnsCache.set(tableName, cols);
  return cols;
}

/**
 * World Football Elo goal-margin multiplier.
 */
function goalMarginMultiplier(goalDiff: number): number {
  const absDiff = Math.abs(goalDiff);
  if (absDiff <= 1) return 1.0;
  if (absDiff === 2) return 1.5;
  return (11 + absDiff) / 8;
}

function clampRating(value: number, min = 0.3, max = 3.0): number {
  return Math.round(Math.min(max, Math.max(min, value)) * 1000) / 1000;
}

interface RollingStrength {
  attackRating: number;
  defenceRating: number;
  matchesPlayed: number;
}

async function computeRollingTeamStrength(
  teamId: string,
  leagueAvgGoals: number,
  competitionId: string | null,
): Promise<RollingStrength> {
  const halfAvg = Math.max(leagueAvgGoals / 2, 0.5);

  const rows = await query<{
    home_team_id: string;
    home_score: number;
    away_score: number;
  }>(`
    SELECT home_team_id, home_score, away_score
    FROM matches
    WHERE (home_team_id = $1 OR away_team_id = $1)
      AND status IN ('FT', 'AET', 'AP')
      AND home_score IS NOT NULL
      AND away_score IS NOT NULL
      AND ($2::uuid IS NULL OR competition_id = $2::uuid)
    ORDER BY kickoff_at DESC
    LIMIT $3
  `, [teamId, competitionId, ROLLING_MATCH_WINDOW]);

  if (rows.length === 0) {
    return { attackRating: 1.0, defenceRating: 1.0, matchesPlayed: 0 };
  }

  let scored = 0;
  let conceded = 0;
  for (const row of rows) {
    if (row.home_team_id === teamId) {
      scored += Number(row.home_score);
      conceded += Number(row.away_score);
    } else {
      scored += Number(row.away_score);
      conceded += Number(row.home_score);
    }
  }

  const avgScored = scored / rows.length;
  const avgConceded = conceded / rows.length;

  return {
    attackRating: clampRating(avgScored / halfAvg),
    // Higher defenceRating means stronger defence (poisson.ts divides by defenceRating)
    defenceRating: clampRating(halfAvg / Math.max(avgConceded, 0.25)),
    matchesPlayed: rows.length,
  };
}

async function upsertTeamSeasonRating(
  teamId: string,
  competitionId: string,
  seasonId: string,
  elo: number,
  strength: RollingStrength,
): Promise<void> {
  const cols = await getTableColumns('team_season_ratings');
  if (cols.size === 0) return;

  const insertCols: string[] = ['team_id'];
  const values: unknown[] = [teamId];
  const updateClauses: string[] = [];

  if (cols.has('competition_id')) {
    insertCols.push('competition_id');
    values.push(competitionId);
  }
  if (cols.has('season_id')) {
    insertCols.push('season_id');
    values.push(seasonId);
  }
  if (cols.has('elo_rating')) {
    insertCols.push('elo_rating');
    values.push(elo);
    updateClauses.push('elo_rating = EXCLUDED.elo_rating');
  } else if (cols.has('elo')) {
    insertCols.push('elo');
    values.push(elo);
    updateClauses.push('elo = EXCLUDED.elo');
  }
  if (cols.has('attack_rating')) {
    insertCols.push('attack_rating');
    values.push(strength.attackRating);
    updateClauses.push('attack_rating = EXCLUDED.attack_rating');
  }
  if (cols.has('defence_rating')) {
    insertCols.push('defence_rating');
    values.push(strength.defenceRating);
    updateClauses.push('defence_rating = EXCLUDED.defence_rating');
  } else if (cols.has('defense_rating')) {
    insertCols.push('defense_rating');
    values.push(strength.defenceRating);
    updateClauses.push('defense_rating = EXCLUDED.defense_rating');
  }
  if (cols.has('matches_played')) {
    insertCols.push('matches_played');
    values.push(strength.matchesPlayed);
    updateClauses.push('matches_played = EXCLUDED.matches_played');
  }
  if (cols.has('updated_at')) {
    updateClauses.push('updated_at = NOW()');
  }

  const conflictCols: string[] = ['team_id'];
  if (cols.has('competition_id')) conflictCols.push('competition_id');
  if (cols.has('season_id')) conflictCols.push('season_id');

  const placeholders = values.map((_, idx) => `$${idx + 1}`).join(', ');
  const sql = `
    INSERT INTO team_season_ratings (${insertCols.join(', ')})
    VALUES (${placeholders})
    ON CONFLICT (${conflictCols.join(', ')})
    DO UPDATE SET ${updateClauses.join(', ')}
  `;

  await query(sql, values);
}

async function appendTeamEloHistory(
  teamId: string,
  matchId: string,
  newElo: number,
  eloDelta: number,
): Promise<void> {
  const cols = await getTableColumns('team_elo_history');
  if (cols.size === 0) return;

  const insertCols: string[] = [];
  const values: unknown[] = [];

  if (cols.has('team_id')) {
    insertCols.push('team_id');
    values.push(teamId);
  }
  if (cols.has('match_id')) {
    insertCols.push('match_id');
    values.push(matchId);
  }
  if (cols.has('elo')) {
    insertCols.push('elo');
    values.push(newElo);
  } else if (cols.has('elo_rating')) {
    insertCols.push('elo_rating');
    values.push(newElo);
  }
  if (cols.has('elo_delta')) {
    insertCols.push('elo_delta');
    values.push(eloDelta);
  } else if (cols.has('delta')) {
    insertCols.push('delta');
    values.push(eloDelta);
  }
  if (cols.has('time')) {
    insertCols.push('time');
    values.push(new Date().toISOString());
  } else if (cols.has('recorded_at')) {
    insertCols.push('recorded_at');
    values.push(new Date().toISOString());
  }

  if (insertCols.length === 0) return;

  const placeholders = values.map((_, idx) => `$${idx + 1}`).join(', ');
  await query(
    `INSERT INTO team_elo_history (${insertCols.join(', ')})
     VALUES (${placeholders})
     ON CONFLICT DO NOTHING`,
    values,
  );
}

/**
 * Recompute Elo ratings and rolling attack/defence strengths for both teams
 * when a match finishes (`FT`, `AET`, `AP`). Updates `teams.current_elo`,
 * upserts `team_season_ratings`, and appends to `team_elo_history` if present.
 */
async function recomputeTeamSeasonRatings(
  match: DbMatch,
  homeScore: number,
  awayScore: number,
  leagueAvgGoals: number,
): Promise<boolean> {
  const homeElo = match.home_elo ?? 1500;
  const awayElo = match.away_elo ?? 1500;

  const expectedHome = 1 / (1 + Math.pow(10, (awayElo - homeElo) / 400));
  const expectedAway = 1 - expectedHome;

  const actualHome = homeScore > awayScore ? 1 : homeScore === awayScore ? 0.5 : 0;
  const actualAway = 1 - actualHome;

  const marginMult = goalMarginMultiplier(homeScore - awayScore);
  const homeDelta = Math.round(ELO_K_FACTOR * marginMult * (actualHome - expectedHome));
  const awayDelta = Math.round(ELO_K_FACTOR * marginMult * (actualAway - expectedAway));

  const newHomeElo = Math.max(800, homeElo + homeDelta);
  const newAwayElo = Math.max(800, awayElo + awayDelta);

  await query(`UPDATE teams SET current_elo = $1, updated_at = NOW() WHERE id = $2`, [
    newHomeElo,
    match.home_team_id,
  ]);
  await query(`UPDATE teams SET current_elo = $1, updated_at = NOW() WHERE id = $2`, [
    newAwayElo,
    match.away_team_id,
  ]);

  const [homeStrength, awayStrength] = await Promise.all([
    computeRollingTeamStrength(match.home_team_id, leagueAvgGoals, match.competition_id),
    computeRollingTeamStrength(match.away_team_id, leagueAvgGoals, match.competition_id),
  ]);

  if (match.competition_id && match.season_id) {
    try {
      await Promise.all([
        upsertTeamSeasonRating(
          match.home_team_id,
          match.competition_id,
          match.season_id,
          newHomeElo,
          homeStrength,
        ),
        upsertTeamSeasonRating(
          match.away_team_id,
          match.competition_id,
          match.season_id,
          newAwayElo,
          awayStrength,
        ),
      ]);
    } catch (err) {
      console.warn(`[ML] Failed to upsert team_season_ratings for match ${match.id}:`, err);
    }
  }

  try {
    await Promise.all([
      appendTeamEloHistory(match.home_team_id, match.id, newHomeElo, homeDelta),
      appendTeamEloHistory(match.away_team_id, match.id, newAwayElo, awayDelta),
    ]);
  } catch (err) {
    console.warn(`[ML] Failed to append team_elo_history for match ${match.id}:`, err);
  }

  console.log(
    `[ML] ★ Recomputed ratings for FT match ${match.id} | ` +
    `homeElo=${homeElo}→${newHomeElo} (${homeDelta >= 0 ? '+' : ''}${homeDelta}) | ` +
    `awayElo=${awayElo}→${newAwayElo} (${awayDelta >= 0 ? '+' : ''}${awayDelta})`,
  );

  return true;
}

// ─── Main Inference Handler ──────────────────────────────────

async function handleInferenceTrigger(payload: EachMessagePayload): Promise<void> {
  const { message } = payload;
  if (!message.value) return;

  let trigger: InferenceTrigger;
  try {
    trigger = JSON.parse(message.value.toString()) as InferenceTrigger;
  } catch {
    console.warn('[ML] Failed to parse inference trigger');
    return;
  }

  const { matchProviderId, providerName, minute, homeScore, awayScore, triggerReason } = trigger;

  try {
    // ── 1. Load match from DB ──────────────────────────────
    const match = await queryOne<DbMatch>(`
      SELECT
        m.id, m.competition_id, m.season_id,
        c.name AS competition_name,
        m.home_team_id, m.away_team_id,
        m.status, m.minute, m.added_time,
        m.home_score, m.away_score,
        m.predictions, m.stats,
        ht.current_elo AS home_elo,
        at2.current_elo AS away_elo
      FROM matches m
      LEFT JOIN competitions c ON c.id = m.competition_id
      JOIN teams ht  ON ht.id  = m.home_team_id
      JOIN teams at2 ON at2.id = m.away_team_id
      WHERE m.id::text = $1
         OR ($2::text IS NOT NULL AND m.provider_ids->>$2 = $1)
         OR (
           $2::text IS NULL
           AND jsonb_typeof(m.provider_ids) = 'object'
           AND EXISTS (
             SELECT 1
             FROM jsonb_each_text(m.provider_ids) AS kv
             WHERE kv.value = $1
           )
         )
    `, [String(matchProviderId), providerName || null]);

    if (!match) {
      console.warn(`[ML] Match not found for trigger: ${matchProviderId}`);
      return;
    }

    const matchId = match.id;

    // ── 2. Build team ratings ──────────────────────────────
    const homeRatings = defaultTeamRatings(match.home_elo ?? 1500);
    const awayRatings = defaultTeamRatings(match.away_elo ?? 1500);

    // Count in-game red cards from recent events
    const recentEvents = await query<DbEvent>(`
      SELECT event_type, minute, added_time, is_home
      FROM match_events
      WHERE match_id = $1
      ORDER BY minute ASC, added_time ASC
    `, [matchId]);

    const homeRedCards = recentEvents.filter(
      (e) => e.is_home === true && ['RED_CARD', 'SECOND_YELLOW'].includes(e.event_type),
    ).length;
    const awayRedCards = recentEvents.filter(
      (e) => e.is_home === false && ['RED_CARD', 'SECOND_YELLOW'].includes(e.event_type),
    ).length;

    const calibration = match.competition_id
      ? await calibrateLeagueParameters(match.competition_id)
      : null;

    const leagueAvg =
      calibration && calibration.source === 'calibrated'
        ? calibration.leagueAvgGoals
        : getLeagueAvg(match.competition_name);

    // ── 3. Pre-match Poisson model ─────────────────────────
    // Run only once per match (or on NEW_MATCH trigger)
    const existingPredictions = match.predictions as {
      preMatch?: Record<string, unknown>;
      live?: Record<string, unknown>;
      ratingsRecomputed?: boolean;
      ratingsRecomputedAt?: string;
    } | null;

    let preMatchPrediction = existingPredictions?.preMatch ?? null;

    if (!preMatchPrediction || triggerReason === 'NEW_MATCH') {
      const poissonResult = runPoissonModel({
        home: homeRatings,
        away: awayRatings,
        leagueAvgGoals: leagueAvg,
        homeAdvantage: calibration?.homeAdvantage,
        rho: calibration?.rho,
        homeRedCards: 0,
        awayRedCards: 0,
      });
      preMatchPrediction = poissonResult as unknown as Record<string, unknown>;
    }

    // ── 4. Live win probability ────────────────────────────
    const preMatch = preMatchPrediction as {
      lambdaHome?: number;
      lambdaAway?: number;
    };

    const liveProb = calculateLiveWinProbability({
      baselineLambdaHome: preMatch.lambdaHome ?? 1.35,
      baselineLambdaAway: preMatch.lambdaAway ?? 1.10,
      homeScore: homeScore ?? match.home_score,
      awayScore: awayScore ?? match.away_score,
      minute: minute ?? match.minute ?? 0,
      addedTime: match.added_time,
      period: match.status,
      homeRedCards,
      awayRedCards,
      triggerEvent: triggerReason,
    });

    // ── 5. Momentum ────────────────────────────────────────
    const momentumEvents: MomentumEvent[] = recentEvents.map((e) => ({
      eventType: e.event_type,
      minute: e.minute,
      addedTime: e.added_time,
      teamSide: e.is_home ? 'home' : 'away',
    }));

    const matchStatsRaw = (trigger.stats ?? match.stats) as {
      home?: Partial<MomentumMatchStats['home']>;
      away?: Partial<MomentumMatchStats['away']>;
    } | null;

    const momentumStats: MomentumMatchStats = {
      home: matchStatsRaw?.home ?? {},
      away: matchStatsRaw?.away ?? {},
    };

    const momentum = calculateMomentum(
      momentumEvents,
      momentumStats,
      minute ?? match.minute ?? 0,
    );

    // ── 5b. Recompute team_season_ratings on FT/AET/AP ─────
    let ratingsRecomputed = existingPredictions?.ratingsRecomputed === true;
    let ratingsRecomputedAt = existingPredictions?.ratingsRecomputedAt;

    if (
      FINISHED_STATUSES.has(match.status) &&
      !ratingsRecomputed &&
      !recomputedMatchIds.has(matchId)
    ) {
      recomputedMatchIds.add(matchId);
      try {
        const didRecompute = await recomputeTeamSeasonRatings(
          match,
          homeScore ?? match.home_score,
          awayScore ?? match.away_score,
          leagueAvg,
        );
        if (didRecompute) {
          ratingsRecomputed = true;
          ratingsRecomputedAt = new Date().toISOString();
        }
      } catch (err) {
        recomputedMatchIds.delete(matchId);
        console.error(`[ML] Failed to recompute ratings for ${matchId}:`, err);
      }
    }

    // ── 6. Persist predictions to match row ───────────────
    const updatedPredictions: Record<string, unknown> = {
      preMatch: preMatchPrediction,
      live: {
        homeWin: liveProb.homeWin,
        draw: liveProb.draw,
        awayWin: liveProb.awayWin,
        updatedAt: liveProb.updatedAt,
        triggerEvent: liveProb.triggerEvent,
      },
      ...(ratingsRecomputed
        ? {
            ratingsRecomputed: true,
            ratingsRecomputedAt: ratingsRecomputedAt ?? new Date().toISOString(),
          }
        : {}),
    };

    await query(`
      UPDATE matches
      SET predictions = $1::jsonb,
          updated_at  = NOW()
      WHERE id = $2
    `, [JSON.stringify(updatedPredictions), matchId]);

    // ── 7. Write probability tick (time-series) ────────────
    await query(`
      INSERT INTO match_probability_ticks (
        match_id, time, minute,
        home_win_prob, draw_prob, away_win_prob,
        home_xg_live, away_xg_live,
        trigger_event, model_version
      ) VALUES (
        $1, NOW(), $2,
        $3, $4, $5,
        $6, $7,
        $8, $9
      )
      ON CONFLICT DO NOTHING
    `, [
      matchId,
      minute ?? match.minute,
      liveProb.homeWin,
      liveProb.draw,
      liveProb.awayWin,
      liveProb.homeXgLive,
      liveProb.awayXgLive,
      triggerReason,
      MODEL_VERSION,
    ]);

    // ── 8. Write momentum tick (time-series) ───────────────
    await query(`
      INSERT INTO match_momentum_ticks (
        match_id, time, minute,
        momentum_home, momentum_away,
        pressure_home, pressure_away,
        dominant_team
      ) VALUES (
        $1, NOW(), $2,
        $3, $4,
        $5, $6,
        $7
      )
      ON CONFLICT DO NOTHING
    `, [
      matchId,
      minute ?? match.minute,
      momentum.momentumHome,
      momentum.momentumAway,
      momentum.pressureHome,
      momentum.pressureAway,
      momentum.dominantTeam,
    ]);

    // ── 9. Publish to Redis for WebSocket bridge ───────────
    const redis = getRedis();
    const predictionPayload = {
      matchId,
      version: Date.now(),
      timestamp: new Date().toISOString(),
      predictions: updatedPredictions,
      momentum: {
        momentumHome: momentum.momentumHome,
        momentumAway: momentum.momentumAway,
        pressureHome: momentum.pressureHome,
        pressureAway: momentum.pressureAway,
        dominantTeam: momentum.dominantTeam,
      },
    };

    await redis.publish(
      RedisChannels.matchPredictions(matchId),
      JSON.stringify(predictionPayload),
    );

    console.log(
      `[ML] ✓ ${matchId} | minute=${minute} | ` +
      `home=${(liveProb.homeWin * 100).toFixed(1)}% ` +
      `draw=${(liveProb.draw * 100).toFixed(1)}% ` +
      `away=${(liveProb.awayWin * 100).toFixed(1)}% | ` +
      `momentum=${momentum.momentumHome}/${momentum.momentumAway}`,
    );
  } catch (err) {
    console.error(`[ML] Error processing inference trigger for ${matchProviderId}:`, err);
  }
}

// ─── Consumer Starter ────────────────────────────────────────

/**
 * Start the ML inference Kafka consumer.
 * Called from the ingestion orchestrator.
 */
export async function startMlInferenceConsumer(): Promise<void> {
  await createConsumer(
    ML_CONSUMER_GROUP,
    [KafkaTopics.ML_INFERENCE_TRIGGER],
    handleInferenceTrigger,
  );
  console.log('[ML] Inference consumer started — listening on ml.inference.trigger');
}
