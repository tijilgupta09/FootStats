// ═══════════════════════════════════════════════════════════════
// FootStats — Kafka Consumers (Delta → DB + Redis)
// ═══════════════════════════════════════════════════════════════
//
// Consume events from Kafka topics and persist to PostgreSQL.
// Also handles standings updates and ML inference results.
//

import { createConsumer } from '../infra/kafka';
import { KafkaTopics } from '@footstats/shared-types';
import { query, queryOne, transaction } from '@footstats/db';
import type { EachMessagePayload } from 'kafkajs';

const CONSUMER_GROUP = 'footstats-db-writers';
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type MatchStateDeltaPayload = {
  matchProviderId: string;
  providerName?: string;
  isNewMatch: boolean;
  status: string;
  minute: number | null;
  addedTime: number;
  homeScore: number;
  awayScore: number;
  homeHtScore: number | null;
  awayHtScore: number | null;
  stats: Record<string, unknown> | null;
  lineups: Record<string, unknown> | null;
  competitionProvId?: string;
  competitionName?: string;
  homeTeamProvId?: string;
  homeTeamName?: string;
  awayTeamProvId?: string;
  awayTeamName?: string;
  kickoffAt?: string;
  timestamp: string;
};

interface TxClient {
  query(text: string, values?: unknown[]): Promise<{ rows: unknown[] }>;
}

function isUuid(value: string): boolean {
  return UUID_REGEX.test(value);
}

async function queryOneWithClient<T>(
  client: TxClient,
  sql: string,
  params: unknown[],
): Promise<T | null> {
  const res = await client.query(sql, params);
  return (res.rows[0] as T | undefined) ?? null;
}

async function resolveEntityId(
  client: TxClient,
  entityType: 'TEAM' | 'COMPETITION',
  table: 'teams' | 'competitions',
  identifier?: string,
  providerName?: string,
  fallbackName?: string,
): Promise<string | null> {
  if (!identifier && !fallbackName) return null;
  if (identifier && isUuid(identifier)) return identifier;

  if (identifier) {
    if (providerName) {
      const aliased = await queryOneWithClient<{ internal_id: string }>(
        client,
        `SELECT internal_id
         FROM entity_aliases
         WHERE entity_type = $1
           AND external_id = $2
           AND provider = $3
         ORDER BY verified DESC, confidence DESC
         LIMIT 1`,
        [entityType, identifier, providerName],
      );
      if (aliased) return aliased.internal_id;
    }

    const anyAlias = await queryOneWithClient<{ internal_id: string }>(
      client,
      `SELECT internal_id
       FROM entity_aliases
       WHERE entity_type = $1
         AND external_id = $2
       ORDER BY verified DESC, confidence DESC
       LIMIT 1`,
      [entityType, identifier],
    );
    if (anyAlias) return anyAlias.internal_id;
  }

  const lookupId = identifier ?? fallbackName ?? '';
  const lookupName = fallbackName ?? identifier ?? '';
  const row = await queryOneWithClient<{ id: string }>(
    client,
    `SELECT id
     FROM ${table}
     WHERE UPPER(code) = UPPER($1)
        OR ($3::text IS NOT NULL AND metadata->'provider_ids'->>$3 = $1)
        OR LOWER(name) = LOWER($2)
        OR LOWER(short_name) = LOWER($2)
     ORDER BY
       CASE
         WHEN UPPER(code) = UPPER($1) THEN 0
         WHEN $3::text IS NOT NULL AND metadata->'provider_ids'->>$3 = $1 THEN 1
         WHEN LOWER(name) = LOWER($2) THEN 2
         ELSE 3
       END
     LIMIT 1`,
    [lookupId, lookupName, providerName ?? null],
  );

  return row?.id ?? null;
}

async function resolveTeamId(
  client: TxClient,
  identifier: string,
  providerName?: string,
  teamName?: string,
): Promise<string | null> {
  if (!identifier) return null;
  return resolveEntityId(client, 'TEAM', 'teams', identifier, providerName, teamName);
}

async function resolveCompetitionId(
  client: TxClient,
  identifier?: string,
  providerName?: string,
  competitionName?: string,
): Promise<string | null> {
  return resolveEntityId(
    client,
    'COMPETITION',
    'competitions',
    identifier,
    providerName,
    competitionName,
  );
}

async function resolveSeasonId(
  client: TxClient,
  competitionId: string,
  seasonId?: string,
): Promise<string | null> {
  if (seasonId && isUuid(seasonId)) return seasonId;
  const row = await queryOneWithClient<{ id: string }>(
    client,
    `SELECT id
     FROM seasons
     WHERE competition_id = $1
     ORDER BY is_current DESC, start_date DESC
     LIMIT 1`,
    [competitionId],
  );
  return row?.id ?? null;
}

function parseSimulatedMatchId(matchProviderId: string): {
  competitionProvId: string;
  homeTeamProvId: string;
  awayTeamProvId: string;
} | null {
  const match = /^(?:sim|fix)_([A-Z0-9]+)_([A-Z0-9]+)_([A-Z0-9]+)(?:_\d+)?$/.exec(
    matchProviderId,
  );
  if (!match) return null;
  return {
    competitionProvId: match[1]!,
    homeTeamProvId: match[2]!,
    awayTeamProvId: match[3]!,
  };
}

/**
 * Start all Kafka consumers for the API Gateway.
 * Each consumer writes to PostgreSQL and/or updates Redis.
 */
export async function startKafkaConsumers(): Promise<void> {
  // ─── Match State Delta Consumer ──────────────────────────
  await createConsumer(
    `${CONSUMER_GROUP}-state`,
    [KafkaTopics.MATCH_STATE_DELTA],
    handleMatchStateDelta,
  );

  // ─── Match Events Consumer ───────────────────────────────
  await createConsumer(
    `${CONSUMER_GROUP}-events`,
    [KafkaTopics.MATCH_EVENTS],
    handleMatchEvent,
  );

  // ─── Standings Update Consumer ───────────────────────────
  await createConsumer(
    `${CONSUMER_GROUP}-standings`,
    [KafkaTopics.STANDINGS_UPDATE],
    handleStandingsUpdate,
  );

  console.log('[KafkaConsumers] All consumers started');
}

/**
 * Upsert a live match state delta into PostgreSQL.
 * Updates existing rows or inserts a new match row if not yet persisted.
 */
export async function upsertLiveMatch(delta: MatchStateDeltaPayload): Promise<string | null> {
  const matchId = delta.matchProviderId;
  const providerName = delta.providerName ?? 'mock';
  const isFinished = ['FT', 'AET', 'AP'].includes(delta.status);

  return transaction(async (client) => {
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
      `${providerName}:${matchId}`,
    ]);

    const updateRes = await client.query(
      `UPDATE matches SET
        status = $1,
        minute = $2,
        added_time = $3,
        home_score = $4,
        away_score = $5,
        home_ht_score = COALESCE($6, home_ht_score),
        away_ht_score = COALESCE($7, away_ht_score),
        stats = COALESCE($8::jsonb, stats),
        lineups = COALESCE($9::jsonb, lineups),
        state_version = state_version + 1,
        updated_at = NOW()
      WHERE id::text = $10
        OR provider_ids->>$11 = $10
      RETURNING id`,
      [
        delta.status,
        delta.minute,
        delta.addedTime,
        delta.homeScore,
        delta.awayScore,
        delta.homeHtScore,
        delta.awayHtScore,
        delta.stats ? JSON.stringify(delta.stats) : null,
        delta.lineups ? JSON.stringify(delta.lineups) : null,
        matchId,
        providerName,
      ],
    );

    if (updateRes.rows.length > 0) {
      const internalId = (updateRes.rows[0] as { id: string }).id;
      if (isFinished) {
        await client.query(
          `UPDATE matches SET
            home_ft_score = home_score,
            away_ft_score = away_score
          WHERE id = $1
            AND home_ft_score IS NULL`,
          [internalId],
        );
      }
      return internalId;
    }

    const parsed = parseSimulatedMatchId(matchId);
    const compProvId = delta.competitionProvId ?? parsed?.competitionProvId;
    const homeProvId = delta.homeTeamProvId ?? parsed?.homeTeamProvId;
    const awayProvId = delta.awayTeamProvId ?? parsed?.awayTeamProvId;

    const competitionId = await resolveCompetitionId(
      client,
      compProvId,
      providerName,
      delta.competitionName,
    );
    if (!competitionId) {
      console.warn(
        `[KafkaConsumer:state] Unresolved competition for live match ${matchId} (${compProvId ?? delta.competitionName ?? 'unknown'})`,
      );
      return null;
    }

    const seasonId = await resolveSeasonId(client, competitionId);
    const homeTeamId = homeProvId
      ? await resolveTeamId(client, homeProvId, providerName, delta.homeTeamName)
      : null;
    const awayTeamId = awayProvId
      ? await resolveTeamId(client, awayProvId, providerName, delta.awayTeamName)
      : null;

    if (!seasonId || !homeTeamId || !awayTeamId) {
      console.warn(
        `[KafkaConsumer:state] Skipping insert for ${matchId}: unresolved season=${seasonId ?? 'null'}, home=${homeProvId ?? 'null'}->${homeTeamId ?? 'null'}, away=${awayProvId ?? 'null'}->${awayTeamId ?? 'null'}`,
      );
      return null;
    }

    const kickoffAt = delta.kickoffAt ?? delta.timestamp ?? new Date().toISOString();
    const inserted = await queryOneWithClient<{ id: string }>(
      client,
      `INSERT INTO matches (
        competition_id, season_id, home_team_id, away_team_id,
        kickoff_at, status, minute, added_time,
        home_score, away_score, home_ht_score, away_ht_score,
        home_ft_score, away_ft_score,
        stats, lineups, provider_ids, state_version, updated_at
      ) VALUES (
        $1, $2, $3, $4,
        $5, $6, $7, $8,
        $9, $10, $11, $12,
        $13, $14,
        COALESCE($15::jsonb, '{}'::jsonb), $16::jsonb, $17::jsonb, 1, NOW()
      )
      RETURNING id`,
      [
        competitionId,
        seasonId,
        homeTeamId,
        awayTeamId,
        kickoffAt,
        delta.status,
        delta.minute,
        delta.addedTime,
        delta.homeScore,
        delta.awayScore,
        delta.homeHtScore,
        delta.awayHtScore,
        isFinished ? delta.homeScore : null,
        isFinished ? delta.awayScore : null,
        delta.stats ? JSON.stringify(delta.stats) : null,
        delta.lineups ? JSON.stringify(delta.lineups) : null,
        JSON.stringify({ [providerName]: matchId }),
      ],
    );

    if (inserted) {
      console.log(`[KafkaConsumer:state] Inserted live match ${matchId} (${inserted.id})`);
    }
    return inserted?.id ?? null;
  });
}

/**
 * Handle match state delta: update or insert the match row in PostgreSQL
 * with the latest score, status, stats, and lineups.
 */
async function handleMatchStateDelta(payload: EachMessagePayload): Promise<void> {
  const { message } = payload;
  if (!message.value) return;

  try {
    const delta = JSON.parse(message.value.toString()) as MatchStateDeltaPayload;
    await upsertLiveMatch(delta);
  } catch (err) {
    console.error('[KafkaConsumer:state] Error processing delta:', err);
  }
}

/**
 * Handle individual match events: insert into match_events table.
 * Uses upsert logic to avoid duplicate events.
 */
async function handleMatchEvent(payload: EachMessagePayload): Promise<void> {
  const { message } = payload;
  if (!message.value) return;

  try {
    const data = JSON.parse(message.value.toString()) as {
      matchProviderId: string;
      providerName?: string;
      event: {
        eventType: string;
        minute: number;
        addedTime: number;
        playerName: string | null;
        relatedPlayerName: string | null;
        teamSide: 'home' | 'away';
        detail?: Record<string, unknown>;
      };
      timestamp: string;
    };

    const { event, matchProviderId } = data;
    const providerName = data.providerName ?? 'mock';

    // Look up match to get internal ID and team IDs
    const match = await queryOne<{
      id: string;
      home_team_id: string;
      away_team_id: string;
      home_score: number;
      away_score: number;
    }>(
      `SELECT id, home_team_id, away_team_id, home_score, away_score
       FROM matches
       WHERE id::text = $1 OR provider_ids->>$2 = $1`,
      [matchProviderId, providerName],
    );

    if (!match) {
      console.warn(`[KafkaConsumer:events] Match not found: ${matchProviderId}`);
      return;
    }

    const teamId = event.teamSide === 'home' ? match.home_team_id : match.away_team_id;
    const isHome = event.teamSide === 'home';

    // Skip if an identical event has already been persisted for this match
    const existingEvent = await queryOne<{ id: string }>(
      `SELECT id FROM match_events
       WHERE match_id = $1
         AND event_type = $2
         AND minute = $3
         AND added_time = $4
         AND COALESCE(player_name, '') = COALESCE($5, '')
         AND is_home = $6
       LIMIT 1`,
      [
        match.id,
        event.eventType,
        event.minute,
        event.addedTime,
        event.playerName,
        isHome,
      ],
    );
    if (existingEvent) return;

    // Insert the event
    await query(
      `INSERT INTO match_events (
        match_id, event_type, minute, added_time, period,
        player_name, related_player_name,
        team_id, is_home, detail,
        home_score_at_event, away_score_at_event,
        sort_order
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
      ON CONFLICT DO NOTHING`,
      [
        match.id,
        event.eventType,
        event.minute,
        event.addedTime,
        null, // period determined by status
        event.playerName,
        event.relatedPlayerName,
        teamId,
        isHome,
        JSON.stringify(event.detail ?? {}),
        match.home_score,
        match.away_score,
        event.minute * 100 + event.addedTime,
      ],
    );
  } catch (err) {
    console.error('[KafkaConsumer:events] Error processing event:', err);
  }
}

/**
 * Handle standings updates from the standings poller.
 */
async function handleStandingsUpdate(payload: EachMessagePayload): Promise<void> {
  const { message } = payload;
  if (!message.value) return;

  try {
    const data = JSON.parse(message.value.toString()) as {
      competitionId: string;
      seasonId?: string;
      providerName?: string;
      standings: Array<{
        teamId: string;
        teamName?: string;
        position: number;
        played: number;
        won: number;
        drawn: number;
        lost: number;
        goalsFor: number;
        goalsAgainst: number;
        points: number;
        form: string | null;
      }>;
    };

    await transaction(async (client) => {
      const competitionId = await resolveCompetitionId(
        client,
        data.competitionId,
        data.providerName,
      );
      if (!competitionId) {
        console.warn(
          `[KafkaConsumer:standings] Unresolved competition identifier "${data.competitionId}"; skipping standings batch`,
        );
        return;
      }

      const seasonId = await resolveSeasonId(client, competitionId, data.seasonId);
      if (!seasonId) {
        console.warn(
          `[KafkaConsumer:standings] Unresolved season for competition ${competitionId}; skipping standings batch`,
        );
        return;
      }

      const teamCache = new Map<string, string | null>();

      for (const row of data.standings) {
        let resolvedTeamId = teamCache.get(row.teamId);
        if (resolvedTeamId === undefined) {
          resolvedTeamId = await resolveTeamId(
            client,
            row.teamId,
            data.providerName,
            row.teamName,
          );
          teamCache.set(row.teamId, resolvedTeamId);
        }

        if (!resolvedTeamId) {
          console.warn(
            `[KafkaConsumer:standings] Unresolved team identifier "${row.teamId}" for competition ${competitionId}; skipping row`,
          );
          continue;
        }

        await client.query(
          `INSERT INTO standings (
            competition_id, season_id, group_name, team_id,
            position, played, won, drawn, lost,
            goals_for, goals_against, points, form,
            updated_at
          ) VALUES ($1, $2, '', $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, NOW())
          ON CONFLICT (competition_id, season_id, COALESCE(group_name, ''), team_id)
          DO UPDATE SET
            position = EXCLUDED.position,
            played = EXCLUDED.played,
            won = EXCLUDED.won,
            drawn = EXCLUDED.drawn,
            lost = EXCLUDED.lost,
            goals_for = EXCLUDED.goals_for,
            goals_against = EXCLUDED.goals_against,
            points = EXCLUDED.points,
            form = EXCLUDED.form,
            live_position_delta = standings.position - EXCLUDED.position,
            updated_at = NOW()`,
          [
            competitionId,
            seasonId,
            resolvedTeamId,
            row.position,
            row.played,
            row.won,
            row.drawn,
            row.lost,
            row.goalsFor,
            row.goalsAgainst,
            row.points,
            row.form,
          ],
        );
      }
    });
  } catch (err) {
    console.error('[KafkaConsumer:standings] Error processing update:', err);
  }
}
