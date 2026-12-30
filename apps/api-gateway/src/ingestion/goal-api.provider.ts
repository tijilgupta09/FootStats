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

export const DEFAULT_GOAL_API_BASE_URL = 'https://api.goalapi.com/v1';
export const DEFAULT_GOAL_API_AUTH_HEADER = 'x-api-key';
export const MIN_GOAL_API_TIMEOUT_MS = 1;
export const MAX_GOAL_API_TIMEOUT_MS = 30_000;
export const MAX_GOAL_API_RETRIES = 5;
export const MAX_GOAL_API_RETRY_BASE_DELAY_MS = 5_000;
export const MAX_GOAL_API_RETRY_DELAY_MS = 15_000;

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
  L1: 'L1',
  UCL: 'UCL',
  WC: 'WC',
  UNL: 'UNL',
  INT: 'INT',
};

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
  data: T;
  error?: string | { code?: string; message?: string } | null;
  meta?: {
    rateLimitRemaining?: number;
  };
}

export interface GoalApiTeamRef {
  id: string | number;
  name: string;
}

export interface GoalApiCompetitionRef {
  id: string | number;
  code?: string | null;
  name: string;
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
  minute?: number | null;
  addedTime?: number | null;
  kickoffAt: string;
  competition: GoalApiCompetitionRef;
  homeTeam: GoalApiTeamRef;
  awayTeam: GoalApiTeamRef;
  score?: {
    home?: number | null;
    away?: number | null;
    halftime?: {
      home?: number | null;
      away?: number | null;
    } | null;
  } | null;
  matchday?: number | null;
  round?: string | null;
  venue?: string | { name?: string | null } | null;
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
  for (const name of ['x-ratelimit-remaining', 'x-ratelimit-requests-remaining']) {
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
      return MatchStatus.SCHEDULED;
    case '1H':
    case 'FIRST_HALF':
    case 'LIVE':
      return MatchStatus.FIRST_HALF;
    case 'HT':
    case 'HALFTIME':
      return MatchStatus.HALFTIME;
    case '2H':
    case 'SECOND_HALF':
      return MatchStatus.SECOND_HALF;
    case 'ET':
      return MatchStatus.EXTRA_TIME_FIRST_HALF;
    case 'BT':
      return MatchStatus.BREAK_TIME;
    case 'P':
    case 'PENALTIES':
      return MatchStatus.PENALTY_SHOOTOUT;
    case 'FT':
    case 'FINISHED':
      return MatchStatus.FULL_TIME;
    case 'AET':
      return MatchStatus.AFTER_EXTRA_TIME;
    case 'AP':
    case 'PEN':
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
      return MatchStatus.AWARDED;
    case 'WO':
      return MatchStatus.WALKOVER;
    default:
      return MatchStatus.SCHEDULED;
  }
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

export function mapGoalApiMatchToRawMatch(
  item: GoalApiMatchItem,
  providerName = 'goal-api',
): RawMatchData {
  const rawItem: Record<string, unknown> = isRecord(item) ? item : {};
  const homeTeamRec = isRecord(rawItem['homeTeam']) ? rawItem['homeTeam'] : null;
  const awayTeamRec = isRecord(rawItem['awayTeam']) ? rawItem['awayTeam'] : null;
  const compRec = isRecord(rawItem['competition']) ? rawItem['competition'] : null;
  const scoreRec = isRecord(rawItem['score']) ? rawItem['score'] : null;
  const htRec = scoreRec && isRecord(scoreRec['halftime']) ? scoreRec['halftime'] : null;

  const homeTeamIdStr = homeTeamRec ? toIdString(homeTeamRec['id']) : '';

  const events: RawMatchEvent[] = [];
  const rawEvents = rawItem['events'];
  if (Array.isArray(rawEvents)) {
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
        minute: Math.max(0, parseOptionalInt(ev['minute']) ?? 0),
        addedTime: Math.max(0, parseOptionalInt(ev['addedTime']) ?? 0),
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
  }

  const stats = mapGoalApiStats(rawItem['stats'] as GoalApiMatchItem['stats']);
  const lineups = mapGoalApiLineups(rawItem['lineups'] as GoalApiMatchItem['lineups']);

  const parsedMinute = parseOptionalInt(rawItem['minute']);
  const match: RawMatchData = {
    providerId: toIdString(rawItem['id']),
    providerName,
    status: mapGoalApiStatus(
      typeof rawItem['status'] === 'string' ? rawItem['status'] : undefined,
    ),
    minute: parsedMinute !== undefined ? Math.max(0, parsedMinute) : null,
    addedTime: Math.max(0, parseOptionalInt(rawItem['addedTime']) ?? 0),
    homeTeamProvId: homeTeamIdStr,
    homeTeamName: (homeTeamRec ? toTrimmedString(homeTeamRec['name']) : null) ?? 'Unknown',
    awayTeamProvId: awayTeamRec ? toIdString(awayTeamRec['id']) : '',
    awayTeamName: (awayTeamRec ? toTrimmedString(awayTeamRec['name']) : null) ?? 'Unknown',
    competitionProvId: compRec ? toIdString(compRec['id']) : '',
    competitionName: (compRec ? toTrimmedString(compRec['name']) : null) ?? 'Unknown',
    homeScore: Math.max(0, (scoreRec ? parseOptionalInt(scoreRec['home']) : undefined) ?? 0),
    awayScore: Math.max(0, (scoreRec ? parseOptionalInt(scoreRec['away']) : undefined) ?? 0),
    homeHtScore: (htRec ? parseOptionalInt(htRec['home']) : undefined) ?? null,
    awayHtScore: (htRec ? parseOptionalInt(htRec['away']) : undefined) ?? null,
    kickoffAt: toTrimmedString(rawItem['kickoffAt']) ?? '',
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
  const compRec = isRecord(rawItem['competition']) ? rawItem['competition'] : null;

  const roundName = toTrimmedString(rawItem['round']);
  const rawVenue = rawItem['venue'];
  const venueName =
    typeof rawVenue === 'string'
      ? toTrimmedString(rawVenue)
      : isRecord(rawVenue)
        ? toTrimmedString(rawVenue['name'])
        : null;

  return {
    providerId: toIdString(rawItem['id']),
    homeTeamProvId: homeTeamRec ? toIdString(homeTeamRec['id']) : '',
    homeTeamName: (homeTeamRec ? toTrimmedString(homeTeamRec['name']) : null) ?? 'Unknown',
    awayTeamProvId: awayTeamRec ? toIdString(awayTeamRec['id']) : '',
    awayTeamName: (awayTeamRec ? toTrimmedString(awayTeamRec['name']) : null) ?? 'Unknown',
    competitionProvId: compRec ? toIdString(compRec['id']) : '',
    competitionName: (compRec ? toTrimmedString(compRec['name']) : null) ?? 'Unknown',
    kickoffAt: toTrimmedString(rawItem['kickoffAt']) ?? '',
    matchday: parseGoalApiMatchday(
      parseOptionalInt(rawItem['matchday']) ?? null,
      roundName,
    ),
    roundName,
    venueName,
  };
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
  constructor(message: string) {
    super(message);
    this.name = 'NonRetryableProviderError';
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
  return (raw ?? '').trim().toLowerCase() === 'bearer' ? 'bearer' : 'header';
}

// ─── Provider Implementation ─────────────────────────────────

export class GoalApiProvider implements DataProvider {
  readonly name = 'goal-api';
  readonly priority = 20;

  private readonly config: ResolvedGoalApiConfig;
  private readonly rateLimiter: SlidingWindowRateLimiter;
  private readonly memoryCache = new Map<string, { value: string; expiresAt: number }>();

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
      '/matches/live',
      'live:all',
      this.config.cacheTtlSeconds.live,
    );
    const items = extractArrayPayload<GoalApiMatchItem>(payload, [
      'matches',
      'fixtures',
      'items',
      'results',
    ]).filter((item): item is GoalApiMatchItem => isRecord(item) && toIdString(item['id']).length > 0);

    const allowed = new Set(this.config.competitionIds.map((c) => c.trim().toUpperCase()));
    const filtered =
      allowed.size > 0
        ? items.filter((item) => {
            const rawItem: unknown = item;
            if (!isRecord(rawItem)) return false;
            const compRec = isRecord(rawItem['competition']) ? rawItem['competition'] : null;
            if (!compRec) return false;
            const idStr = toIdString(compRec['id']).toUpperCase();
            const codeStr = toTrimmedString(compRec['code'])?.toUpperCase() ?? '';
            const idMatch = idStr.length > 0 && allowed.has(idStr);
            const codeMatch = codeStr.length > 0 && allowed.has(codeStr);
            return idMatch || codeMatch;
          })
        : items;

    return filtered.map((item) => mapGoalApiMatchToRawMatch(item, this.name));
  }

  async fetchFixtures(from: string, to: string): Promise<RawFixture[]> {
    const results: RawFixture[] = [];
    let succeededCount = 0;
    let lastError: unknown = null;

    for (const competitionId of this.config.competitionIds) {
      const normalized = competitionId.trim().toUpperCase();
      const mappedId = COMPETITION_CODE_TO_GOAL_API_ID[normalized] ?? competitionId.trim();
      const path = `/matches?competition=${encodeURIComponent(mappedId)}&season=${this.config.season}&from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`;
      const cacheKey = `fixtures:${mappedId}:${this.config.season}:${from}:${to}`;

      try {
        const payload = await this.requestWithCache<unknown>(
          path,
          cacheKey,
          this.config.cacheTtlSeconds.fixtures,
        );
        const items = extractArrayPayload<GoalApiMatchItem>(payload, [
          'matches',
          'fixtures',
          'items',
          'results',
        ]);
        for (const item of items) {
          if (!isRecord(item) || toIdString(item['id']).length === 0) continue;
          results.push(mapGoalApiMatchToRawFixture(item));
        }
        succeededCount += 1;
      } catch (err) {
        lastError = err;
        console.warn(
          `[GoalApi] Failed to fetch fixtures for competition ${mappedId}:`,
          (err as Error).message,
        );
      }
    }

    if (succeededCount === 0 && lastError !== null) {
      throw lastError;
    }

    return results;
  }

  async fetchStandings(competitionProvId: string): Promise<RawStandingRow[]> {
    const trimmed = competitionProvId.trim();
    if (!trimmed) {
      return [];
    }
    const normalized = trimmed.toUpperCase();
    const mappedId = COMPETITION_CODE_TO_GOAL_API_ID[normalized] ?? trimmed;

    const path = `/competitions/${encodeURIComponent(mappedId)}/standings?season=${this.config.season}`;
    const cacheKey = `standings:${mappedId}:${this.config.season}`;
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
  }

  async healthCheck(): Promise<{ isHealthy: boolean; rateLimitRemaining: number | null }> {
    if (!this.config.apiKey) {
      return { isHealthy: false, rateLimitRemaining: 0 };
    }

    try {
      const rawHealth = await this.requestWithCache<unknown>(
        '/health',
        'health:status',
        this.config.cacheTtlSeconds.health,
      );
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
          throw new NonRetryableProviderError('[GoalApi] Upstream rate limit exceeded (HTTP 429)');
        }

        if (response.status === 401 || response.status === 403) {
          throw new NonRetryableProviderError(
            `[GoalApi] Authentication failed (HTTP ${response.status})`,
          );
        }

        if (!response.ok) {
          const err = new Error(`[GoalApi] HTTP ${response.status} from ${path}`);
          if (response.status >= 400 && response.status < 500) {
            throw new NonRetryableProviderError(err.message);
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

        const envelopeError = extractEnvelopeError(envelope['error'] ?? envelope['errors']);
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
