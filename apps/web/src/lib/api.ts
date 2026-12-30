import {
  EventType,
  FINISHED_STATUSES,
  LIVE_STATUSES,
  MatchStatus,
  PlayerPosition,
  type ApiResponse,
  type Competition,
  type CompetitionMatchGroup,
  type CompetitionTierType,
  type CompetitionTypeValue,
  type EventTypeValue,
  type LineupPlayer,
  type LivePrediction,
  type Match,
  type MatchDetailResponse,
  type MatchEvent,
  type MatchEventFlash,
  type MatchLineups,
  type MatchPredictions,
  type MatchStats,
  type MatchStatusType,
  type MatchSummary,
  type MatchWeather,
  type MissingPlayer,
  type NewsArticle,
  type NewsCategoryType,
  type NewsListResponse,
  type Player,
  type PlayerPositionType,
  type PreMatchPrediction,
  type ProbabilityTick,
  type QualificationZoneType,
  type SearchResponse,
  type SearchResult,
  type StandingRow,
  type StandingsGroup,
  type StandingsResponse,
  type SubstitutePlayer,
  type Team,
  type TeamEloEntry,
  type TeamLineup,
  type TeamMatchStats,
  type XGTimelineEntry,
} from '@footstats/shared-types';

const API_BASE_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000';
export const DEMO_MODE = process.env.NEXT_PUBLIC_DEMO_MODE === 'true';

/** Momentum & territorial pressure tick returned by /api/v1/predictions/momentum/:id. */
export interface MomentumTick {
  time: string;
  matchId: string;
  minute: number | null;
  momentumHome: number;
  momentumAway: number;
  pressureHome: number;
  pressureAway: number;
  dominantTeam: 'home' | 'away' | 'balanced';
}

export interface CompetitionWithMeta extends Competition {
  countryName?: string | null;
  countryFlag?: string | null;
}

export interface CompetitionFixture extends MatchSummary {
  matchday: number | null;
  roundName: string | null;
}

export interface TeamRecentMatch {
  id: string;
  kickoffAt: string;
  status: MatchStatusType;
  homeScore: number;
  awayScore: number;
  homeTeamName: string;
  homeShortName: string | null;
  homeLogoUrl: string | null;
  awayTeamName: string;
  awayShortName: string | null;
  awayLogoUrl: string | null;
  competitionName: string;
  competitionShortName: string | null;
}

/** Team profile payload returned by /api/v1/teams/:id. */
export interface TeamProfileResponse extends Team {
  countryName?: string | null;
  countryFlag?: string | null;
  venueName?: string | null;
  venueCity?: string | null;
  venueCapacity?: number | null;
  venueImage?: string | null;
  squad: Player[];
  recentMatches: TeamRecentMatch[];
  eloHistory: TeamEloEntry[];
}

export interface PlayerMatchEventLog extends MatchEvent {
  kickoffAt: string | null;
  homeTeamName: string | null;
  awayTeamName: string | null;
  competitionShort: string | null;
}

export interface PlayerProfileInfo extends Player {
  nationalityName: string | null;
  nationalityFlag: string | null;
  teamName: string | null;
  teamShortName: string | null;
  teamLogoUrl: string | null;
}

export interface PlayerProfileResponse {
  player: PlayerProfileInfo;
  recentEvents: PlayerMatchEventLog[];
}

export class ApiClientError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly details?: Record<string, unknown>;

  constructor(
    message: string,
    status: number,
    code = 'API_ERROR',
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'ApiClientError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

// ─── Safe Coercion Primitives ────────────────────────────────

type AnyRec = Record<string, unknown>;

function asRecord(val: unknown): AnyRec | null {
  if (val && typeof val === 'object' && !Array.isArray(val)) {
    return val as AnyRec;
  }
  if (typeof val === 'string') {
    try {
      const parsed = JSON.parse(val);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as AnyRec;
      }
    } catch {
      return null;
    }
  }
  return null;
}

function asString(val: unknown, fallback = ''): string {
  if (typeof val === 'string') return val;
  if (typeof val === 'number' && Number.isFinite(val)) return String(val);
  return fallback;
}

function asNullableString(val: unknown): string | null {
  if (typeof val === 'string') {
    const trimmed = val.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  return null;
}

function asNumber(val: unknown, fallback = 0): number {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string' && val.trim().length > 0) {
    const parsed = Number(val);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

function asNullableNumber(val: unknown): number | null {
  if (val === null || val === undefined || val === '') return null;
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string') {
    const parsed = Number(val);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function asBoolean(val: unknown, fallback = false): boolean {
  if (typeof val === 'boolean') return val;
  if (typeof val === 'string') {
    if (val.toLowerCase() === 'true') return true;
    if (val.toLowerCase() === 'false') return false;
  }
  return fallback;
}

function asStringArray(val: unknown): string[] {
  if (Array.isArray(val)) {
    return val.map((v) => asString(v)).filter((v) => v.length > 0);
  }
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
      return trimmed
        .slice(1, -1)
        .split(',')
        .map((s) => s.replace(/^"|"$/g, '').trim())
        .filter((s) => s.length > 0);
    }
  }
  return [];
}

function deriveCodeFromName(name: string, shortName?: string | null): string {
  const source = (shortName || name || 'FS').trim();
  const words = source.split(/\s+/).filter(Boolean);
  if (words.length >= 2) {
    return words
      .slice(0, 3)
      .map((w) => w[0])
      .join('')
      .toUpperCase();
  }
  return source.slice(0, 3).toUpperCase();
}

function normalizeStatus(raw: unknown): MatchStatusType {
  const s = asString(raw, MatchStatus.SCHEDULED).toUpperCase();
  return s as MatchStatusType;
}

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

// ─── Dynamic Poisson / Dixon-Coles Probability Fallback ──────

function poissonPmf(k: number, lambda: number): number {
  if (lambda <= 0) return k === 0 ? 1 : 0;
  let logFact = 0;
  for (let i = 2; i <= k; i += 1) {
    logFact += Math.log(i);
  }
  return Math.exp(k * Math.log(lambda) - lambda - logFact);
}

/**
 * Compute live/pre-match win/draw/away probabilities from team ELO ratings,
 * current scoreline, and match clock when backend ML predictions are absent.
 */
export function computePoissonWinProbabilities(
  homeElo: number,
  awayElo: number,
  homeScore: number,
  awayScore: number,
  minute: number | null,
  status: MatchStatusType,
): {
  homeWin: number;
  draw: number;
  awayWin: number;
  lambdaHome: number;
  lambdaAway: number;
  over25: number;
  btts: number;
  mostLikelyScoreline: [number, number];
} {
  const safeHomeElo = Number.isFinite(homeElo) && homeElo > 0 ? homeElo : 1600;
  const safeAwayElo = Number.isFinite(awayElo) && awayElo > 0 ? awayElo : 1600;
  const eloDiff = safeHomeElo - safeAwayElo;

  const lambdaHome = clamp(1.45 * 1.12 * Math.exp(eloDiff / 1200), 0.35, 4.2);
  const lambdaAway = clamp(1.25 * Math.exp(-eloDiff / 1200), 0.35, 4.2);

  let remFraction = 1;
  if (FINISHED_STATUSES.has(status)) {
    remFraction = 0;
  } else if (LIVE_STATUSES.has(status)) {
    const mins = clamp(minute ?? 45, 0, 90);
    remFraction = Math.max(0.03, (90 - mins) / 90);
  }

  const remHome = lambdaHome * remFraction;
  const remAway = lambdaAway * remFraction;

  let homeWin = 0;
  let draw = 0;
  let awayWin = 0;
  let over25 = 0;
  let btts = 0;
  let bestProb = -1;
  let bestScore: [number, number] = [homeScore, awayScore];

  const maxG = remFraction === 0 ? 0 : 8;
  for (let dh = 0; dh <= maxG; dh += 1) {
    const ph = poissonPmf(dh, remHome);
    for (let da = 0; da <= maxG; da += 1) {
      const pa = poissonPmf(da, remAway);
      const p = ph * pa;
      const fh = homeScore + dh;
      const fa = awayScore + da;

      if (fh > fa) homeWin += p;
      else if (fh === fa) draw += p;
      else awayWin += p;

      if (fh + fa >= 3) over25 += p;
      if (fh >= 1 && fa >= 1) btts += p;
      if (p > bestProb) {
        bestProb = p;
        bestScore = [fh, fa];
      }
    }
  }

  const total = Math.max(1e-9, homeWin + draw + awayWin);
  return {
    homeWin: Number((homeWin / total).toFixed(4)),
    draw: Number((draw / total).toFixed(4)),
    awayWin: Number((awayWin / total).toFixed(4)),
    lambdaHome: Number(lambdaHome.toFixed(2)),
    lambdaAway: Number(lambdaAway.toFixed(2)),
    over25: Number(over25.toFixed(4)),
    btts: Number(btts.toFixed(4)),
    mostLikelyScoreline: bestScore,
  };
}

function normalizeProbTriplet(raw: unknown): { homeWin: number; draw: number; awayWin: number } | null {
  const rec = asRecord(raw);
  if (!rec) return null;
  const hw = asNullableNumber(rec.homeWin ?? rec.home_win ?? rec.homeWinProb ?? rec.home_win_prob);
  const dr = asNullableNumber(rec.draw ?? rec.drawProb ?? rec.draw_prob);
  const aw = asNullableNumber(rec.awayWin ?? rec.away_win ?? rec.awayWinProb ?? rec.away_win_prob);
  if (hw === null || dr === null || aw === null) return null;

  const hNorm = hw > 1.01 ? hw / 100 : hw;
  const dNorm = dr > 1.01 ? dr / 100 : dr;
  const aNorm = aw > 1.01 ? aw / 100 : aw;
  const sum = hNorm + dNorm + aNorm;
  if (sum <= 0) return null;

  return {
    homeWin: hNorm / sum,
    draw: dNorm / sum,
    awayWin: aNorm / sum,
  };
}

function normalizeSummaryPredictions(
  rawPred: unknown,
  homeScore: number,
  awayScore: number,
  minute: number | null,
  status: MatchStatusType,
): { homeWin: number; draw: number; awayWin: number } {
  const rec = asRecord(rawPred);
  const candidate =
    normalizeProbTriplet(rec?.live) ??
    normalizeProbTriplet(rec?.preMatch ?? rec?.pre_match) ??
    normalizeProbTriplet(rec);

  if (candidate) return candidate;

  const calc = computePoissonWinProbabilities(1650, 1600, homeScore, awayScore, minute, status);
  return {
    homeWin: calc.homeWin,
    draw: calc.draw,
    awayWin: calc.awayWin,
  };
}

function normalizePreMatchPrediction(raw: unknown): PreMatchPrediction | null {
  const rec = asRecord(raw);
  if (!rec) return null;
  const triplet = normalizeProbTriplet(rec);
  if (!triplet) return null;

  const rawScoreline = rec.mostLikelyScoreline ?? rec.most_likely_scoreline;
  let mostLikelyScoreline: [number, number] = [1, 1];
  if (Array.isArray(rawScoreline) && rawScoreline.length >= 2) {
    mostLikelyScoreline = [asNumber(rawScoreline[0], 1), asNumber(rawScoreline[1], 1)];
  }

  return {
    homeWin: triplet.homeWin,
    draw: triplet.draw,
    awayWin: triplet.awayWin,
    lambdaHome: asNumber(rec.lambdaHome ?? rec.lambda_home, 1.45),
    lambdaAway: asNumber(rec.lambdaAway ?? rec.lambda_away, 1.15),
    over25: asNumber(rec.over25 ?? rec.over_25, 0.52),
    btts: asNumber(rec.btts, 0.51),
    scorelineMatrix: Array.isArray(rec.scorelineMatrix) ? (rec.scorelineMatrix as number[][]) : [],
    mostLikelyScoreline,
    modelVersion: asString(rec.modelVersion ?? rec.model_version, 'dixon-coles-v1'),
    calculatedAt: asString(rec.calculatedAt ?? rec.calculated_at, new Date().toISOString()),
  };
}

function normalizeLivePrediction(raw: unknown): LivePrediction | null {
  const rec = asRecord(raw);
  if (!rec) return null;
  const triplet = normalizeProbTriplet(rec);
  if (!triplet) return null;

  return {
    homeWin: triplet.homeWin,
    draw: triplet.draw,
    awayWin: triplet.awayWin,
    updatedAt: asString(rec.updatedAt ?? rec.updated_at, new Date().toISOString()),
    triggerEvent: asNullableString(rec.triggerEvent ?? rec.trigger_event) ?? undefined,
  };
}

function normalizeMatchPredictions(
  rawPred: unknown,
  ticks: ProbabilityTick[],
  homeElo: number,
  awayElo: number,
  homeScore: number,
  awayScore: number,
  minute: number | null,
  status: MatchStatusType,
): MatchPredictions {
  const rec = asRecord(rawPred);
  const preMatch = normalizePreMatchPrediction(rec?.preMatch ?? rec?.pre_match);
  let live = normalizeLivePrediction(rec?.live);

  if (!live && ticks.length > 0) {
    const last = ticks[ticks.length - 1];
    live = {
      homeWin: last.homeWinProb,
      draw: last.drawProb,
      awayWin: last.awayWinProb,
      updatedAt: last.time,
      triggerEvent: last.triggerEvent ?? undefined,
    };
  }

  const fallbackPre = computePoissonWinProbabilities(
    homeElo,
    awayElo,
    homeScore,
    awayScore,
    null,
    MatchStatus.SCHEDULED,
  );
  const resolvedPreMatch: PreMatchPrediction = preMatch ?? {
    homeWin: fallbackPre.homeWin,
    draw: fallbackPre.draw,
    awayWin: fallbackPre.awayWin,
    lambdaHome: fallbackPre.lambdaHome,
    lambdaAway: fallbackPre.lambdaAway,
    over25: fallbackPre.over25,
    btts: fallbackPre.btts,
    scorelineMatrix: [],
    mostLikelyScoreline: fallbackPre.mostLikelyScoreline,
    modelVersion: 'dc-client-fallback',
    calculatedAt: new Date().toISOString(),
  };

  if (!live) {
    const fallbackLive = computePoissonWinProbabilities(
      homeElo,
      awayElo,
      homeScore,
      awayScore,
      minute,
      status,
    );
    live = {
      homeWin: fallbackLive.homeWin,
      draw: fallbackLive.draw,
      awayWin: fallbackLive.awayWin,
      updatedAt: new Date().toISOString(),
    };
  }

  return {
    preMatch: resolvedPreMatch,
    live,
  };
}

// ─── Entity Normalizers ──────────────────────────────────────

function normalizeCompetition(raw: unknown): CompetitionWithMeta {
  const c = asRecord(raw) ?? {};
  const name = asString(c.name, 'Competition');
  const shortName = asNullableString(c.shortName ?? c.short_name);
  const code = asNullableString(c.code) ?? deriveCodeFromName(name, shortName);

  return {
    id: asString(c.id),
    name,
    shortName,
    code,
    countryId: asNullableString(c.countryId ?? c.country_id),
    tier: asString(c.tier, 'TIER_1') as CompetitionTierType,
    type: asString(c.type, 'LEAGUE') as CompetitionTypeValue,
    logoUrl: asNullableString(c.logoUrl ?? c.logo_url),
    isActive: asBoolean(c.isActive ?? c.is_active, true),
    displayOrder: asNumber(c.displayOrder ?? c.display_order, 1),
    createdAt: asString(c.createdAt ?? c.created_at, new Date().toISOString()),
    updatedAt: asString(c.updatedAt ?? c.updated_at, new Date().toISOString()),
    countryName: asNullableString(c.countryName ?? c.country_name),
    countryFlag: asNullableString(c.countryFlag ?? c.country_flag),
  };
}

function normalizeTeamSummary(raw: unknown, fallbackName: string): MatchSummary['homeTeam'] {
  const t = asRecord(raw) ?? {};
  return {
    id: asString(t.id),
    name: asString(t.name, fallbackName),
    shortName: asNullableString(t.shortName ?? t.short_name),
    logoUrl: asNullableString(t.logoUrl ?? t.logo_url),
  };
}

function normalizeRecentEventFlash(raw: unknown): MatchEventFlash {
  const ev = asRecord(raw) ?? {};
  const rawType = asString(ev.eventType ?? ev.event_type ?? ev.type, 'EVENT').toUpperCase();
  return {
    eventType: rawType as EventTypeValue,
    minute: asNumber(ev.minute, 0),
    addedTime: asNumber(ev.addedTime ?? ev.added_time, 0),
    playerName: asNullableString(ev.playerName ?? ev.player_name),
    isHome: typeof (ev.isHome ?? ev.is_home) === 'boolean' ? Boolean(ev.isHome ?? ev.is_home) : null,
  };
}

function normalizeMatchSummary(raw: unknown): MatchSummary {
  const m = asRecord(raw) ?? {};
  const status = normalizeStatus(m.status);
  const minute = asNullableNumber(m.minute);
  const homeScore = asNumber(m.homeScore ?? m.home_score, 0);
  const awayScore = asNumber(m.awayScore ?? m.away_score, 0);

  const recentRaw = Array.isArray(m.recentEvents ?? m.recent_events)
    ? ((m.recentEvents ?? m.recent_events) as unknown[])
    : [];

  return {
    id: asString(m.id),
    competitionId: asString(m.competitionId ?? m.competition_id),
    homeTeam: normalizeTeamSummary(m.homeTeam ?? m.home_team, 'Home Team'),
    awayTeam: normalizeTeamSummary(m.awayTeam ?? m.away_team, 'Away Team'),
    kickoffAt: asString(m.kickoffAt ?? m.kickoff_at, new Date().toISOString()),
    status,
    minute,
    addedTime: asNumber(m.addedTime ?? m.added_time, 0),
    homeScore,
    awayScore,
    homeHtScore: asNullableNumber(m.homeHtScore ?? m.home_ht_score),
    awayHtScore: asNullableNumber(m.awayHtScore ?? m.away_ht_score),
    homePenScore: asNullableNumber(m.homePenScore ?? m.home_pen_score),
    awayPenScore: asNullableNumber(m.awayPenScore ?? m.away_pen_score),
    predictions: normalizeSummaryPredictions(m.predictions, homeScore, awayScore, minute, status),
    recentEvents: recentRaw.map(normalizeRecentEventFlash),
  };
}

function normalizeCompetitionMatchGroups(raw: unknown): CompetitionMatchGroup[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((item) => {
    const g = asRecord(item) ?? {};
    const matchesRaw = Array.isArray(g.matches) ? g.matches : [];
    return {
      competition: normalizeCompetition(g.competition),
      matches: matchesRaw.map(normalizeMatchSummary),
    };
  });
}

/**
 * Normalize a raw match_events row (snake_case DB or camelCase WS) into MatchEvent
 * with null-safe eventType so downstream `.replace()` calls never throw.
 */
export function normalizeMatchEvent(
  raw: unknown,
  fallbackMatchId = '',
  homeTeamId?: string,
  idx = 0,
): MatchEvent {
  const ev = asRecord(raw) ?? {};
  const rawType = asString(ev.eventType ?? ev.event_type ?? ev.type, 'EVENT').trim();
  const safeType = (rawType.length > 0 ? rawType.toUpperCase() : 'EVENT') as EventTypeValue;

  const teamId = asNullableString(ev.teamId ?? ev.team_id);
  const rawIsHome = ev.isHome ?? ev.is_home;
  const isHome =
    typeof rawIsHome === 'boolean'
      ? rawIsHome
      : homeTeamId && teamId
        ? teamId === homeTeamId
        : null;

  const rawDetail = asRecord(ev.detail) ?? {};
  const normalizedDetail: Record<string, unknown> = {
    ...rawDetail,
    bodyPart: rawDetail.bodyPart ?? rawDetail.body_part,
    situation: rawDetail.situation,
    xg: asNullableNumber(rawDetail.xg) ?? undefined,
    shotX: asNullableNumber(rawDetail.shotX ?? rawDetail.shot_x) ?? undefined,
    shotY: asNullableNumber(rawDetail.shotY ?? rawDetail.shot_y) ?? undefined,
    reason: rawDetail.reason,
  };

  return {
    id: asString(ev.id, `${fallbackMatchId}-ev-${idx}`),
    matchId: asString(ev.matchId ?? ev.match_id, fallbackMatchId),
    eventType: safeType,
    minute: asNumber(ev.minute, 0),
    addedTime: asNumber(ev.addedTime ?? ev.added_time, 0),
    period: asNullableString(ev.period),
    playerId: asNullableString(ev.playerId ?? ev.player_id),
    playerName: asNullableString(ev.playerName ?? ev.player_name),
    relatedPlayerId: asNullableString(ev.relatedPlayerId ?? ev.related_player_id),
    relatedPlayerName: asNullableString(ev.relatedPlayerName ?? ev.related_player_name),
    teamId,
    isHome,
    detail: normalizedDetail,
    homeScoreAtEvent: asNullableNumber(ev.homeScoreAtEvent ?? ev.home_score_at_event),
    awayScoreAtEvent: asNullableNumber(ev.awayScoreAtEvent ?? ev.away_score_at_event),
    sortOrder: asNumber(ev.sortOrder ?? ev.sort_order, idx),
    createdAt: asString(ev.createdAt ?? ev.created_at, new Date().toISOString()),
  };
}

function normalizeProbabilityTick(raw: unknown, fallbackMatchId = ''): ProbabilityTick {
  const t = asRecord(raw) ?? {};
  const hw = asNumber(t.homeWinProb ?? t.home_win_prob, 0.34);
  const dr = asNumber(t.drawProb ?? t.draw_prob, 0.32);
  const aw = asNumber(t.awayWinProb ?? t.away_win_prob, 0.34);
  return {
    time: asString(t.time, new Date().toISOString()),
    matchId: asString(t.matchId ?? t.match_id, fallbackMatchId),
    minute: asNullableNumber(t.minute),
    homeWinProb: hw > 1.01 ? hw / 100 : hw,
    drawProb: dr > 1.01 ? dr / 100 : dr,
    awayWinProb: aw > 1.01 ? aw / 100 : aw,
    homeXgLive: asNumber(t.homeXgLive ?? t.home_xg_live, 0),
    awayXgLive: asNumber(t.awayXgLive ?? t.away_xg_live, 0),
    triggerEvent: asNullableString(t.triggerEvent ?? t.trigger_event),
    modelVersion: asString(t.modelVersion ?? t.model_version, 'dc-v1'),
  };
}

function normalizeMomentumTick(raw: unknown, fallbackMatchId = ''): MomentumTick {
  const t = asRecord(raw) ?? {};
  const rawDominant = asString(t.dominantTeam ?? t.dominant_team, 'balanced').toLowerCase();
  const dominantTeam: 'home' | 'away' | 'balanced' =
    rawDominant === 'home' || rawDominant === 'away' ? rawDominant : 'balanced';

  return {
    time: asString(t.time, new Date().toISOString()),
    matchId: asString(t.matchId ?? t.match_id, fallbackMatchId),
    minute: asNullableNumber(t.minute),
    momentumHome: asNumber(t.momentumHome ?? t.momentum_home, 50),
    momentumAway: asNumber(t.momentumAway ?? t.momentum_away, 50),
    pressureHome: asNumber(t.pressureHome ?? t.pressure_home, 50),
    pressureAway: asNumber(t.pressureAway ?? t.pressure_away, 50),
    dominantTeam,
  };
}

function normalizeTeamMatchStats(raw: unknown): TeamMatchStats | null {
  const s = asRecord(raw);
  if (!s) return null;
  return {
    possession: asNullableNumber(s.possession),
    xg: asNullableNumber(s.xg ?? s.expectedGoals ?? s.expected_goals),
    xgot: asNullableNumber(s.xgot ?? s.expectedGoalsOnTarget),
    totalShots: asNumber(s.totalShots ?? s.total_shots ?? s.shots, 0),
    shotsOnTarget: asNumber(s.shotsOnTarget ?? s.shots_on_target, 0),
    shotsInsideBox: asNumber(s.shotsInsideBox ?? s.shots_inside_box, 0),
    shotsOutsideBox: asNumber(s.shotsOutsideBox ?? s.shots_outside_box, 0),
    bigChancesCreated: asNumber(s.bigChancesCreated ?? s.big_chances_created ?? s.bigChances, 0),
    bigChancesMissed: asNumber(s.bigChancesMissed ?? s.big_chances_missed, 0),
    cornerKicks: asNumber(s.cornerKicks ?? s.corner_kicks ?? s.corners, 0),
    totalPasses: asNumber(s.totalPasses ?? s.total_passes ?? s.passes, 0),
    passAccuracy: asNullableNumber(s.passAccuracy ?? s.pass_accuracy),
    crosses: asNumber(s.crosses, 0),
    fouls: asNumber(s.fouls, 0),
    offsides: asNumber(s.offsides, 0),
    yellowCards: asNumber(s.yellowCards ?? s.yellow_cards, 0),
    redCards: asNumber(s.redCards ?? s.red_cards, 0),
    saves: asNumber(s.saves, 0),
    ppda: asNullableNumber(s.ppda),
  };
}

function normalizeMatchStats(raw: unknown): MatchStats | null {
  const rec = asRecord(raw);
  if (!rec) return null;
  const home = normalizeTeamMatchStats(rec.home);
  const away = normalizeTeamMatchStats(rec.away);
  if (!home && !away) return null;
  return { home, away };
}

function normalizeLineupPlayer(raw: unknown, idx: number): LineupPlayer {
  const p = asRecord(raw) ?? {};
  return {
    playerId: asString(p.playerId ?? p.player_id ?? p.id, `lp-${idx}`),
    playerName: asString(p.playerName ?? p.player_name ?? p.name, 'Player'),
    shirtNumber: asNumber(p.shirtNumber ?? p.shirt_number, idx + 1),
    position: asString(p.position, PlayerPosition.CM) as PlayerPositionType,
    gridX: asNumber(p.gridX ?? p.grid_x, 0),
    gridY: asNumber(p.gridY ?? p.grid_y, 0),
    rating: asNullableNumber(p.rating),
    isCaptain: asBoolean(p.isCaptain ?? p.is_captain, false),
  };
}

function normalizeSubstitutePlayer(raw: unknown, idx: number): SubstitutePlayer {
  const p = asRecord(raw) ?? {};
  return {
    playerId: asString(p.playerId ?? p.player_id ?? p.id, `sub-${idx}`),
    playerName: asString(p.playerName ?? p.player_name ?? p.name, 'Substitute'),
    shirtNumber: asNumber(p.shirtNumber ?? p.shirt_number, idx + 12),
    position: asString(p.position, PlayerPosition.CM) as PlayerPositionType,
    subbedOnForPlayerId: asNullableString(p.subbedOnForPlayerId ?? p.subbed_on_for_player_id) ?? undefined,
    subbedOnMinute: asNullableNumber(p.subbedOnMinute ?? p.subbed_on_minute) ?? undefined,
    rating: asNullableNumber(p.rating),
  };
}

function normalizeMissingPlayer(raw: unknown, idx: number): MissingPlayer {
  const p = asRecord(raw) ?? {};
  const reason = asString(p.reason, 'INJURED').toUpperCase();
  return {
    playerId: asString(p.playerId ?? p.player_id ?? p.id, `miss-${idx}`),
    playerName: asString(p.playerName ?? p.player_name ?? p.name, 'Unavailable'),
    reason: (['INJURED', 'SUSPENDED', 'INTERNATIONAL', 'PERSONAL', 'OTHER'].includes(reason)
      ? reason
      : 'OTHER') as MissingPlayer['reason'],
    injury: asNullableString(p.injury) ?? undefined,
    expectedReturn: asNullableString(p.expectedReturn ?? p.expected_return) ?? undefined,
  };
}

function normalizeTeamLineup(raw: unknown): TeamLineup | null {
  const l = asRecord(raw);
  if (!l) return null;
  const startingRaw = Array.isArray(l.startingXi ?? l.starting_xi)
    ? ((l.startingXi ?? l.starting_xi) as unknown[])
    : [];
  const subsRaw = Array.isArray(l.substitutes) ? (l.substitutes as unknown[]) : [];
  const missingRaw = Array.isArray(l.missing) ? (l.missing as unknown[]) : [];

  return {
    formation: asString(l.formation, '4-3-3'),
    startingXi: startingRaw.map(normalizeLineupPlayer),
    substitutes: subsRaw.map(normalizeSubstitutePlayer),
    missing: missingRaw.map(normalizeMissingPlayer),
    managerId: asNullableString(l.managerId ?? l.manager_id) ?? undefined,
    managerName: asNullableString(l.managerName ?? l.manager_name) ?? undefined,
  };
}

function normalizeMatchLineups(raw: unknown): MatchLineups | null {
  const l = asRecord(raw);
  if (!l) return null;
  const home = normalizeTeamLineup(l.home);
  const away = normalizeTeamLineup(l.away);
  if (!home && !away) return null;
  return { home, away };
}

function normalizeWeather(raw: unknown): MatchWeather | null {
  const w = asRecord(raw);
  if (!w) return null;
  return {
    tempC: asNullableNumber(w.tempC ?? w.temp_c),
    condition: asNullableString(w.condition),
    windKmh: asNullableNumber(w.windKmh ?? w.wind_kmh),
    humidity: asNullableNumber(w.humidity),
  };
}

// ─── Squad-to-Lineup Reconciliation ──────────────────────────

const DEF_POSITIONS = new Set<string>(['CB', 'LB', 'RB', 'LWB', 'RWB']);
const MID_POSITIONS = new Set<string>(['CDM', 'CM', 'CAM', 'LM', 'RM']);
const FWD_POSITIONS = new Set<string>(['LW', 'RW', 'CF', 'ST']);

function getPositionGroup(pos: string | null | undefined): 'GK' | 'DEF' | 'MID' | 'FWD' {
  const p = (pos ?? '').toUpperCase();
  if (p === 'GK') return 'GK';
  if (DEF_POSITIONS.has(p)) return 'DEF';
  if (MID_POSITIONS.has(p)) return 'MID';
  if (FWD_POSITIONS.has(p)) return 'FWD';
  return 'MID';
}

function parseFormationCounts(formation: string): [number, number, number] {
  const parts = formation
    .split('-')
    .map((n) => parseInt(n, 10))
    .filter((n) => Number.isFinite(n) && n > 0);
  if (parts.length === 3) return [parts[0], parts[1], parts[2]];
  if (parts.length === 4) return [parts[0], parts[1] + parts[2], parts[3]];
  return [4, 3, 3];
}

function buildLineupCoords(
  formation: string,
  side: 'home' | 'away',
  counts: { gk: number; def: number; mid: number; fwd: number },
): Array<{ gridX: number; gridY: number }> {
  const rows = [counts.gk, counts.def, counts.mid, counts.fwd].filter((c) => c > 0);
  const coords: Array<{ gridX: number; gridY: number }> = [];
  const depthSteps =
    rows.length === 4
      ? [7, 23, 47, 75]
      : rows.map((_, idx) => 7 + (idx / Math.max(1, rows.length - 1)) * 68);

  rows.forEach((count, rowIdx) => {
    const rawX = depthSteps[rowIdx] ?? 45;
    const gridX = side === 'home' ? rawX : 100 - rawX;
    for (let i = 0; i < count; i += 1) {
      const yBase = ((i + 1) / (count + 1)) * 100;
      const gridY = side === 'home' ? yBase : 100 - yBase;
      coords.push({
        gridX: Math.round(gridX),
        gridY: Math.round(gridY),
      });
    }
  });

  if (coords.length === 0) {
    const [d, m, f] = parseFormationCounts(formation);
    return buildLineupCoords(formation, side, { gk: 1, def: d, mid: m, fwd: f });
  }
  return coords;
}

function computePlayerMatchRating(player: Player, events: MatchEvent[]): number {
  let rating = 7.0;
  const pName = player.name.toLowerCase();
  for (const ev of events) {
    const matchesPrimary =
      (ev.playerId && ev.playerId === player.id) ||
      (ev.playerName && ev.playerName.toLowerCase() === pName);
    const matchesAssist =
      (ev.relatedPlayerId && ev.relatedPlayerId === player.id) ||
      (ev.relatedPlayerName && ev.relatedPlayerName.toLowerCase() === pName);

    if (matchesPrimary) {
      if (
        ev.eventType === EventType.GOAL ||
        ev.eventType === EventType.PENALTY_GOAL
      ) {
        rating += 1.0;
      } else if (ev.eventType === EventType.YELLOW_CARD) {
        rating -= 0.3;
      } else if (
        ev.eventType === EventType.RED_CARD ||
        ev.eventType === EventType.SECOND_YELLOW
      ) {
        rating -= 1.2;
      }
    } else if (matchesAssist && ev.eventType === EventType.GOAL) {
      rating += 0.5;
    }
  }
  return Number(clamp(rating, 5.4, 9.4).toFixed(1));
}

function reconcileSingleSideLineup(
  existing: TeamLineup | null,
  squad: Player[],
  side: 'home' | 'away',
  managerName: string | null | undefined,
  events: MatchEvent[],
): TeamLineup | null {
  if (squad.length === 0) {
    if (!existing) return null;
    return {
      ...existing,
      managerName: existing.managerName || managerName || undefined,
    };
  }

  const formation = existing?.formation || (side === 'home' ? '4-3-3' : '4-2-3-1');
  const byId = new Map(squad.map((p) => [p.id, p]));
  const byName = new Map(squad.map((p) => [p.name.toLowerCase(), p]));
  const byLastName = new Map<string, Player>();
  for (const p of squad) {
    const parts = p.name.trim().toLowerCase().split(/\s+/);
    const last = parts[parts.length - 1];
    if (last && !byLastName.has(last)) {
      byLastName.set(last, p);
    }
  }

  const findMatchInSquad = (lp: LineupPlayer): Player | undefined => {
    const direct = byId.get(lp.playerId);
    if (direct) return direct;
    const exactName = byName.get(lp.playerName.toLowerCase());
    if (exactName) return exactName;
    const parts = lp.playerName.trim().toLowerCase().split(/\s+/);
    const last = parts[parts.length - 1];
    return last ? byLastName.get(last) : undefined;
  };

  if (existing && existing.startingXi.length >= 7) {
    let matchedCount = 0;
    const usedIds = new Set<string>();
    const mappedEntries = existing.startingXi.map((lp) => {
      const matched = findMatchInSquad(lp);
      if (matched && !usedIds.has(matched.id)) {
        matchedCount += 1;
        usedIds.add(matched.id);
        return { lp, matched };
      }
      return { lp, matched: undefined };
    });

    if (matchedCount >= Math.ceil(existing.startingXi.length / 2)) {
      const unused = squad.filter((p) => !usedIds.has(p.id));
      let unusedIdx = 0;

      const startingXi: LineupPlayer[] = mappedEntries.map(({ lp, matched }, idx) => {
        const chosen = matched ?? unused[unusedIdx++];
        if (!chosen) return lp;
        usedIds.add(chosen.id);
        return {
          ...lp,
          playerId: chosen.id,
          playerName: chosen.shortName || chosen.name,
          shirtNumber: chosen.shirtNumber ?? lp.shirtNumber ?? idx + 1,
          position: (chosen.position ?? lp.position) as PlayerPositionType,
          rating: lp.rating ?? computePlayerMatchRating(chosen, events),
        };
      });

      const substitutes: SubstitutePlayer[] = squad
        .filter((p) => !usedIds.has(p.id))
        .slice(0, 7)
        .map((p, idx) => ({
          playerId: p.id,
          playerName: p.shortName || p.name,
          shirtNumber: p.shirtNumber ?? idx + 12,
          position: (p.position ?? PlayerPosition.CM) as PlayerPositionType,
          rating: null,
        }));

      return {
        formation,
        startingXi,
        substitutes,
        missing: existing.missing ?? [],
        managerId: existing.managerId,
        managerName: existing.managerName || managerName || undefined,
      };
    }
  }

  // Construct clean tactical XI directly from the team's actual squad
  const [targetDef, targetMid, targetFwd] = parseFormationCounts(formation);
  const gks = squad.filter((p) => getPositionGroup(p.position) === 'GK');
  const defs = squad.filter((p) => getPositionGroup(p.position) === 'DEF');
  const mids = squad.filter((p) => getPositionGroup(p.position) === 'MID');
  const fwds = squad.filter((p) => getPositionGroup(p.position) === 'FWD');

  const chosen: Player[] = [];
  const chosenIds = new Set<string>();
  const take = (pool: Player[], count: number) => {
    let taken = 0;
    for (const p of pool) {
      if (taken >= count || chosen.length >= 11) break;
      if (!chosenIds.has(p.id)) {
        chosen.push(p);
        chosenIds.add(p.id);
        taken += 1;
      }
    }
    return taken;
  };

  const gkTaken = take(gks, 1);
  const defTaken = take(defs, targetDef);
  const midTaken = take(mids, targetMid);
  const fwdTaken = take(fwds, targetFwd);

  for (const p of squad) {
    if (chosen.length >= 11) break;
    if (!chosenIds.has(p.id)) {
      chosen.push(p);
      chosenIds.add(p.id);
    }
  }

  // Sort chosen by tactical line (GK -> DEF -> MID -> FWD)
  const rank: Record<string, number> = { GK: 0, DEF: 1, MID: 2, FWD: 3 };
  chosen.sort((a, b) => rank[getPositionGroup(a.position)] - rank[getPositionGroup(b.position)]);

  const finalCounts = {
    gk: chosen.filter((p) => getPositionGroup(p.position) === 'GK').length || gkTaken,
    def: chosen.filter((p) => getPositionGroup(p.position) === 'DEF').length || defTaken,
    mid: chosen.filter((p) => getPositionGroup(p.position) === 'MID').length || midTaken,
    fwd: chosen.filter((p) => getPositionGroup(p.position) === 'FWD').length || fwdTaken,
  };
  const coords = buildLineupCoords(formation, side, finalCounts);

  const startingXi: LineupPlayer[] = chosen.map((p, idx) => ({
    playerId: p.id,
    playerName: p.shortName || p.name,
    shirtNumber: p.shirtNumber ?? idx + 1,
    position: (p.position ?? PlayerPosition.CM) as PlayerPositionType,
    gridX: coords[idx]?.gridX ?? (side === 'home' ? 40 : 60),
    gridY: coords[idx]?.gridY ?? 50,
    rating: computePlayerMatchRating(p, events),
    isCaptain: idx === Math.min(6, Math.max(0, chosen.length - 1)),
  }));

  const substitutes: SubstitutePlayer[] = squad
    .filter((p) => !chosenIds.has(p.id))
    .slice(0, 7)
    .map((p, idx) => ({
      playerId: p.id,
      playerName: p.shortName || p.name,
      shirtNumber: p.shirtNumber ?? idx + 12,
      position: (p.position ?? PlayerPosition.CM) as PlayerPositionType,
      rating: null,
    }));

  return {
    formation,
    startingXi,
    substitutes,
    missing: [],
    managerName: managerName || undefined,
  };
}

/**
 * Reconcile MatchLineups against actual home & away team squads from PostgreSQL / demo data
 * so TacticalPitchSVG and Lineups & XI always display players belonging to the real team IDs.
 */
export function reconcileMatchLineupsWithSquads(
  existingLineups: MatchLineups | null,
  homeSquad: Player[],
  awaySquad: Player[],
  homeManager?: string | null,
  awayManager?: string | null,
  events: MatchEvent[] = [],
): MatchLineups | null {
  const home = reconcileSingleSideLineup(
    existingLineups?.home ?? null,
    homeSquad,
    'home',
    homeManager,
    events,
  );
  const away = reconcileSingleSideLineup(
    existingLineups?.away ?? null,
    awaySquad,
    'away',
    awayManager,
    events,
  );
  if (!home && !away) return existingLineups;
  return { home, away };
}

function normalizeMatchDetail(raw: unknown): MatchDetailResponse {
  const payload = asRecord(raw) ?? {};
  const m = asRecord(payload.match) ?? {};
  const matchId = asString(m.id);
  const homeTeamId = asString(m.homeTeamId ?? m.home_team_id);
  const awayTeamId = asString(m.awayTeamId ?? m.away_team_id);
  const competitionId = asString(m.competitionId ?? m.competition_id);
  const nowIso = new Date().toISOString();

  const homeTeamObj = asRecord(m.homeTeam ?? m.home_team);
  const awayTeamObj = asRecord(m.awayTeam ?? m.away_team);
  const compObj = asRecord(m.competition);
  const venueObj = asRecord(m.venue);

  const homeName = asString(
    homeTeamObj?.name ?? m.home_team_name ?? m.homeTeamName ?? m.home_name,
    'Home Team',
  );
  const homeShort = asNullableString(
    homeTeamObj?.shortName ?? homeTeamObj?.short_name ?? m.home_team_short ?? m.home_short,
  );
  const homeElo = asNumber(
    homeTeamObj?.currentElo ?? homeTeamObj?.current_elo ?? m.home_team_elo ?? m.home_elo,
    1700,
  );

  const awayName = asString(
    awayTeamObj?.name ?? m.away_team_name ?? m.awayTeamName ?? m.away_name,
    'Away Team',
  );
  const awayShort = asNullableString(
    awayTeamObj?.shortName ?? awayTeamObj?.short_name ?? m.away_team_short ?? m.away_short,
  );
  const awayElo = asNumber(
    awayTeamObj?.currentElo ?? awayTeamObj?.current_elo ?? m.away_team_elo ?? m.away_elo,
    1700,
  );

  const compName = asString(compObj?.name ?? m.competition_name, 'Competition');
  const compShort = asNullableString(
    compObj?.shortName ?? compObj?.short_name ?? m.competition_short_name,
  );

  const venueId = asNullableString(m.venueId ?? m.venue_id);
  const venueName = asNullableString(venueObj?.name ?? m.venue_name);

  const status = normalizeStatus(m.status);
  const minute = asNullableNumber(m.minute);
  const homeScore = asNumber(m.homeScore ?? m.home_score, 0);
  const awayScore = asNumber(m.awayScore ?? m.away_score, 0);

  const rawTicks = Array.isArray(payload.probabilityTicks ?? payload.probability_ticks)
    ? ((payload.probabilityTicks ?? payload.probability_ticks) as unknown[])
    : [];
  const probabilityTicks = rawTicks.map((t) => normalizeProbabilityTick(t, matchId));

  const predictions = normalizeMatchPredictions(
    m.predictions,
    probabilityTicks,
    homeElo,
    awayElo,
    homeScore,
    awayScore,
    minute,
    status,
  );

  // Ensure chart has at least kickoff + current-minute ticks derived from real match predictions
  if (probabilityTicks.length === 0 && predictions.preMatch && predictions.live) {
    const curMin = FINISHED_STATUSES.has(status) ? 90 : minute ?? 0;
    probabilityTicks.push({
      time: asString(m.kickoffAt ?? m.kickoff_at, nowIso),
      matchId,
      minute: 0,
      homeWinProb: predictions.preMatch.homeWin,
      drawProb: predictions.preMatch.draw,
      awayWinProb: predictions.preMatch.awayWin,
      homeXgLive: 0,
      awayXgLive: 0,
      triggerEvent: 'KICKOFF',
      modelVersion: predictions.preMatch.modelVersion,
    });
    if (curMin > 0) {
      const normalizedStats = normalizeMatchStats(m.stats);
      probabilityTicks.push({
        time: predictions.live.updatedAt || nowIso,
        matchId,
        minute: curMin,
        homeWinProb: predictions.live.homeWin,
        drawProb: predictions.live.draw,
        awayWinProb: predictions.live.awayWin,
        homeXgLive: normalizedStats?.home?.xg ?? 0,
        awayXgLive: normalizedStats?.away?.xg ?? 0,
        triggerEvent: predictions.live.triggerEvent ?? null,
        modelVersion: predictions.preMatch.modelVersion,
      });
    }
  }

  const rawEvents = Array.isArray(payload.events) ? (payload.events as unknown[]) : [];
  const events = rawEvents.map((ev, idx) => normalizeMatchEvent(ev, matchId, homeTeamId, idx));

  const match: Match = {
    id: matchId,
    competitionId,
    competition: {
      id: competitionId,
      name: compName,
      shortName: compShort,
      code: asNullableString(compObj?.code) ?? deriveCodeFromName(compName, compShort),
      countryId: asNullableString(compObj?.countryId ?? compObj?.country_id),
      tier: asString(compObj?.tier ?? m.competition_tier, 'TIER_1') as CompetitionTierType,
      type: asString(compObj?.type, 'LEAGUE') as CompetitionTypeValue,
      logoUrl: asNullableString(compObj?.logoUrl ?? compObj?.logo_url ?? m.competition_logo),
      isActive: true,
      displayOrder: 1,
      createdAt: nowIso,
      updatedAt: nowIso,
    },
    seasonId: asString(m.seasonId ?? m.season_id),
    matchday: asNullableNumber(m.matchday),
    roundName: asNullableString(m.roundName ?? m.round_name),
    homeTeamId,
    homeTeam: {
      id: homeTeamId,
      name: homeName,
      shortName: homeShort,
      code: asNullableString(homeTeamObj?.code) ?? deriveCodeFromName(homeName, homeShort),
      countryId: null,
      venueId: null,
      logoUrl: asNullableString(
        homeTeamObj?.logoUrl ?? homeTeamObj?.logo_url ?? m.home_team_logo,
      ),
      foundedYear: null,
      managerName: asNullableString(homeTeamObj?.managerName ?? homeTeamObj?.manager_name),
      managerPhotoUrl: null,
      currentElo: homeElo,
      marketValueEur: null,
      createdAt: nowIso,
      updatedAt: nowIso,
    },
    awayTeamId,
    awayTeam: {
      id: awayTeamId,
      name: awayName,
      shortName: awayShort,
      code: asNullableString(awayTeamObj?.code) ?? deriveCodeFromName(awayName, awayShort),
      countryId: null,
      venueId: null,
      logoUrl: asNullableString(
        awayTeamObj?.logoUrl ?? awayTeamObj?.logo_url ?? m.away_team_logo,
      ),
      foundedYear: null,
      managerName: asNullableString(awayTeamObj?.managerName ?? awayTeamObj?.manager_name),
      managerPhotoUrl: null,
      currentElo: awayElo,
      marketValueEur: null,
      createdAt: nowIso,
      updatedAt: nowIso,
    },
    venueId,
    venue: venueName
      ? {
          id: venueId || 'venue',
          name: venueName,
          city: asNullableString(venueObj?.city ?? m.venue_city),
          countryId: null,
          capacity: asNullableNumber(venueObj?.capacity ?? m.venue_capacity),
          surface: asNullableString(venueObj?.surface),
          latitude: null,
          longitude: null,
          imageUrl: null,
          createdAt: nowIso,
          updatedAt: nowIso,
        }
      : undefined,
    refereeName: asNullableString(m.refereeName ?? m.referee_name),
    kickoffAt: asString(m.kickoffAt ?? m.kickoff_at, nowIso),
    timezone: asString(m.timezone, 'UTC'),
    status,
    minute,
    addedTime: asNumber(m.addedTime ?? m.added_time, 0),
    period: asNullableString(m.period),
    homeScore,
    awayScore,
    homeHtScore: asNullableNumber(m.homeHtScore ?? m.home_ht_score),
    awayHtScore: asNullableNumber(m.awayHtScore ?? m.away_ht_score),
    homeFtScore: asNullableNumber(m.homeFtScore ?? m.home_ft_score),
    awayFtScore: asNullableNumber(m.awayFtScore ?? m.away_ft_score),
    homeEtScore: asNullableNumber(m.homeEtScore ?? m.home_et_score),
    awayEtScore: asNullableNumber(m.awayEtScore ?? m.away_et_score),
    homePenScore: asNullableNumber(m.homePenScore ?? m.home_pen_score),
    awayPenScore: asNullableNumber(m.awayPenScore ?? m.away_pen_score),
    homeAggScore: asNullableNumber(m.homeAggScore ?? m.home_agg_score),
    awayAggScore: asNullableNumber(m.awayAggScore ?? m.away_agg_score),
    attendance: asNullableNumber(m.attendance),
    pitchCondition: asNullableString(m.pitchCondition ?? m.pitch_condition),
    weather: normalizeWeather(m.weather),
    lineups: normalizeMatchLineups(m.lineups),
    stats: normalizeMatchStats(m.stats),
    xgTimeline: Array.isArray(m.xgTimeline ?? m.xg_timeline)
      ? ((m.xgTimeline ?? m.xg_timeline) as XGTimelineEntry[])
      : [],
    predictions,
    providerIds: (asRecord(m.providerIds ?? m.provider_ids) as Record<string, string>) ?? {},
    stateHash: asNullableString(m.stateHash ?? m.state_hash),
    stateVersion: asNumber(m.stateVersion ?? m.state_version, 1),
    createdAt: asString(m.createdAt ?? m.created_at, nowIso),
    updatedAt: asString(m.updatedAt ?? m.updated_at, nowIso),
  };

  return {
    match,
    events,
    standings: null,
    h2h: null,
    probabilityTicks,
  };
}

function normalizeStandingRow(raw: unknown): StandingRow {
  const r = asRecord(raw) ?? {};
  const teamObj = asRecord(r.team);
  const teamId = asString(r.teamId ?? r.team_id ?? teamObj?.id);
  const teamName = asString(r.teamName ?? r.team_name ?? teamObj?.name, 'Club');
  const teamShort = asNullableString(
    r.teamShortName ?? r.team_short_name ?? teamObj?.shortName ?? teamObj?.short_name,
  );
  const teamCode =
    asNullableString(r.teamCode ?? r.team_code ?? teamObj?.code) ??
    deriveCodeFromName(teamName, teamShort);
  const teamLogo = asNullableString(
    r.teamLogo ?? r.team_logo ?? teamObj?.logoUrl ?? teamObj?.logo_url,
  );
  const nowIso = new Date().toISOString();

  const won = asNumber(r.won, 0);
  const drawn = asNumber(r.drawn, 0);
  const lost = asNumber(r.lost, 0);
  const played = asNumber(r.played, won + drawn + lost);
  const goalsFor = asNumber(r.goalsFor ?? r.goals_for, 0);
  const goalsAgainst = asNumber(r.goalsAgainst ?? r.goals_against, 0);

  return {
    id: asString(r.id, `${teamId}-standing`),
    competitionId: asString(r.competitionId ?? r.competition_id),
    seasonId: asString(r.seasonId ?? r.season_id),
    groupName: asNullableString(r.groupName ?? r.group_name),
    teamId,
    team: {
      id: teamId,
      name: teamName,
      shortName: teamShort,
      code: teamCode,
      countryId: null,
      venueId: null,
      logoUrl: teamLogo,
      foundedYear: null,
      managerName: null,
      managerPhotoUrl: null,
      currentElo: 1600,
      marketValueEur: null,
      createdAt: nowIso,
      updatedAt: nowIso,
    },
    position: asNumber(r.position, 1),
    played,
    won,
    drawn,
    lost,
    goalsFor,
    goalsAgainst,
    goalDifference: asNumber(r.goalDifference ?? r.goal_difference, goalsFor - goalsAgainst),
    points: asNumber(r.points, won * 3 + drawn),
    form: asNullableString(r.form),
    qualificationStatus: asNullableString(
      r.qualificationStatus ?? r.qualification_status,
    ) as QualificationZoneType | null,
    livePositionDelta: asNumber(r.livePositionDelta ?? r.live_position_delta, 0),
    isLive: asBoolean(r.isLive ?? r.is_live, false),
    updatedAt: asString(r.updatedAt ?? r.updated_at, nowIso),
  };
}

function normalizeStandingsResponse(raw: unknown): StandingsResponse {
  const data = asRecord(raw) ?? {};
  const groupsRaw = Array.isArray(data.groups) ? data.groups : [];

  const groups: StandingsGroup[] = groupsRaw.map((g) => {
    const gr = asRecord(g) ?? {};
    const rowsRaw = Array.isArray(gr.rows) ? gr.rows : [];
    return {
      groupName: asNullableString(gr.groupName ?? gr.group_name),
      rows: rowsRaw.map(normalizeStandingRow),
    };
  });

  return {
    competition: normalizeCompetition(data.competition),
    seasonName: asString(data.seasonName ?? data.season_name, '2025/26'),
    groups,
  };
}

function normalizeCompetitionFixture(raw: unknown, competitionId: string): CompetitionFixture {
  const f = asRecord(raw) ?? {};
  const status = normalizeStatus(f.status);
  const minute = asNullableNumber(f.minute);
  const homeScore = asNumber(f.homeScore ?? f.home_score, 0);
  const awayScore = asNumber(f.awayScore ?? f.away_score, 0);

  const homeTeam = asRecord(f.homeTeam)
    ? normalizeTeamSummary(f.homeTeam, 'Home Team')
    : {
        id: asString(f.home_id ?? f.homeTeamId),
        name: asString(f.home_name ?? f.homeTeamName, 'Home Team'),
        shortName: asNullableString(f.home_short),
        logoUrl: asNullableString(f.home_logo),
      };

  const awayTeam = asRecord(f.awayTeam)
    ? normalizeTeamSummary(f.awayTeam, 'Away Team')
    : {
        id: asString(f.away_id ?? f.awayTeamId),
        name: asString(f.away_name ?? f.awayTeamName, 'Away Team'),
        shortName: asNullableString(f.away_short),
        logoUrl: asNullableString(f.away_logo),
      };

  return {
    id: asString(f.id),
    competitionId: asString(f.competitionId ?? f.competition_id, competitionId),
    homeTeam,
    awayTeam,
    kickoffAt: asString(f.kickoffAt ?? f.kickoff_at, new Date().toISOString()),
    status,
    minute,
    addedTime: asNumber(f.addedTime ?? f.added_time, 0),
    homeScore,
    awayScore,
    homeHtScore: null,
    awayHtScore: null,
    homePenScore: null,
    awayPenScore: null,
    predictions: normalizeSummaryPredictions(f.predictions, homeScore, awayScore, minute, status),
    recentEvents: [],
    matchday: asNullableNumber(f.matchday),
    roundName: asNullableString(f.roundName ?? f.round_name),
  };
}

function normalizePlayer(raw: unknown, currentTeamIdFallback: string | null = null): Player {
  const p = asRecord(raw) ?? {};
  const nowIso = new Date().toISOString();
  const foot = asNullableString(p.preferredFoot ?? p.preferred_foot)?.toUpperCase();
  return {
    id: asString(p.id),
    name: asString(p.name, 'Player'),
    shortName: asNullableString(p.shortName ?? p.short_name),
    displayName: asNullableString(p.displayName ?? p.display_name),
    dateOfBirth: asNullableString(p.dateOfBirth ?? p.date_of_birth),
    nationalityId: asNullableString(p.nationalityId ?? p.nationality_id),
    currentTeamId: asNullableString(p.currentTeamId ?? p.current_team_id) ?? currentTeamIdFallback,
    position: asNullableString(p.position) as PlayerPositionType | null,
    shirtNumber: asNullableNumber(p.shirtNumber ?? p.shirt_number),
    heightCm: asNullableNumber(p.heightCm ?? p.height_cm),
    weightKg: asNullableNumber(p.weightKg ?? p.weight_kg),
    preferredFoot: foot === 'LEFT' || foot === 'RIGHT' || foot === 'BOTH' ? foot : null,
    photoUrl: asNullableString(p.photoUrl ?? p.photo_url),
    marketValueEur: asNullableNumber(p.marketValueEur ?? p.market_value_eur),
    isActive: asBoolean(p.isActive ?? p.is_active, true),
    createdAt: asString(p.createdAt ?? p.created_at, nowIso),
    updatedAt: asString(p.updatedAt ?? p.updated_at, nowIso),
  };
}

function normalizeTeamProfile(raw: unknown): TeamProfileResponse {
  const payload = asRecord(raw) ?? {};
  const t = asRecord(payload.team) ?? payload;
  const nowIso = new Date().toISOString();
  const teamId = asString(t.id);
  const name = asString(t.name, 'Club');
  const shortName = asNullableString(t.shortName ?? t.short_name);

  const squadRaw = Array.isArray(payload.squad) ? payload.squad : [];
  const recentRaw = Array.isArray(payload.recentMatches ?? payload.recent_matches)
    ? ((payload.recentMatches ?? payload.recent_matches) as unknown[])
    : [];
  const eloRaw = Array.isArray(payload.eloHistory ?? payload.elo_history)
    ? ((payload.eloHistory ?? payload.elo_history) as unknown[])
    : [];

  return {
    id: teamId,
    name,
    shortName,
    code: asNullableString(t.code) ?? deriveCodeFromName(name, shortName),
    countryId: asNullableString(t.countryId ?? t.country_id),
    venueId: asNullableString(t.venueId ?? t.venue_id),
    logoUrl: asNullableString(t.logoUrl ?? t.logo_url),
    foundedYear: asNullableNumber(t.foundedYear ?? t.founded_year),
    managerName: asNullableString(t.managerName ?? t.manager_name),
    managerPhotoUrl: asNullableString(t.managerPhotoUrl ?? t.manager_photo_url),
    currentElo: asNumber(t.currentElo ?? t.current_elo, 1650),
    marketValueEur: asNullableNumber(t.marketValueEur ?? t.market_value_eur),
    createdAt: asString(t.createdAt ?? t.created_at, nowIso),
    updatedAt: asString(t.updatedAt ?? t.updated_at, nowIso),
    countryName: asNullableString(t.countryName ?? t.country_name),
    countryFlag: asNullableString(t.countryFlag ?? t.country_flag),
    venueName: asNullableString(t.venueName ?? t.venue_name),
    venueCity: asNullableString(t.venueCity ?? t.venue_city),
    venueCapacity: asNullableNumber(t.venueCapacity ?? t.venue_capacity),
    venueImage: asNullableString(t.venueImage ?? t.venue_image),
    squad: squadRaw.map((p) => normalizePlayer(p, teamId)),
    recentMatches: recentRaw.map((rm): TeamRecentMatch => {
      const m = asRecord(rm) ?? {};
      return {
        id: asString(m.id),
        kickoffAt: asString(m.kickoffAt ?? m.kickoff_at, nowIso),
        status: normalizeStatus(m.status),
        homeScore: asNumber(m.homeScore ?? m.home_score, 0),
        awayScore: asNumber(m.awayScore ?? m.away_score, 0),
        homeTeamName: asString(m.homeTeamName ?? m.home_team_name, 'Home'),
        homeShortName: asNullableString(m.homeShortName ?? m.home_short),
        homeLogoUrl: asNullableString(m.homeLogoUrl ?? m.home_logo),
        awayTeamName: asString(m.awayTeamName ?? m.away_team_name, 'Away'),
        awayShortName: asNullableString(m.awayShortName ?? m.away_short),
        awayLogoUrl: asNullableString(m.awayLogoUrl ?? m.away_logo),
        competitionName: asString(m.competitionName ?? m.competition_name, 'League'),
        competitionShortName: asNullableString(m.competitionShortName ?? m.competition_short),
      };
    }),
    eloHistory: eloRaw.map((e, idx): TeamEloEntry => {
      const er = asRecord(e) ?? {};
      return {
        id: asString(er.id, `${teamId}-elo-${idx}`),
        teamId,
        date: asString(er.date, nowIso),
        elo: asNumber(er.elo, 1650),
        eloDelta: asNullableNumber(er.eloDelta ?? er.elo_delta),
        matchId: asNullableString(er.matchId ?? er.match_id),
      };
    }),
  };
}

function normalizePlayerProfile(raw: unknown): PlayerProfileResponse {
  const payload = asRecord(raw) ?? {};
  const p = asRecord(payload.player) ?? payload;
  const base = normalizePlayer(p);
  const eventsRaw = Array.isArray(payload.recentEvents ?? payload.recent_events)
    ? ((payload.recentEvents ?? payload.recent_events) as unknown[])
    : [];

  return {
    player: {
      ...base,
      nationalityName: asNullableString(p.nationalityName ?? p.nationality_name),
      nationalityFlag: asNullableString(p.nationalityFlag ?? p.nationality_flag),
      teamName: asNullableString(p.teamName ?? p.team_name),
      teamShortName: asNullableString(p.teamShortName ?? p.team_short),
      teamLogoUrl: asNullableString(p.teamLogoUrl ?? p.team_logo),
    },
    recentEvents: eventsRaw.map((ev, idx): PlayerMatchEventLog => {
      const rec = asRecord(ev) ?? {};
      const normalized = normalizeMatchEvent(rec, asString(rec.match_id), undefined, idx);
      return {
        ...normalized,
        kickoffAt: asNullableString(rec.kickoffAt ?? rec.kickoff_at),
        homeTeamName: asNullableString(rec.homeTeamName ?? rec.home_team_name),
        awayTeamName: asNullableString(rec.awayTeamName ?? rec.away_team_name),
        competitionShort: asNullableString(rec.competitionShort ?? rec.competition_short),
      };
    }),
  };
}

function normalizeNewsArticle(raw: unknown): NewsArticle {
  const n = asRecord(raw) ?? {};
  const nowIso = new Date().toISOString();
  return {
    id: asString(n.id),
    sourceName: asString(n.sourceName ?? n.source_name, 'FootStats Wire'),
    sourceUrl: asString(n.sourceUrl ?? n.source_url, '#'),
    sourceTier: asNumber(n.sourceTier ?? n.source_tier, 2),
    title: asString(n.title, 'Untitled Report'),
    summary: asNullableString(n.summary),
    content: asNullableString(n.content),
    thumbnailUrl: asNullableString(n.thumbnailUrl ?? n.thumbnail_url),
    author: asNullableString(n.author),
    publishedAt: asString(n.publishedAt ?? n.published_at, nowIso),
    category: asNullableString(n.category) as NewsCategoryType | null,
    canonicalStoryId: asNullableString(n.canonicalStoryId ?? n.canonical_story_id),
    taggedCompetitionIds: asStringArray(n.taggedCompetitionIds ?? n.tagged_competition_ids),
    taggedTeamIds: asStringArray(n.taggedTeamIds ?? n.tagged_team_ids),
    taggedPlayerIds: asStringArray(n.taggedPlayerIds ?? n.tagged_player_ids),
    isPublished: asBoolean(n.isPublished ?? n.is_published, true),
    createdAt: asString(n.createdAt ?? n.created_at, nowIso),
  };
}

function normalizeSearchResponse(raw: unknown): SearchResponse {
  const s = asRecord(raw) ?? {};
  const resultsRaw = Array.isArray(s.results) ? s.results : [];
  const results: SearchResult[] = resultsRaw.map((r) => {
    const rec = asRecord(r) ?? {};
    const typeRaw = asString(rec.type, 'TEAM').toUpperCase();
    const type: SearchResult['type'] =
      typeRaw === 'COMPETITION' || typeRaw === 'PLAYER' ? typeRaw : 'TEAM';
    return {
      type,
      id: asString(rec.id),
      name: asString(rec.name, 'Result'),
      subtitle: asNullableString(rec.subtitle),
      imageUrl: asNullableString(rec.imageUrl ?? rec.image_url),
      score: asNumber(rec.score, 0),
    };
  });

  return {
    query: asString(s.query),
    results,
    total: asNumber(s.total, results.length),
    processingTimeMs: asNumber(s.processingTimeMs ?? s.processing_time_ms, 0),
  };
}

// ─── HTTP Transport Helpers ──────────────────────────────────

async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 5000);

  try {
    const response = await fetch(`${API_BASE_URL}${path}`, {
      ...init,
      headers: {
        'Content-Type': 'application/json',
        ...init?.headers,
      },
      signal: init?.signal ?? controller.signal,
    });

    const json = (await response.json().catch(() => null)) as ApiResponse<T> | null;

    if (!response.ok || !json || !json.success) {
      throw new ApiClientError(
        json?.error?.message || `Request failed with status ${response.status}`,
        response.status,
        json?.error?.code || 'HTTP_ERROR',
        json?.error?.details,
      );
    }

    return json.data;
  } finally {
    clearTimeout(timeoutId);
  }
}

async function apiFetchRaw<T>(path: string, init?: RequestInit): Promise<T> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 5000);

  try {
    const response = await fetch(`${API_BASE_URL}${path}`, {
      ...init,
      headers: {
        'Content-Type': 'application/json',
        ...init?.headers,
      },
      signal: init?.signal ?? controller.signal,
    });

    const json = (await response.json().catch(() => null)) as
      | (ApiResponse<unknown> & T)
      | null;

    if (!response.ok || !json || json.success === false) {
      throw new ApiClientError(
        json?.error?.message || `Request failed with status ${response.status}`,
        response.status,
        json?.error?.code || 'HTTP_ERROR',
        json?.error?.details,
      );
    }

    return json;
  } finally {
    clearTimeout(timeoutId);
  }
}

// ─── Public Typed & Normalized API Client ────────────────────

export const api = {
  matches: {
    getLive: async (): Promise<CompetitionMatchGroup[]> => {
      const raw = await apiFetch<unknown>('/api/v1/matches/live');
      return normalizeCompetitionMatchGroups(raw);
    },
    getByDate: async (date: string): Promise<CompetitionMatchGroup[]> => {
      const raw = await apiFetch<unknown>(
        `/api/v1/matches/by-date?date=${encodeURIComponent(date)}`,
      );
      return normalizeCompetitionMatchGroups(raw);
    },
    getDetail: async (id: string): Promise<MatchDetailResponse> => {
      const raw = await apiFetch<unknown>(`/api/v1/matches/${encodeURIComponent(id)}`);
      return normalizeMatchDetail(raw);
    },
  },
  competitions: {
    list: async (): Promise<CompetitionWithMeta[]> => {
      const raw = await apiFetch<unknown>('/api/v1/competitions');
      return Array.isArray(raw) ? raw.map(normalizeCompetition) : [];
    },
    getStandings: async (id: string): Promise<StandingsResponse> => {
      const raw = await apiFetch<unknown>(
        `/api/v1/competitions/${encodeURIComponent(id)}/standings`,
      );
      return normalizeStandingsResponse(raw);
    },
    getFixtures: async (id: string): Promise<CompetitionFixture[]> => {
      const raw = await apiFetch<unknown>(
        `/api/v1/competitions/${encodeURIComponent(id)}/fixtures`,
      );
      return Array.isArray(raw) ? raw.map((f) => normalizeCompetitionFixture(f, id)) : [];
    },
    getMatches: async (id: string): Promise<CompetitionFixture[]> => {
      const raw = await apiFetch<unknown>(
        `/api/v1/competitions/${encodeURIComponent(id)}/fixtures`,
      );
      return Array.isArray(raw) ? raw.map((f) => normalizeCompetitionFixture(f, id)) : [];
    },
  },
  teams: {
    getProfile: async (id: string): Promise<TeamProfileResponse> => {
      const raw = await apiFetch<unknown>(`/api/v1/teams/${encodeURIComponent(id)}`);
      return normalizeTeamProfile(raw);
    },
    getPlayer: async (id: string): Promise<PlayerProfileResponse> => {
      const raw = await apiFetch<unknown>(`/api/v1/players/${encodeURIComponent(id)}`);
      return normalizePlayerProfile(raw);
    },
  },
  players: {
    getProfile: async (id: string): Promise<PlayerProfileResponse> => {
      const raw = await apiFetch<unknown>(`/api/v1/players/${encodeURIComponent(id)}`);
      return normalizePlayerProfile(raw);
    },
  },
  predictions: {
    getPreMatch: async (id: string): Promise<PreMatchPrediction | null> => {
      const raw = await apiFetch<unknown>(
        `/api/v1/predictions/pre-match/${encodeURIComponent(id)}`,
      );
      const rec = asRecord(raw);
      const preds = asRecord(rec?.predictions);
      return normalizePreMatchPrediction(preds?.preMatch ?? preds?.pre_match ?? rec?.predictions);
    },
    getLive: async (id: string): Promise<LivePrediction | null> => {
      const raw = await apiFetch<unknown>(
        `/api/v1/predictions/live/${encodeURIComponent(id)}`,
      );
      const rec = asRecord(raw);
      return normalizeLivePrediction(rec?.live ?? rec?.preMatch);
    },
    getProbabilityTicks: async (id: string): Promise<ProbabilityTick[]> => {
      const raw = await apiFetch<unknown>(
        `/api/v1/predictions/probability-ticks/${encodeURIComponent(id)}`,
      );
      const rec = asRecord(raw);
      const ticks = Array.isArray(raw) ? raw : Array.isArray(rec?.ticks) ? rec.ticks : [];
      return ticks.map((t) => normalizeProbabilityTick(t, id));
    },
    getMomentum: async (id: string): Promise<MomentumTick[]> => {
      const raw = await apiFetch<unknown>(
        `/api/v1/predictions/momentum/${encodeURIComponent(id)}`,
      );
      const rec = asRecord(raw);
      const ticks = Array.isArray(raw) ? raw : Array.isArray(rec?.ticks) ? rec.ticks : [];
      return ticks.map((t) => normalizeMomentumTick(t, id));
    },
  },
  news: {
    list: async (params?: {
      competitionId?: string;
      teamId?: string;
      category?: NewsCategoryType;
      page?: number;
      perPage?: number;
    }): Promise<NewsListResponse> => {
      const searchParams = new URLSearchParams();
      if (params?.competitionId) searchParams.set('competitionId', params.competitionId);
      if (params?.teamId) searchParams.set('teamId', params.teamId);
      if (params?.category) searchParams.set('category', params.category);
      if (params?.page) searchParams.set('page', String(params.page));
      if (params?.perPage) searchParams.set('perPage', String(params.perPage));
      const qs = searchParams.toString();
      const raw = await apiFetchRaw<{ data: unknown[]; meta?: NewsListResponse['meta'] }>(
        `/api/v1/news${qs ? `?${qs}` : ''}`,
      );
      const articles = Array.isArray(raw.data) ? raw.data.map(normalizeNewsArticle) : [];
      return {
        success: true,
        data: articles,
        meta: {
          page: raw.meta?.page ?? params?.page ?? 1,
          perPage: raw.meta?.perPage ?? params?.perPage ?? 20,
          total: raw.meta?.total ?? articles.length,
          totalPages: raw.meta?.totalPages ?? 1,
        },
      };
    },
  },
  search: {
    query: async (q: string, limit = 20): Promise<SearchResponse> => {
      const trimmed = q.trim();
      if (trimmed.length < 2) {
        return { query: trimmed, results: [], total: 0, processingTimeMs: 0 };
      }
      const raw = await apiFetch<unknown>(
        `/api/v1/search?q=${encodeURIComponent(trimmed)}&limit=${limit}`,
      );
      return normalizeSearchResponse(raw);
    },
  },
};
