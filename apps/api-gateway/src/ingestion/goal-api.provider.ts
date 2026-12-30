// ═══════════════════════════════════════════════════════════════
// FootStats — Goal API Data Provider Adapter
// ═══════════════════════════════════════════════════════════════
//
// Secondary external DataProvider implementation for Goal API
// with:
//   - Sliding-window per-minute & daily quota rate limiting
//   - Bounded exponential-backoff retries & per-attempt timeouts
//   - Two-tier (in-memory + Redis) fresh & stale fallback caching
//

import {
  MatchStatus,
  EventType,
  type MatchStatusType,
  type EventTypeValue,
} from '@footstats/shared-types';
import { getRedis } from '../infra/redis';
import {
  SlidingWindowRateLimiter,
  type CacheStore,
} from './api-football.provider';
import type {
  DataProvider,
  RawMatchData,
  RawTeamStats,
  RawMatchEvent,
  RawLineupData,
  RawStandingRow,
  RawFixture,
} from './provider.interface';

// ─── Constants & Mappings ────────────────────────────────────

export const DEFAULT_GOAL_API_BASE_URL = 'https://api.goal-api.com/v1';
export const DEFAULT_GOAL_API_AUTH_HEADER = 'x-api-key';
export const DEFAULT_GOAL_API_AUTH_SCHEME: GoalApiAuthScheme = 'bearer';
export const MIN_GOAL_API_TIMEOUT_MS = 1;
export const MAX_GOAL_API_TIMEOUT_MS = 30_000;
export const MAX_GOAL_API_RETRIES = 5;
export const MAX_GOAL_API_RETRY_BASE_DELAY_MS = 5_000;
export const MAX_GOAL_API_RETRY_DELAY_MS = 15_000;
export const MAX_GOAL_API_FIXTURE_DAYS = 14;
export const GOAL_API_LEAGUE_CATALOG_TTL_MS = 24 * 60 * 60 * 1000;

export const GOAL_API_ROUTES = {
  liveFixtures: '/fixtures/live',
  fixturesByDate: (date: string) => `/fixtures/date/${encodeURIComponent(date)}`,
  fixtureEvents: (fixtureId: string) => `/fixtures/${encodeURIComponent(fixtureId)}/events`,
  fixtureLineups: (fixtureId: string) => `/fixtures/${encodeURIComponent(fixtureId)}/lineups`,
  fixturePredictions: (fixtureId: string) =>
    `/fixtures/${encodeURIComponent(fixtureId)}/predictions`,
  leagues: '/leagues',
  leagueStandings: (leagueId: string) => `/standings/${encodeURIComponent(leagueId)}`,
  teams: '/teams',
  players: '/players',
  news: '/news',
} as const;

export function isGoalApiEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const enabled = (env['GOAL_API_ENABLED'] ?? '').trim().toLowerCase() === 'true';
  const apiKey = (env['GOAL_API_KEY'] ?? '').trim();
  return enabled && apiKey.length > 0;
}

export const DEFAULT_GOAL_API_COMPETITIONS: readonly string[] = [
  'PL',
  'LL',
  'SA',
  'BL',
  'L1',
  'UCL',
];

export const COMPETITION_CODE_TO_GOAL_API_ID: Record<string, string> = {
  PL: 'PL',
  LL: 'LL',
  SA: 'SA',
  BL: 'BL',
  BL1: 'BL1',
  L1: 'L1',
  FL1: 'FL1',
  CL: 'UCL',
  UCL: 'UCL',
  WC: 'WC',
  UNL: 'UNL',
  INT: 'INT',
};

interface GoalApiLeagueAlias {
  codes: readonly string[];
  names: readonly string[];
  country?: string;
}

const GOAL_API_LEAGUE_ALIASES: Record<string, GoalApiLeagueAlias> = {
  PL: {
    codes: ['PL', 'EPL', 'ENG1'],
    names: ['premier league', 'english premier league'],
    country: 'england',
  },
  EPL: {
    codes: ['PL', 'EPL', 'ENG1'],
    names: ['premier league', 'english premier league'],
    country: 'england',
  },
  LL: {
    codes: ['LL', 'PD', 'LAL', 'LALIGA', 'ESP1'],
    names: ['la liga', 'laliga', 'primera division', 'laliga ea sports'],
    country: 'spain',
  },
  PD: {
    codes: ['LL', 'PD', 'LAL', 'LALIGA', 'ESP1'],
    names: ['la liga', 'laliga', 'primera division', 'laliga ea sports'],
    country: 'spain',
  },
  LAL: {
    codes: ['LL', 'PD', 'LAL', 'LALIGA', 'ESP1'],
    names: ['la liga', 'laliga', 'primera division', 'laliga ea sports'],
    country: 'spain',
  },
  SA: {
    codes: ['SA', 'ITA1'],
    names: ['serie a'],
    country: 'italy',
  },
  BL: {
    codes: ['BL', 'BL1', 'BUN', 'GER1'],
    names: ['bundesliga'],
    country: 'germany',
  },
  BL1: {
    codes: ['BL', 'BL1', 'BUN', 'GER1'],
    names: ['bundesliga'],
    country: 'germany',
  },
  L1: {
    codes: ['L1', 'FL1', 'FRA1'],
    names: ['ligue 1'],
    country: 'france',
  },
  FL1: {
    codes: ['L1', 'FL1', 'FRA1'],
    names: ['ligue 1'],
    country: 'france',
  },
  CL: {
    codes: ['CL', 'UCL'],
    names: ['uefa champions league', 'champions league'],
  },
  UCL: {
    codes: ['CL', 'UCL'],
    names: ['uefa champions league', 'champions league'],
  },
  WC: {
    codes: ['WC', 'FWC'],
    names: ['fifa world cup', 'world cup'],
  },
  FWC: {
    codes: ['WC', 'FWC'],
    names: ['fifa world cup', 'world cup'],
  },
  UNL: {
    codes: ['UNL', 'NL'],
    names: ['uefa nations league', 'nations league'],
  },
  NL: {
    codes: ['UNL', 'NL'],
    names: ['uefa nations league', 'nations league'],
  },
  INT: {
    codes: ['INT', 'INTL'],
    names: ['international friendlies', 'friendlies'],
  },
  INTL: {
    codes: ['INT', 'INTL'],
    names: ['international friendlies', 'friendlies'],
  },
};

function normalizeLeagueText(value: string | null | undefined): string {
  if (!value) return '';
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

// ─── Public Interfaces ───────────────────────────────────────

export type GoalApiAuthScheme = 'header' | 'bearer';

export interface GoalApiCacheTtls {
  live: number;
  fixtures: number;
  standings: number;
  health: number;
  staleFallback: number;
}

export interface GoalApiConfig {
  apiKey?: string;
  baseUrl?: string;
  authHeader?: string;
  authScheme?: GoalApiAuthScheme;
  competitionIds?: string[];
  filterCompetitions?: boolean;
  season?: number;
  requestsPerMinute?: number;
  dailyQuota?: number;
  requestTimeoutMs?: number;
  maxRetries?: number;
  retryBaseDelayMs?: number;
  cacheTtlSeconds?: Partial<GoalApiCacheTtls>;
  fetchFn?: typeof fetch;
  redisClient?: CacheStore | null;
  nowFn?: () => number;
  sleepFn?: (ms: number) => Promise<void>;
}

interface ResolvedGoalApiConfig {
  apiKey: string;
  baseUrl: string;
  authHeader: string;
  authScheme: GoalApiAuthScheme;
  competitionIds: string[];
  filterCompetitions: boolean;
  season: number;
  requestsPerMinute: number;
  dailyQuota: number;
  requestTimeoutMs: number;
  maxRetries: number;
  retryBaseDelayMs: number;
  cacheTtlSeconds: GoalApiCacheTtls;
  fetchFn: typeof fetch;
  redisClient: CacheStore | null | undefined;
  nowFn: () => number;
  sleepFn: (ms: number) => Promise<void>;
}

// ─── Goal API Response Shapes ────────────────────────────────

export interface GoalApiEnvelope<T> {
  success?: boolean;
  data: T;
  error?: string | { code?: string; message?: string } | null;
  meta?: {
    rateLimitRemaining?: number;
  };
}

export interface GoalApiErrorEnvelope {
  success?: boolean;
  message?: string | null;
  code?: string | number | null;
  category?: string | null;
  details?: unknown;
  correlationId?: string | null;
  timestamp?: string | null;
}

export interface GoalApiTeamRef {
  id: string | number;
  name: string;
}

export interface GoalApiCompetitionRef {
  id: string | number;
  apiId?: string | number | null;
  code?: string | null;
  name: string;
  shortName?: string | null;
  countryName?: string | null;
}

export interface GoalApiEventItem {
  type?: string | null;
  detail?: string | null;
  minute?: number | null;
  addedTime?: number | null;
  playerName?: string | null;
  relatedPlayerName?: string | null;
  teamSide?: 'home' | 'away' | null;
  teamId?: string | number | null;
  comments?: string | null;
}

export interface GoalApiTeamStatValues {
  possession?: number | string | null;
  xg?: number | string | null;
  totalShots?: number | string | null;
  shotsOnTarget?: number | string | null;
  corners?: number | string | null;
  fouls?: number | string | null;
  yellowCards?: number | string | null;
  redCards?: number | string | null;
  passes?: number | string | null;
  passAccuracy?: number | string | null;
}

export interface GoalApiTeamStatsPayload {
  home?: GoalApiTeamStatValues;
  away?: GoalApiTeamStatValues;
}

export interface GoalApiLineupPlayer {
  name?: string | null;
  number?: number | null;
  position?: string | null;
  isStarter?: boolean;
}

export interface GoalApiLineupSide {
  formation?: string | null;
  players?: GoalApiLineupPlayer[];
  starters?: GoalApiLineupPlayer[];
  substitutes?: GoalApiLineupPlayer[];
}

export interface GoalApiLineupPayload {
  home?: GoalApiLineupSide;
  away?: GoalApiLineupSide;
}

export interface GoalApiMatchItem {
  id: string | number;
  status?: string | null;
  matchStatus?: string | null;
  matchPeriod?: string | null;
  minute?: number | null;
  matchElapsed?: number | null;
  matchMinute?: number | null;
  addedTime?: number | null;
  matchExtra?: number | null;
  kickoffAt?: string | null;
  kickoffUtc?: string | null;
  date?: string | null;
  competition?: GoalApiCompetitionRef | null;
  league?: GoalApiCompetitionRef | null;
  leagueId?: string | number | null;
  leagueCode?: string | null;
  leagueName?: string | null;
  countryName?: string | null;
  homeTeam?: GoalApiTeamRef | null;
  awayTeam?: GoalApiTeamRef | null;
  homeTeamId?: string | number | null;
  homeTeamName?: string | null;
  homeTeamScore?: number | string | null;
  awayTeamId?: string | number | null;
  awayTeamName?: string | null;
  awayTeamScore?: number | string | null;
  score?: {
    home?: number | string | null;
    away?: number | string | null;
    halftime?: {
      home?: number | string | null;
      away?: number | string | null;
    } | null;
  } | null;
  matchday?: number | null;
  round?: string | null;
  roundName?: string | null;
  venue?: string | { name?: string | null } | null;
  venueName?: string | null;
  stats?: GoalApiTeamStatsPayload;
  events?: GoalApiEventItem[];
  lineups?: GoalApiLineupPayload;
}

export interface GoalApiStandingItem {
  position: number;
  team: GoalApiTeamRef;
  played: number;
  won: number;
  drawn: number;
  lost: number;
  goalsFor: number;
  goalsAgainst: number;
  points: number;
  form?: string | null;
}

export interface GoalApiHealthResponse {
  status?: string;
  healthy?: boolean;
  rateLimitRemaining?: number | null;
  remaining?: number | null;
}

// ─── Pure Mapping Helpers ────────────────────────────────────

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toIdString(value: unknown): string {
  if (typeof value === 'string') {
    return value.trim();
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
  return '';
}

function toTrimmedString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function parseOptionalInt(value: unknown): number | undefined {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? Math.trunc(value) : undefined;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return undefined;
    const parsed = Number.parseInt(trimmed, 10);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

function normalizeBaseUrl(raw: string | undefined): string {
  const stripped = (raw ?? '').trim().replace(/\/+$/, '');
  return stripped.length > 0 ? stripped : DEFAULT_GOAL_API_BASE_URL;
}

function parseGoalApiRateLimitRemainingHeader(headers: Headers | undefined): number | null {
  if (!headers) return null;
  for (const name of ['x-ratelimit-remaining', 'x-ratelimit-requests-remaining', 'ratelimit-remaining']) {
    const raw = headers.get(name);
    if (raw === null) continue;
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const parsed = Number.parseInt(trimmed, 10);
    if (Number.isFinite(parsed) && parsed >= 0) {
      return parsed;
    }
  }
  return null;
}

function normalizeAuthHeader(raw: string | undefined): string {
  const trimmed = (raw ?? '').trim();
  return trimmed.length > 0 ? trimmed : DEFAULT_GOAL_API_AUTH_HEADER;
}

export function mapGoalApiStatus(status: string | null | undefined): MatchStatusType {
  const code = typeof status === 'string' ? status.trim().toUpperCase() : '';
  switch (code) {
    case 'TBD':
      return MatchStatus.TO_BE_DEFINED;
    case 'NS':
    case 'SCHEDULED':
    case 'NOT_STARTED':
    case 'UPCOMING':
    case 'TIMED':
      return MatchStatus.SCHEDULED;
    case '1H':
    case 'FIRST_HALF':
    case 'LIVE':
    case 'IN_PLAY':
      return MatchStatus.FIRST_HALF;
    case 'HT':
    case 'HALFTIME':
    case 'HALF_TIME':
      return MatchStatus.HALFTIME;
    case '2H':
    case 'SECOND_HALF':
      return MatchStatus.SECOND_HALF;
    case 'ET':
    case 'EXTRA_TIME':
    case 'EXTRA_TIME_FIRST_HALF':
      return MatchStatus.EXTRA_TIME_FIRST_HALF;
    case 'BT':
      return MatchStatus.BREAK_TIME;
    case 'P':
    case 'PENALTIES':
      return MatchStatus.PENALTY_SHOOTOUT;
    case 'FT':
    case 'FINISHED':
    case 'FULL_TIME':
      return MatchStatus.FULL_TIME;
    case 'AET':
    case 'AFTER_EXTRA_TIME':
      return MatchStatus.AFTER_EXTRA_TIME;
    case 'AP':
    case 'PEN':
    case 'AFTER_PENALTIES':
      return MatchStatus.AFTER_PENALTIES;
    case 'SUSP':
    case 'SUSPENDED':
    case 'INT':
      return MatchStatus.SUSPENDED;
    case 'PST':
    case 'POSTPONED':
      return MatchStatus.POSTPONED;
    case 'CANC':
    case 'CANCELLED':
      return MatchStatus.CANCELLED;
    case 'ABD':
    case 'ABANDONED':
      return MatchStatus.ABANDONED;
    case 'AWD':
    case 'AWARDED':
      return MatchStatus.AWARDED;
    case 'WO':
    case 'WALKOVER':
      return MatchStatus.WALKOVER;
    default:
      return MatchStatus.SCHEDULED;
  }
}

const DISRUPTION_MATCH_STATUSES = new Set([
  'POSTPONED',
  'PST',
  'CANCELLED',
  'CANC',
  'SUSPENDED',
  'SUSP',
  'ABANDONED',
  'ABD',
  'AWARDED',
  'AWD',
  'WALKOVER',
  'WO',
]);

function resolveGoalApiRawStatus(rawItem: Record<string, unknown>): string | undefined {
  const matchStatus = toTrimmedString(rawItem['matchStatus'] ?? rawItem['match_status']);
  if (matchStatus && DISRUPTION_MATCH_STATUSES.has(matchStatus.toUpperCase())) {
    return matchStatus;
  }
  const matchPeriod = toTrimmedString(rawItem['matchPeriod'] ?? rawItem['match_period']);
  if (matchPeriod) return matchPeriod;
  if (matchStatus) return matchStatus;
  const legacyStatus = toTrimmedString(rawItem['status']);
  if (legacyStatus) return legacyStatus;

  const legacyLive = rawItem['match_live'] ?? rawItem['matchLive'];
  if (legacyLive === true || legacyLive === 1 || legacyLive === '1') {
    return 'LIVE';
  }
  return undefined;
}

export function expandDateRange(
  from: string,
  to: string,
  maxDays = MAX_GOAL_API_FIXTURE_DAYS,
): string[] {
  if (!Number.isFinite(maxDays) || maxDays <= 0) return [];
  const parseUtcDate = (raw: string): Date | null => {
    const trimmed = raw.trim().slice(0, 10);
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
    if (!match || !match[1] || !match[2] || !match[3]) return null;
    const year = Number.parseInt(match[1], 10);
    const month = Number.parseInt(match[2], 10);
    const day = Number.parseInt(match[3], 10);
    const date = new Date(Date.UTC(year, month - 1, day));
    if (
      date.getUTCFullYear() !== year ||
      date.getUTCMonth() !== month - 1 ||
      date.getUTCDate() !== day
    ) {
      return null;
    }
    return date;
  };

  const start = parseUtcDate(from);
  const end = parseUtcDate(to);
  if (!start || !end || start.getTime() > end.getTime()) return [];

  const dates: string[] = [];
  const cursor = new Date(start.getTime());
  const cap = Math.floor(maxDays);
  while (cursor.getTime() <= end.getTime() && dates.length < cap) {
    dates.push(cursor.toISOString().slice(0, 10));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return dates;
}

function matchesConfiguredCompetition(item: unknown, allowed: Set<string>): boolean {
  if (!isRecord(item)) return false;
  const compRec = isRecord(item['competition'])
    ? item['competition']
    : isRecord(item['league'])
      ? item['league']
      : null;

  const candidates = [
    toIdString(compRec?.['id']),
    toTrimmedString(compRec?.['code']) ?? '',
    toTrimmedString(compRec?.['name']) ?? '',
    toIdString(item['leagueId']),
    toTrimmedString(item['leagueCode']) ?? '',
    toTrimmedString(item['leagueName']) ?? '',
  ];

  for (const candidate of candidates) {
    const normalized = candidate.trim().toUpperCase();
    if (normalized.length > 0 && allowed.has(normalized)) {
      return true;
    }
  }
  return false;
}

export function mapGoalApiEventType(
  type: string | null | undefined,
  detail?: string | null,
): EventTypeValue | null {
  const normalizedType =
    typeof type === 'string' ? type.trim().toLowerCase().replace(/[\s-]+/g, '_') : '';
  const normalizedDetail = typeof detail === 'string' ? detail.trim().toLowerCase() : '';

  switch (normalizedType) {
    case 'own_goal':
      return EventType.OWN_GOAL;
    case 'penalty_goal':
      return EventType.PENALTY_GOAL;
    case 'penalty_miss':
    case 'missed_penalty':
      return EventType.PENALTY_MISS;
    case 'goal':
      if (normalizedDetail.includes('own goal') || normalizedDetail.includes('own_goal')) {
        return EventType.OWN_GOAL;
      }
      if (normalizedDetail.includes('missed penalty') || normalizedDetail.includes('penalty miss')) {
        return EventType.PENALTY_MISS;
      }
      if (normalizedDetail.includes('penalty')) {
        return EventType.PENALTY_GOAL;
      }
      return EventType.GOAL;
    case 'second_yellow':
    case 'second_yellow_card':
      return EventType.SECOND_YELLOW;
    case 'red_card':
    case 'red':
      return EventType.RED_CARD;
    case 'yellow_card':
    case 'yellow':
      return EventType.YELLOW_CARD;
    case 'card':
      if (normalizedDetail.includes('second yellow') || normalizedDetail.includes('second_yellow')) {
        return EventType.SECOND_YELLOW;
      }
      if (normalizedDetail.includes('red')) {
        return EventType.RED_CARD;
      }
      return EventType.YELLOW_CARD;
    case 'substitution':
    case 'subst':
    case 'sub':
      return EventType.SUBSTITUTION;
    case 'var_goal_disallowed':
      return EventType.VAR_GOAL_DISALLOWED;
    case 'var_goal_confirmed':
      return EventType.VAR_GOAL_CONFIRMED;
    case 'var_penalty_cancelled':
      return EventType.VAR_PENALTY_CANCELLED;
    case 'var_penalty_awarded':
      return EventType.VAR_PENALTY_AWARDED;
    case 'var_red_card':
      return EventType.VAR_RED_CARD;
    case 'var':
    case 'var_decision': {
      const isCancel =
        normalizedDetail.includes('cancel') || normalizedDetail.includes('disallow');
      const isConfirm = normalizedDetail.includes('confirm');
      if (normalizedDetail.includes('goal')) {
        if (isCancel) return EventType.VAR_GOAL_DISALLOWED;
        if (isConfirm) return EventType.VAR_GOAL_CONFIRMED;
      }
      if (normalizedDetail.includes('penalty')) {
        return isCancel ? EventType.VAR_PENALTY_CANCELLED : EventType.VAR_PENALTY_AWARDED;
      }
      if (normalizedDetail.includes('card') || normalizedDetail.includes('red')) {
        return EventType.VAR_RED_CARD;
      }
      return EventType.VAR_DECISION;
    }
    default:
      return null;
  }
}

export function parseGoalApiMatchday(
  matchday: number | null | undefined,
  round: string | null | undefined,
): number | null {
  const numericMatchday = parseOptionalInt(matchday);
  if (numericMatchday !== undefined && numericMatchday > 0) {
    return numericMatchday;
  }
  if (typeof round !== 'string') return null;
  const match = round.match(/(\d+)\s*$/) ?? round.match(/(\d+)/);
  if (!match || !match[1]) return null;
  const parsed = Number.parseInt(match[1], 10);
  return Number.isFinite(parsed) ? parsed : null;
}

function parseNumericStat(value: unknown): number | undefined {
  if (value === null || value === undefined) return undefined;
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : undefined;
  }
  if (typeof value !== 'string') return undefined;
  const cleaned = value.replace('%', '').trim();
  if (!cleaned) return undefined;
  const parsed = Number.parseFloat(cleaned);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function mapSingleSideStats(values: unknown): RawTeamStats['home'] {
  const out: RawTeamStats['home'] = {};
  if (!isRecord(values)) return out;

  const possession = parseNumericStat(values['possession']);
  const xg = parseNumericStat(values['xg']);
  const totalShots = parseNumericStat(values['totalShots']);
  const shotsOnTarget = parseNumericStat(values['shotsOnTarget']);
  const corners = parseNumericStat(values['corners']);
  const fouls = parseNumericStat(values['fouls']);
  const yellowCards = parseNumericStat(values['yellowCards']);
  const redCards = parseNumericStat(values['redCards']);
  const passes = parseNumericStat(values['passes']);
  const passAccuracy = parseNumericStat(values['passAccuracy']);

  if (possession !== undefined) out.possession = possession;
  if (xg !== undefined) out.xg = xg;
  if (totalShots !== undefined) out.totalShots = totalShots;
  if (shotsOnTarget !== undefined) out.shotsOnTarget = shotsOnTarget;
  if (corners !== undefined) out.corners = corners;
  if (fouls !== undefined) out.fouls = fouls;
  if (yellowCards !== undefined) out.yellowCards = yellowCards;
  if (redCards !== undefined) out.redCards = redCards;
  if (passes !== undefined) out.passes = passes;
  if (passAccuracy !== undefined) out.passAccuracy = passAccuracy;

  return out;
}

export function mapGoalApiStats(
  stats: GoalApiMatchItem['stats'],
): RawTeamStats | undefined {
  const rawStats: unknown = stats;
  if (!isRecord(rawStats)) return undefined;

  const home = mapSingleSideStats(rawStats['home']);
  const away = mapSingleSideStats(rawStats['away']);

  if (Object.keys(home).length === 0 && Object.keys(away).length === 0) {
    return undefined;
  }

  return { home, away };
}

function mapLineupSide(side: unknown): RawLineupData['home'] {
  if (!isRecord(side)) {
    return { formation: '', players: [] };
  }

  const players: RawLineupData['home']['players'] = [];
  const pushPlayer = (entry: unknown, defaultStarter: boolean): void => {
    if (!isRecord(entry)) return;
    players.push({
      name: toTrimmedString(entry['name']) ?? 'Unknown',
      number: parseOptionalInt(entry['number']) ?? 0,
      position: toTrimmedString(entry['position']) ?? '',
      isStarter:
        typeof entry['isStarter'] === 'boolean' ? entry['isStarter'] : defaultStarter,
    });
  };

  const combined = side['players'];
  if (Array.isArray(combined) && combined.length > 0) {
    for (const p of combined) {
      pushPlayer(p, true);
    }
  } else {
    const starters = side['starters'];
    if (Array.isArray(starters)) {
      for (const p of starters) {
        pushPlayer(p, true);
      }
    }
    const substitutes = side['substitutes'];
    if (Array.isArray(substitutes)) {
      for (const p of substitutes) {
        pushPlayer(p, false);
      }
    }
  }

  return {
    formation: toTrimmedString(side['formation']) ?? '',
    players,
  };
}

export function mapGoalApiLineups(
  lineups: GoalApiMatchItem['lineups'],
): RawLineupData | undefined {
  const rawLineups: unknown = lineups;
  if (!isRecord(rawLineups)) return undefined;
  if (!isRecord(rawLineups['home']) && !isRecord(rawLineups['away'])) return undefined;
  return {
    home: mapLineupSide(rawLineups['home']),
    away: mapLineupSide(rawLineups['away']),
  };
}

export function mapGoalApiEvents(
  rawEvents: unknown,
  homeTeamIdStr = '',
): RawMatchEvent[] {
  const events: RawMatchEvent[] = [];
  if (!Array.isArray(rawEvents)) return events;

  for (const ev of rawEvents) {
    if (!isRecord(ev)) continue;

    const evType = typeof ev['type'] === 'string' ? ev['type'] : undefined;
    const evDetail = typeof ev['detail'] === 'string' ? ev['detail'] : undefined;
    const mappedType = mapGoalApiEventType(evType, evDetail);
    if (!mappedType) continue;

    const rawSide = toTrimmedString(ev['teamSide'])?.toLowerCase();
    let teamSide: 'home' | 'away';
    if (rawSide === 'home' || rawSide === 'away') {
      teamSide = rawSide;
    } else {
      const eventTeamId = toIdString(ev['teamId']);
      teamSide =
        homeTeamIdStr.length > 0 && eventTeamId.length > 0 && eventTeamId === homeTeamIdStr
          ? 'home'
          : 'away';
    }

    const rawEvent: RawMatchEvent = {
      eventType: mappedType,
      minute: Math.max(0, parseOptionalInt(ev['minute'] ?? ev['elapsed']) ?? 0),
      addedTime: Math.max(0, parseOptionalInt(ev['addedTime'] ?? ev['extra']) ?? 0),
      playerName: toTrimmedString(ev['playerName']),
      relatedPlayerName: toTrimmedString(ev['relatedPlayerName']),
      teamSide,
    };

    const detailText = toTrimmedString(ev['detail']);
    const commentsText = toTrimmedString(ev['comments']);
    if (detailText || commentsText) {
      rawEvent.detail = {
        ...(detailText ? { detail: detailText } : {}),
        ...(commentsText ? { comments: commentsText } : {}),
      };
    }

    events.push(rawEvent);
  }

  return events;
}

export function mapGoalApiMatchToRawMatch(
  item: GoalApiMatchItem,
  providerName = 'goal-api',
): RawMatchData {
  const rawItem: Record<string, unknown> = isRecord(item) ? item : {};
  const homeTeamRec = isRecord(rawItem['homeTeam']) ? rawItem['homeTeam'] : null;
  const awayTeamRec = isRecord(rawItem['awayTeam']) ? rawItem['awayTeam'] : null;
  const compRec = isRecord(rawItem['competition'])
    ? rawItem['competition']
    : isRecord(rawItem['league'])
      ? rawItem['league']
      : null;
  const scoreRec = isRecord(rawItem['score']) ? rawItem['score'] : null;
  const htRec = scoreRec && isRecord(scoreRec['halftime']) ? scoreRec['halftime'] : null;

  const homeTeamIdStr = toIdString(homeTeamRec?.['id'] ?? rawItem['homeTeamId']);
  const events = mapGoalApiEvents(rawItem['events'], homeTeamIdStr);

  const stats = mapGoalApiStats(rawItem['stats'] as GoalApiMatchItem['stats']);
  const lineups = mapGoalApiLineups(rawItem['lineups'] as GoalApiMatchItem['lineups']);

  const parsedMinute = parseOptionalInt(
    rawItem['minute'] ?? rawItem['matchElapsed'] ?? rawItem['matchMinute'],
  );
  const match: RawMatchData = {
    providerId: toIdString(rawItem['id']),
    providerName,
    status: mapGoalApiStatus(resolveGoalApiRawStatus(rawItem)),
    minute: parsedMinute !== undefined ? Math.max(0, parsedMinute) : null,
    addedTime: Math.max(0, parseOptionalInt(rawItem['addedTime'] ?? rawItem['matchExtra']) ?? 0),
    homeTeamProvId: homeTeamIdStr,
    homeTeamName: toTrimmedString(homeTeamRec?.['name'] ?? rawItem['homeTeamName']) ?? 'Unknown',
    awayTeamProvId: toIdString(awayTeamRec?.['id'] ?? rawItem['awayTeamId']),
    awayTeamName: toTrimmedString(awayTeamRec?.['name'] ?? rawItem['awayTeamName']) ?? 'Unknown',
    competitionProvId: toIdString(compRec?.['id'] ?? rawItem['leagueId']),
    competitionName: toTrimmedString(compRec?.['name'] ?? rawItem['leagueName']) ?? 'Unknown',
    homeScore: Math.max(
      0,
      parseOptionalInt(scoreRec?.['home'] ?? rawItem['homeTeamScore']) ?? 0,
    ),
    awayScore: Math.max(
      0,
      parseOptionalInt(scoreRec?.['away'] ?? rawItem['awayTeamScore']) ?? 0,
    ),
    homeHtScore: (htRec ? parseOptionalInt(htRec['home']) : undefined) ?? null,
    awayHtScore: (htRec ? parseOptionalInt(htRec['away']) : undefined) ?? null,
    kickoffAt: toTrimmedString(rawItem['kickoffAt'] ?? rawItem['kickoffUtc'] ?? rawItem['date']) ?? '',
  };

  if (stats !== undefined) {
    match.stats = stats;
  }
  if (events.length > 0) {
    match.events = events;
  }
  if (lineups !== undefined) {
    match.lineups = lineups;
  }

  return match;
}

export function mapGoalApiMatchToRawFixture(item: GoalApiMatchItem): RawFixture {
  const rawItem: Record<string, unknown> = isRecord(item) ? item : {};
  const homeTeamRec = isRecord(rawItem['homeTeam']) ? rawItem['homeTeam'] : null;
  const awayTeamRec = isRecord(rawItem['awayTeam']) ? rawItem['awayTeam'] : null;
  const compRec = isRecord(rawItem['competition'])
    ? rawItem['competition']
    : isRecord(rawItem['league'])
      ? rawItem['league']
      : null;

  const roundName = toTrimmedString(rawItem['round'] ?? rawItem['roundName']);
  const rawVenue = rawItem['venue'];
  const venueName =
    typeof rawVenue === 'string'
      ? toTrimmedString(rawVenue)
      : isRecord(rawVenue)
        ? toTrimmedString(rawVenue['name'])
        : toTrimmedString(rawItem['venueName']);
  const scoreRec = isRecord(rawItem['score']) ? rawItem['score'] : null;
  const htRec = scoreRec && isRecord(scoreRec['halftime']) ? scoreRec['halftime'] : null;
  const parsedMinute = parseOptionalInt(
    rawItem['minute'] ?? rawItem['matchElapsed'] ?? rawItem['matchMinute'],
  );
  const rawStatus = resolveGoalApiRawStatus(rawItem);

  const fixture: RawFixture = {
    providerId: toIdString(rawItem['id']),
    homeTeamProvId: toIdString(homeTeamRec?.['id'] ?? rawItem['homeTeamId']),
    homeTeamName: toTrimmedString(homeTeamRec?.['name'] ?? rawItem['homeTeamName']) ?? 'Unknown',
    awayTeamProvId: toIdString(awayTeamRec?.['id'] ?? rawItem['awayTeamId']),
    awayTeamName: toTrimmedString(awayTeamRec?.['name'] ?? rawItem['awayTeamName']) ?? 'Unknown',
    competitionProvId: toIdString(compRec?.['id'] ?? rawItem['leagueId']),
    competitionName: toTrimmedString(compRec?.['name'] ?? rawItem['leagueName']) ?? 'Unknown',
    kickoffAt: toTrimmedString(rawItem['kickoffAt'] ?? rawItem['kickoffUtc'] ?? rawItem['date']) ?? '',
    matchday: parseGoalApiMatchday(
      parseOptionalInt(rawItem['matchday']) ?? null,
      roundName,
    ),
    roundName,
    venueName,
  };

  if (rawStatus !== undefined) {
    fixture.status = mapGoalApiStatus(rawStatus);
  }
  if (parsedMinute !== undefined) {
    fixture.minute = Math.max(0, parsedMinute);
  }
  const addedTime = parseOptionalInt(rawItem['addedTime'] ?? rawItem['matchExtra']);
  if (addedTime !== undefined) {
    fixture.addedTime = Math.max(0, addedTime);
  }
  const homeScore = parseOptionalInt(scoreRec?.['home'] ?? rawItem['homeTeamScore']);
  const awayScore = parseOptionalInt(scoreRec?.['away'] ?? rawItem['awayTeamScore']);
  if (homeScore !== undefined) {
    fixture.homeScore = Math.max(0, homeScore);
  }
  if (awayScore !== undefined) {
    fixture.awayScore = Math.max(0, awayScore);
  }
  if (htRec) {
    fixture.homeHtScore = parseOptionalInt(htRec['home']) ?? null;
    fixture.awayHtScore = parseOptionalInt(htRec['away']) ?? null;
  }

  return fixture;
}

function normalizeFormString(form: unknown): string | null {
  if (Array.isArray(form)) {
    const tokens = form
      .map((entry) => (typeof entry === 'string' ? entry.trim().toUpperCase() : ''))
      .filter((entry) => entry.length > 0);
    return tokens.length > 0 ? tokens.join('-') : null;
  }
  if (typeof form !== 'string') return null;
  const trimmed = form.trim().toUpperCase();
  if (!trimmed) return null;
  if (/[-,\s]+/.test(trimmed)) {
    const tokens = trimmed.split(/[-,\s]+/).filter((part) => part.length > 0);
    return tokens.length > 0 ? tokens.join('-') : null;
  }
  return trimmed.split('').join('-');
}

export function mapGoalApiStandings(items: GoalApiStandingItem[]): RawStandingRow[] {
  if (!Array.isArray(items)) return [];

  const rows: RawStandingRow[] = [];
  for (const entry of items) {
    if (!isRecord(entry)) continue;
    const teamRec = isRecord(entry['team']) ? entry['team'] : null;
    const teamProvId = teamRec ? toIdString(teamRec['id']) : '';
    if (!teamRec || !teamProvId) continue;

    rows.push({
      teamProvId,
      teamName: toTrimmedString(teamRec['name']) ?? 'Unknown',
      position: parseOptionalInt(entry['position']) ?? 0,
      played: parseOptionalInt(entry['played']) ?? 0,
      won: parseOptionalInt(entry['won']) ?? 0,
      drawn: parseOptionalInt(entry['drawn']) ?? 0,
      lost: parseOptionalInt(entry['lost']) ?? 0,
      goalsFor: parseOptionalInt(entry['goalsFor']) ?? 0,
      goalsAgainst: parseOptionalInt(entry['goalsAgainst']) ?? 0,
      points: parseOptionalInt(entry['points']) ?? 0,
      form: normalizeFormString(entry['form']),
    });
  }

  return rows.sort((a, b) => a.position - b.position);
}

// ─── Helper Errors & Utilities ───────────────────────────────

class NonRetryableProviderError extends Error {
  readonly statusCode?: number;

  constructor(message: string, statusCode?: number) {
    super(message);
    this.name = 'NonRetryableProviderError';
    this.statusCode = statusCode;
  }
}

function parseCompetitionIdsEnv(raw: string | undefined): string[] {
  if (!raw || !raw.trim()) {
    return [...DEFAULT_GOAL_API_COMPETITIONS];
  }
  const parsed = raw
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  return parsed.length > 0 ? parsed : [...DEFAULT_GOAL_API_COMPETITIONS];
}

function getDefaultFootballSeason(nowMs: number): number {
  const now = new Date(nowMs);
  return now.getUTCMonth() >= 6 ? now.getUTCFullYear() : now.getUTCFullYear() - 1;
}

function parsePositiveIntEnv(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function parseNonNegativeIntEnv(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === '') return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

function clampInt(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(value)));
}

function extractEnvelopeError(error: unknown): string | null {
  if (!error) return null;
  if (typeof error === 'string') {
    return error.trim() || null;
  }
  if (Array.isArray(error)) {
    if (error.length === 0) return null;
    const messages = error
      .map((entry) => extractEnvelopeError(entry))
      .filter((msg): msg is string => msg !== null);
    return messages.length > 0 ? messages.join('; ') : null;
  }
  if (!isRecord(error)) {
    return null;
  }
  const keys = Object.keys(error);
  if (keys.length === 0) {
    return null;
  }
  const code = toTrimmedString(error['code']);
  const message = toTrimmedString(error['message']);
  if (code || message) {
    return `${code ? `${code}: ` : ''}${message ?? 'Unknown Goal API error'}`;
  }
  const entries = keys
    .map((key) => {
      const val = error[key];
      if (typeof val === 'string' && val.trim().length > 0) {
        return `${key}: ${val.trim()}`;
      }
      return null;
    })
    .filter((msg): msg is string => msg !== null);
  return entries.length > 0 ? entries.join('; ') : 'Unknown Goal API error';
}

function formatErrorDetails(details: unknown): string | null {
  if (details === null || details === undefined) return null;
  if (typeof details === 'string') {
    const trimmed = details.trim();
    if (!trimmed) return null;
    return trimmed.length > 200 ? `${trimmed.slice(0, 197)}...` : trimmed;
  }
  if (Array.isArray(details) && details.length === 0) return null;
  if (isRecord(details) && Object.keys(details).length === 0) return null;
  try {
    const serialized = JSON.stringify(details);
    if (!serialized || serialized === '{}' || serialized === '[]') return null;
    return serialized.length > 200 ? `${serialized.slice(0, 197)}...` : serialized;
  } catch {
    return null;
  }
}

export function extractGoalApiEnvelopeError(
  payload: unknown,
  treatAsErrorPayload = false,
): string | null {
  if (!isRecord(payload)) return null;

  const legacyError = extractEnvelopeError(payload['error'] ?? payload['errors']);
  if (legacyError) return legacyError;

  const code = toIdString(payload['code']);
  const category = toTrimmedString(payload['category']);
  const message = toTrimmedString(payload['message']);
  const correlationId = toTrimmedString(payload['correlationId']);
  const detailsText = formatErrorDetails(payload['details']);

  const hasStructuredField = Boolean(code || category || message || correlationId || detailsText);
  const hasErrorShape =
    !('data' in payload) &&
    Boolean(code && message) &&
    ('category' in payload ||
      'correlationId' in payload ||
      'timestamp' in payload ||
      'details' in payload);

  const isErrorEnvelope =
    payload['success'] === false ||
    (treatAsErrorPayload && hasStructuredField) ||
    hasErrorShape;

  if (!isErrorEnvelope) return null;

  const prefixParts: string[] = [];
  if (code) prefixParts.push(code);
  if (category) prefixParts.push(`[${category}]`);
  const prefix = prefixParts.join(' ');

  const mainText = message ?? detailsText ?? 'Unknown Goal API error';
  const segments: string[] = [];
  segments.push(prefix ? `${prefix}: ${mainText}` : mainText);
  if (message && detailsText) {
    segments.push(`details=${detailsText}`);
  }
  if (correlationId) {
    segments.push(`(correlationId=${correlationId})`);
  }

  return segments.join(' ');
}

async function tryReadErrorEnvelope(response: Response): Promise<string | null> {
  try {
    const rawText = await response.text();
    const trimmed = rawText.trim();
    if (!trimmed) return null;
    const parsed: unknown = JSON.parse(trimmed);
    return extractGoalApiEnvelopeError(parsed, true);
  } catch {
    return null;
  }
}

function extractArrayPayload<T>(
  payload: unknown,
  nestedKeys: readonly string[],
): T[] {
  if (Array.isArray(payload)) {
    return payload as T[];
  }
  if (isRecord(payload)) {
    for (const key of nestedKeys) {
      const candidate = payload[key];
      if (Array.isArray(candidate)) {
        return candidate as T[];
      }
    }
  }
  return [];
}

function parseAuthScheme(raw: string | undefined): GoalApiAuthScheme {
  return (raw ?? '').trim().toLowerCase() === 'header' ? 'header' : DEFAULT_GOAL_API_AUTH_SCHEME;
}

// ─── Provider Implementation ─────────────────────────────────

export class GoalApiProvider implements DataProvider {
  readonly name = 'goal-api';
  readonly priority = 20;

  private readonly config: ResolvedGoalApiConfig;
  private readonly rateLimiter: SlidingWindowRateLimiter;
  private readonly memoryCache = new Map<string, { value: string; expiresAt: number }>();
  private leagueCatalogCache: { expiresAt: number; leagues: GoalApiCompetitionRef[] } | null =
    null;

  constructor(options: GoalApiConfig = {}) {
    const nowFn = options.nowFn ?? (() => Date.now());
    const envSeason = process.env['GOAL_API_SEASON'];
    const parsedEnvSeason = envSeason ? Number.parseInt(envSeason, 10) : Number.NaN;
    const season =
      options.season ??
      (Number.isInteger(parsedEnvSeason) && parsedEnvSeason > 1990
        ? parsedEnvSeason
        : getDefaultFootballSeason(nowFn()));

    this.config = {
      apiKey: (options.apiKey ?? process.env['GOAL_API_KEY'] ?? '').trim(),
      baseUrl: normalizeBaseUrl(options.baseUrl ?? process.env['GOAL_API_BASE_URL']),
      authHeader: normalizeAuthHeader(options.authHeader ?? process.env['GOAL_API_AUTH_HEADER']),
      authScheme: options.authScheme ?? parseAuthScheme(process.env['GOAL_API_AUTH_SCHEME']),
      competitionIds:
        options.competitionIds ?? parseCompetitionIdsEnv(process.env['GOAL_API_COMPETITION_IDS']),
      filterCompetitions:
        options.filterCompetitions ??
        (process.env['GOAL_API_FILTER_COMPETITIONS'] ?? 'false').trim().toLowerCase() === 'true',
      season,
      requestsPerMinute:
        options.requestsPerMinute ?? parsePositiveIntEnv(process.env['GOAL_API_RPM'], 30),
      dailyQuota:
        options.dailyQuota ?? parsePositiveIntEnv(process.env['GOAL_API_DAILY_LIMIT'], 100),
      requestTimeoutMs: clampInt(
        options.requestTimeoutMs ?? parsePositiveIntEnv(process.env['GOAL_API_TIMEOUT_MS'], 8_000),
        MIN_GOAL_API_TIMEOUT_MS,
        MAX_GOAL_API_TIMEOUT_MS,
        8_000,
      ),
      maxRetries: clampInt(
        options.maxRetries ?? parseNonNegativeIntEnv(process.env['GOAL_API_MAX_RETRIES'], 2),
        0,
        MAX_GOAL_API_RETRIES,
        2,
      ),
      retryBaseDelayMs: clampInt(
        options.retryBaseDelayMs ??
          parseNonNegativeIntEnv(process.env['GOAL_API_RETRY_BASE_DELAY_MS'], 250),
        0,
        MAX_GOAL_API_RETRY_BASE_DELAY_MS,
        250,
      ),
      cacheTtlSeconds: {
        live: options.cacheTtlSeconds?.live ?? 15,
        fixtures: options.cacheTtlSeconds?.fixtures ?? 300,
        standings: options.cacheTtlSeconds?.standings ?? 300,
        health: options.cacheTtlSeconds?.health ?? 60,
        staleFallback: options.cacheTtlSeconds?.staleFallback ?? 3600,
      },
      fetchFn: options.fetchFn ?? globalThis.fetch.bind(globalThis),
      redisClient: options.redisClient,
      nowFn,
      sleepFn: options.sleepFn ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms))),
    };

    this.rateLimiter = new SlidingWindowRateLimiter(
      this.config.requestsPerMinute,
      this.config.dailyQuota,
      this.config.nowFn,
    );
  }

  async fetchLiveMatches(): Promise<RawMatchData[]> {
    const payload = await this.requestWithCache<unknown>(
      GOAL_API_ROUTES.liveFixtures,
      'live:all',
      this.config.cacheTtlSeconds.live,
    );
    const items = extractArrayPayload<GoalApiMatchItem>(payload, [
      'fixtures',
      'matches',
      'items',
      'results',
    ]).filter((item): item is GoalApiMatchItem => isRecord(item) && toIdString(item['id']).length > 0);

    const allowed = new Set(this.config.competitionIds.map((c) => c.trim().toUpperCase()));
    const filtered =
      this.config.filterCompetitions && allowed.size > 0
        ? items.filter((item) => matchesConfiguredCompetition(item, allowed))
        : items;

    return filtered.map((item) => mapGoalApiMatchToRawMatch(item, this.name));
  }

  async fetchFixtures(from: string, to: string): Promise<RawFixture[]> {
    const dates = expandDateRange(from, to);
    if (dates.length === 0) {
      return [];
    }

    const allowed = new Set(this.config.competitionIds.map((c) => c.trim().toUpperCase()));
    const results: RawFixture[] = [];
    const seenIds = new Set<string>();
    let succeededCount = 0;
    let lastError: unknown = null;

    for (const date of dates) {
      const path = GOAL_API_ROUTES.fixturesByDate(date);
      const cacheKey = `fixtures:date:${date}`;

      try {
        const payload = await this.requestWithCache<unknown>(
          path,
          cacheKey,
          this.config.cacheTtlSeconds.fixtures,
        );
        const items = extractArrayPayload<GoalApiMatchItem>(payload, [
          'fixtures',
          'matches',
          'items',
          'results',
        ]);
        for (const item of items) {
          if (!isRecord(item)) continue;
          const id = toIdString(item['id']);
          if (!id || seenIds.has(id)) continue;
          if (
            this.config.filterCompetitions &&
            allowed.size > 0 &&
            !matchesConfiguredCompetition(item, allowed)
          ) {
            continue;
          }
          seenIds.add(id);
          results.push(mapGoalApiMatchToRawFixture(item));
        }
        succeededCount += 1;
      } catch (err) {
        lastError = err;
        console.warn(`[GoalApi] Failed to fetch fixtures for date ${date}:`, (err as Error).message);
      }
    }

    if (succeededCount === 0 && lastError !== null) {
      throw lastError;
    }

    return results;
  }

  async fetchFixtureEvents(fixtureId: string): Promise<RawMatchEvent[]> {
    const trimmed = fixtureId.trim();
    if (!trimmed) return [];
    const payload = await this.requestWithCache<unknown>(
      GOAL_API_ROUTES.fixtureEvents(trimmed),
      `fixture:events:${trimmed}`,
      this.config.cacheTtlSeconds.live,
    );
    const items = extractArrayPayload<GoalApiEventItem>(payload, ['events', 'items', 'results']);
    return mapGoalApiEvents(items);
  }

  async fetchFixtureLineups(fixtureId: string): Promise<RawLineupData | undefined> {
    const trimmed = fixtureId.trim();
    if (!trimmed) return undefined;
    const payload = await this.requestWithCache<unknown>(
      GOAL_API_ROUTES.fixtureLineups(trimmed),
      `fixture:lineups:${trimmed}`,
      this.config.cacheTtlSeconds.fixtures,
    );
    return mapGoalApiLineups(payload as GoalApiMatchItem['lineups']);
  }

  async fetchFixturePredictions(fixtureId: string): Promise<Record<string, unknown> | null> {
    const trimmed = fixtureId.trim();
    if (!trimmed) return null;
    const payload = await this.requestWithCache<unknown>(
      GOAL_API_ROUTES.fixturePredictions(trimmed),
      `fixture:predictions:${trimmed}`,
      this.config.cacheTtlSeconds.fixtures,
    );
    return isRecord(payload) ? payload : null;
  }

  async fetchLeagues(): Promise<GoalApiCompetitionRef[]> {
    const payload = await this.requestWithCache<unknown>(
      GOAL_API_ROUTES.leagues,
      'leagues:all',
      this.config.cacheTtlSeconds.standings,
    );
    return extractArrayPayload<GoalApiCompetitionRef>(payload, ['leagues', 'items', 'results']);
  }

  async fetchTeams(leagueId?: string): Promise<GoalApiTeamRef[]> {
    const trimmed = leagueId?.trim();
    const path = trimmed
      ? `${GOAL_API_ROUTES.teams}?leagueId=${encodeURIComponent(trimmed)}`
      : GOAL_API_ROUTES.teams;
    const cacheKey = trimmed ? `teams:league:${trimmed}` : 'teams:all';
    const payload = await this.requestWithCache<unknown>(
      path,
      cacheKey,
      this.config.cacheTtlSeconds.standings,
    );
    return extractArrayPayload<GoalApiTeamRef>(payload, ['teams', 'items', 'results']);
  }

  async fetchPlayers(teamId?: string): Promise<Record<string, unknown>[]> {
    const trimmed = teamId?.trim();
    const path = trimmed
      ? `${GOAL_API_ROUTES.players}?teamId=${encodeURIComponent(trimmed)}`
      : GOAL_API_ROUTES.players;
    const cacheKey = trimmed ? `players:team:${trimmed}` : 'players:all';
    const payload = await this.requestWithCache<unknown>(
      path,
      cacheKey,
      this.config.cacheTtlSeconds.standings,
    );
    return extractArrayPayload<Record<string, unknown>>(payload, ['players', 'items', 'results']);
  }

  async fetchNews(): Promise<Record<string, unknown>[]> {
    const payload = await this.requestWithCache<unknown>(
      GOAL_API_ROUTES.news,
      'news:all',
      this.config.cacheTtlSeconds.fixtures,
    );
    return extractArrayPayload<Record<string, unknown>>(payload, ['news', 'articles', 'items', 'results']);
  }

  private isHttp404Error(err: unknown): boolean {
    if (err && typeof err === 'object') {
      const rec = err as { statusCode?: unknown; status?: unknown };
      if (rec.statusCode === 404 || rec.status === 404) {
        return true;
      }
    }
    if (err instanceof Error && /\bHTTP 404\b/i.test(err.message)) {
      return true;
    }
    return false;
  }

  private async getLeagueCatalog(): Promise<GoalApiCompetitionRef[]> {
    const now = this.config.nowFn();
    if (this.leagueCatalogCache && now < this.leagueCatalogCache.expiresAt) {
      return this.leagueCatalogCache.leagues;
    }

    const payload = await this.requestWithCache<unknown>(
      GOAL_API_ROUTES.leagues,
      'leagues:catalog',
      Math.floor(GOAL_API_LEAGUE_CATALOG_TTL_MS / 1000),
    );
    const items = extractArrayPayload<GoalApiCompetitionRef>(payload, [
      'leagues',
      'items',
      'results',
    ]).filter((item): item is GoalApiCompetitionRef => isRecord(item));

    this.leagueCatalogCache = {
      expiresAt: now + GOAL_API_LEAGUE_CATALOG_TTL_MS,
      leagues: items,
    };
    return items;
  }

  async resolveLeagueId(
    competitionKey: string,
    competitionName?: string,
  ): Promise<string | null> {
    const trimmed = competitionKey.trim();
    if (!trimmed) return null;

    const upperKey = trimmed.toUpperCase();
    const alias = GOAL_API_LEAGUE_ALIASES[upperKey];
    const leagues = await this.getLeagueCatalog();

    if (leagues.length === 0) {
      return COMPETITION_CODE_TO_GOAL_API_ID[upperKey] ?? trimmed;
    }

    const extractId = (league: GoalApiCompetitionRef): string | null => {
      const primary = toIdString(league.id);
      if (primary) return primary;
      const alt = toIdString(league.apiId);
      return alt || null;
    };

    // 1. Direct match against GOAL API id or apiId
    const direct = leagues.find((league) => {
      const id = toIdString(league.id);
      const apiId = toIdString(league.apiId);
      return (id && id === trimmed) || (apiId && apiId === trimmed);
    });
    if (direct) return extractId(direct);

    // 2. Match against league code (including canonical equivalents)
    const candidateCodes = new Set<string>([upperKey, ...(alias?.codes ?? [])]);
    const codeMatches = leagues.filter((league) => {
      const code = toTrimmedString(league.code)?.toUpperCase();
      return Boolean(code && candidateCodes.has(code));
    });
    if (codeMatches.length > 0) {
      if (alias?.country) {
        const preferred = codeMatches.find(
          (league) => normalizeLeagueText(league.countryName) === alias.country,
        );
        if (preferred) return extractId(preferred);
      }
      return extractId(codeMatches[0]!);
    }

    // 3. Match against competitionName or known alias names (preferring country match)
    const candidateNames = new Set<string>();
    const normalizedInputName = normalizeLeagueText(competitionName);
    if (normalizedInputName) {
      candidateNames.add(normalizedInputName);
    }
    for (const aliasName of alias?.names ?? []) {
      const normalized = normalizeLeagueText(aliasName);
      if (normalized) candidateNames.add(normalized);
    }

    if (candidateNames.size > 0) {
      const nameMatches = leagues.filter((league) => {
        const normName = normalizeLeagueText(league.name);
        const normShort = normalizeLeagueText(league.shortName);
        return (
          (normName.length > 0 && candidateNames.has(normName)) ||
          (normShort.length > 0 && candidateNames.has(normShort))
        );
      });

      if (nameMatches.length > 0) {
        if (alias?.country) {
          const preferred = nameMatches.find(
            (league) => normalizeLeagueText(league.countryName) === alias.country,
          );
          if (preferred) return extractId(preferred);
        }
        return extractId(nameMatches[0]!);
      }
    }

    return null;
  }

  async fetchStandings(
    competitionProvId: string,
    competitionName?: string,
  ): Promise<RawStandingRow[]> {
    const trimmed = competitionProvId.trim();
    if (!trimmed) {
      return [];
    }

    const resolvedLeagueId = await this.resolveLeagueId(trimmed, competitionName);
    if (!resolvedLeagueId) {
      console.warn(
        `[GoalApi] Unmapped competition "${trimmed}" (name="${competitionName ?? ''}") — skipping standings without tripping circuit breaker`,
      );
      return [];
    }

    const path = `${GOAL_API_ROUTES.leagueStandings(resolvedLeagueId)}?season=${this.config.season}`;
    const cacheKey = `standings:${resolvedLeagueId}:${this.config.season}`;

    try {
      const payload = await this.requestWithCache<unknown>(
        path,
        cacheKey,
        this.config.cacheTtlSeconds.standings,
      );
      const items = extractArrayPayload<GoalApiStandingItem>(payload, [
        'standings',
        'table',
        'rows',
        'items',
        'results',
      ]);

      return mapGoalApiStandings(items);
    } catch (err) {
      if (this.isHttp404Error(err)) {
        console.warn(
          `[GoalApi] Standings returned HTTP 404 for "${trimmed}" (resolvedLeagueId="${resolvedLeagueId}") — returning [] without tripping circuit breaker`,
        );
        return [];
      }
      throw err;
    }
  }

  async healthCheck(): Promise<{ isHealthy: boolean; rateLimitRemaining: number | null }> {
    if (!this.config.apiKey) {
      return { isHealthy: false, rateLimitRemaining: 0 };
    }

    try {
      const rawHealth = await this.requestWithCache<unknown>(
        GOAL_API_ROUTES.leagues,
        'health:leagues',
        this.config.cacheTtlSeconds.health,
      );
      if (Array.isArray(rawHealth)) {
        return { isHealthy: true, rateLimitRemaining: this.rateLimiter.getRemaining() };
      }

      const health: Record<string, unknown> = isRecord(rawHealth) ? rawHealth : {};

      const statusText = toTrimmedString(health['status'])?.toLowerCase();
      const unhealthyStatuses = new Set(['error', 'unhealthy', 'down', 'fail', 'failed']);
      const isHealthy =
        typeof health['healthy'] === 'boolean'
          ? health['healthy']
          : statusText
            ? !unhealthyStatuses.has(statusText)
            : true;

      const remainingCandidate =
        parseNumericStat(health['rateLimitRemaining']) ?? parseNumericStat(health['remaining']);

      if (remainingCandidate !== undefined && Number.isFinite(remainingCandidate) && remainingCandidate >= 0) {
        const remaining = Math.floor(remainingCandidate);
        this.rateLimiter.recordUpstreamRemaining(remaining);
        return { isHealthy, rateLimitRemaining: remaining };
      }

      return { isHealthy, rateLimitRemaining: this.rateLimiter.getRemaining() };
    } catch {
      return { isHealthy: false, rateLimitRemaining: this.rateLimiter.getRemaining() };
    }
  }

  // ─── Caching & HTTP Pipeline ───────────────────────────────

  private resolveCacheStore(): CacheStore | null {
    if (this.config.redisClient === null) {
      return null;
    }
    if (this.config.redisClient !== undefined) {
      return this.config.redisClient;
    }
    try {
      return getRedis();
    } catch {
      return null;
    }
  }

  private async readCache<T>(fullKey: string): Promise<T | null> {
    const now = this.config.nowFn();
    const memEntry = this.memoryCache.get(fullKey);
    if (memEntry) {
      if (memEntry.expiresAt > now) {
        try {
          return JSON.parse(memEntry.value) as T;
        } catch {
          this.memoryCache.delete(fullKey);
        }
      } else {
        this.memoryCache.delete(fullKey);
      }
    }

    const redis = this.resolveCacheStore();
    if (!redis) return null;

    try {
      const raw = await redis.get(fullKey);
      if (!raw) return null;
      return JSON.parse(raw) as T;
    } catch {
      return null;
    }
  }

  private async writeCache(fullKey: string, payload: unknown, ttlSeconds: number): Promise<void> {
    if (ttlSeconds <= 0 || payload === undefined) return;
    const serialized = JSON.stringify(payload);
    const now = this.config.nowFn();
    this.memoryCache.set(fullKey, {
      value: serialized,
      expiresAt: now + ttlSeconds * 1000,
    });

    const redis = this.resolveCacheStore();
    if (!redis) return;

    try {
      await redis.set(fullKey, serialized, 'EX', ttlSeconds);
    } catch {
      // Redis cache write failure is non-critical — in-memory cache remains active
    }
  }

  private buildHeaders(): Record<string, string> {
    if (this.config.authScheme === 'bearer') {
      return {
        Authorization: `Bearer ${this.config.apiKey}`,
      };
    }
    return {
      [this.config.authHeader]: this.config.apiKey,
    };
  }

  private async requestWithCache<T>(
    path: string,
    cacheKey: string,
    freshTtlSeconds: number,
  ): Promise<T> {
    const freshKey = `provider:goal-api:fresh:${cacheKey}`;
    const staleKey = `provider:goal-api:stale:${cacheKey}`;

    const cachedFresh = await this.readCache<T>(freshKey);
    if (cachedFresh !== null) {
      return cachedFresh;
    }

    const lease = this.rateLimiter.tryAcquire();
    if (!lease.allowed) {
      const stale = await this.readCache<T>(staleKey);
      if (stale !== null) {
        console.warn(
          `[GoalApi] Rate limit reached (retryAfter=${lease.retryAfterMs}ms) — serving stale cache for ${cacheKey}`,
        );
        return stale;
      }
      throw new Error(
        `[GoalApi] Rate limit exceeded (remainingMinute=${lease.remainingMinute}, remainingDaily=${lease.remainingDaily})`,
      );
    }

    try {
      const data = await this.executeHttpWithRetries<T>(path);
      await this.writeCache(freshKey, data, freshTtlSeconds);
      await this.writeCache(staleKey, data, this.config.cacheTtlSeconds.staleFallback);
      return data;
    } catch (err) {
      const stale = await this.readCache<T>(staleKey);
      if (stale !== null) {
        console.warn(
          `[GoalApi] Upstream error for ${cacheKey} (${(err as Error).message}) — serving stale cache`,
        );
        return stale;
      }
      throw err;
    }
  }

  private async executeHttpWithRetries<T>(path: string): Promise<T> {
    if (!this.config.apiKey) {
      throw new NonRetryableProviderError('[GoalApi] GOAL_API_KEY is not configured');
    }

    const url = `${this.config.baseUrl}${path}`;
    let lastError: Error = new Error('[GoalApi] Unknown request error');

    for (let attempt = 0; attempt <= this.config.maxRetries; attempt++) {
      const controller = new AbortController();
      const timeoutHandle = setTimeout(() => controller.abort(), this.config.requestTimeoutMs);

      try {
        const response = await this.config.fetchFn(url, {
          method: 'GET',
          headers: this.buildHeaders(),
          signal: controller.signal,
        });

        const parsedRemaining = parseGoalApiRateLimitRemainingHeader(response.headers);
        if (parsedRemaining !== null) {
          this.rateLimiter.recordUpstreamRemaining(parsedRemaining);
        }

        if (response.status === 429) {
          this.rateLimiter.markExhausted();
          const detail = await tryReadErrorEnvelope(response);
          throw new NonRetryableProviderError(
            `[GoalApi] Upstream rate limit exceeded (HTTP 429)${detail ? `: ${detail}` : ''}`,
            429,
          );
        }

        if (response.status === 401 || response.status === 403) {
          const detail = await tryReadErrorEnvelope(response);
          throw new NonRetryableProviderError(
            `[GoalApi] Authentication failed (HTTP ${response.status})${detail ? `: ${detail}` : ''}`,
            response.status,
          );
        }

        if (!response.ok) {
          const detail = await tryReadErrorEnvelope(response);
          const err = new Error(
            `[GoalApi] HTTP ${response.status} from ${path}${detail ? `: ${detail}` : ''}`,
          );
          if (response.status >= 400 && response.status < 500) {
            throw new NonRetryableProviderError(err.message, response.status);
          }
          throw err;
        }

        const parsed: unknown = await response.json();
        if (parsed === null || typeof parsed !== 'object') {
          throw new Error(`[GoalApi] Invalid JSON payload from ${path}`);
        }

        if (Array.isArray(parsed)) {
          return parsed as T;
        }

        const envelope = parsed as Record<string, unknown>;
        if (isRecord(envelope['meta'])) {
          const metaRemaining = parseNumericStat(envelope['meta']['rateLimitRemaining']);
          if (metaRemaining !== undefined && Number.isFinite(metaRemaining) && metaRemaining >= 0) {
            this.rateLimiter.recordUpstreamRemaining(metaRemaining);
          }
        }

        const envelopeError = extractGoalApiEnvelopeError(envelope, false);
        if (envelopeError) {
          const lower = envelopeError.toLowerCase();
          if (lower.includes('limit') || lower.includes('quota') || lower.includes('rate')) {
            this.rateLimiter.markExhausted();
          }
          throw new NonRetryableProviderError(`[GoalApi] API error: ${envelopeError}`);
        }

        if ('data' in envelope) {
          return (envelope['data'] ?? null) as T;
        }

        return envelope as unknown as T;
      } catch (err) {
        if (controller.signal.aborted) {
          lastError = new Error(
            `[GoalApi] Request timed out after ${this.config.requestTimeoutMs}ms for ${path}`,
          );
        } else {
          lastError = err as Error;
        }

        if (err instanceof NonRetryableProviderError || attempt >= this.config.maxRetries) {
          throw lastError;
        }

        const delayMs = Math.min(
          MAX_GOAL_API_RETRY_DELAY_MS,
          this.config.retryBaseDelayMs * Math.pow(2, attempt),
        );
        await this.config.sleepFn(delayMs);
      } finally {
        clearTimeout(timeoutHandle);
      }
    }

    throw lastError;
  }
}
