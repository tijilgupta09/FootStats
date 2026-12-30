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

export function mapGoalApiStatus(status: string | null | undefined): MatchStatusType {
  const code = (status ?? '').trim().toUpperCase();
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
  const normalizedType = (type ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  const normalizedDetail = (detail ?? '').trim().toLowerCase();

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
  if (typeof matchday === 'number' && Number.isInteger(matchday) && matchday > 0) {
    return matchday;
  }
  if (!round) return null;
  const match = round.match(/(\d+)\s*$/) ?? round.match(/(\d+)/);
  if (!match || !match[1]) return null;
  const parsed = Number.parseInt(match[1], 10);
  return Number.isFinite(parsed) ? parsed : null;
}

function parseNumericStat(value: number | string | null | undefined): number | undefined {
  if (value === null || value === undefined) return undefined;
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : undefined;
  }
  const cleaned = value.replace('%', '').trim();
  if (!cleaned) return undefined;
  const parsed = Number.parseFloat(cleaned);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function mapSingleSideStats(
  values: GoalApiTeamStatValues | undefined,
): RawTeamStats['home'] {
  const out: RawTeamStats['home'] = {};
  if (!values) return out;

  const possession = parseNumericStat(values.possession);
  const xg = parseNumericStat(values.xg);
  const totalShots = parseNumericStat(values.totalShots);
  const shotsOnTarget = parseNumericStat(values.shotsOnTarget);
  const corners = parseNumericStat(values.corners);
  const fouls = parseNumericStat(values.fouls);
  const yellowCards = parseNumericStat(values.yellowCards);
  const redCards = parseNumericStat(values.redCards);
  const passes = parseNumericStat(values.passes);
  const passAccuracy = parseNumericStat(values.passAccuracy);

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
  if (!stats) return undefined;

  const home = mapSingleSideStats(stats.home);
  const away = mapSingleSideStats(stats.away);

  if (Object.keys(home).length === 0 && Object.keys(away).length === 0) {
    return undefined;
  }

  return { home, away };
}

function mapLineupSide(side: GoalApiLineupSide | undefined): RawLineupData['home'] {
  if (!side) {
    return { formation: '', players: [] };
  }

  const players: RawLineupData['home']['players'] = [];

  if (side.players && side.players.length > 0) {
    for (const p of side.players) {
      players.push({
        name: p.name ?? 'Unknown',
        number: p.number ?? 0,
        position: p.position ?? '',
        isStarter: p.isStarter ?? true,
      });
    }
  } else {
    for (const p of side.starters ?? []) {
      players.push({
        name: p.name ?? 'Unknown',
        number: p.number ?? 0,
        position: p.position ?? '',
        isStarter: true,
      });
    }
    for (const p of side.substitutes ?? []) {
      players.push({
        name: p.name ?? 'Unknown',
        number: p.number ?? 0,
        position: p.position ?? '',
        isStarter: false,
      });
    }
  }

  return {
    formation: side.formation ?? '',
    players,
  };
}

export function mapGoalApiLineups(
  lineups: GoalApiMatchItem['lineups'],
): RawLineupData | undefined {
  if (!lineups || (!lineups.home && !lineups.away)) return undefined;
  return {
    home: mapLineupSide(lineups.home),
    away: mapLineupSide(lineups.away),
  };
}

export function mapGoalApiMatchToRawMatch(
  item: GoalApiMatchItem,
  providerName = 'goal-api',
): RawMatchData {
  const homeTeamIdStr = String(item.homeTeam.id);

  const events: RawMatchEvent[] = [];
  for (const ev of item.events ?? []) {
    const mappedType = mapGoalApiEventType(ev.type, ev.detail);
    if (!mappedType) continue;

    let teamSide: 'home' | 'away';
    if (ev.teamSide === 'home' || ev.teamSide === 'away') {
      teamSide = ev.teamSide;
    } else {
      teamSide =
        ev.teamId !== null &&
        ev.teamId !== undefined &&
        String(ev.teamId) === homeTeamIdStr
          ? 'home'
          : 'away';
    }

    const rawEvent: RawMatchEvent = {
      eventType: mappedType,
      minute: ev.minute ?? 0,
      addedTime: ev.addedTime ?? 0,
      playerName: ev.playerName ?? null,
      relatedPlayerName: ev.relatedPlayerName ?? null,
      teamSide,
    };

    if (ev.detail || ev.comments) {
      rawEvent.detail = {
        ...(ev.detail ? { detail: ev.detail } : {}),
        ...(ev.comments ? { comments: ev.comments } : {}),
      };
    }

    events.push(rawEvent);
  }

  const stats = mapGoalApiStats(item.stats);
  const lineups = mapGoalApiLineups(item.lineups);

  const match: RawMatchData = {
    providerId: String(item.id),
    providerName,
    status: mapGoalApiStatus(item.status),
    minute: item.minute ?? null,
    addedTime: item.addedTime ?? 0,
    homeTeamProvId: homeTeamIdStr,
    homeTeamName: item.homeTeam.name,
    awayTeamProvId: String(item.awayTeam.id),
    awayTeamName: item.awayTeam.name,
    competitionProvId: String(item.competition.id),
    competitionName: item.competition.name,
    homeScore: item.score?.home ?? 0,
    awayScore: item.score?.away ?? 0,
    homeHtScore: item.score?.halftime?.home ?? null,
    awayHtScore: item.score?.halftime?.away ?? null,
    kickoffAt: item.kickoffAt,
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
  const roundName = item.round ?? null;
  const venueName =
    typeof item.venue === 'string'
      ? item.venue
      : (item.venue?.name ?? null);

  return {
    providerId: String(item.id),
    homeTeamProvId: String(item.homeTeam.id),
    homeTeamName: item.homeTeam.name,
    awayTeamProvId: String(item.awayTeam.id),
    awayTeamName: item.awayTeam.name,
    competitionProvId: String(item.competition.id),
    competitionName: item.competition.name,
    kickoffAt: item.kickoffAt,
    matchday: parseGoalApiMatchday(item.matchday, roundName),
    roundName,
    venueName,
  };
}

function normalizeFormString(form: string | null | undefined): string | null {
  if (!form) return null;
  const trimmed = form.trim().toUpperCase();
  if (!trimmed) return null;
  if (trimmed.includes('-')) return trimmed;
  return trimmed.split('').join('-');
}

export function mapGoalApiStandings(items: GoalApiStandingItem[]): RawStandingRow[] {
  return items
    .map((entry) => ({
      teamProvId: String(entry.team.id),
      teamName: entry.team.name,
      position: entry.position,
      played: entry.played,
      won: entry.won,
      drawn: entry.drawn,
      lost: entry.lost,
      goalsFor: entry.goalsFor,
      goalsAgainst: entry.goalsAgainst,
      points: entry.points,
      form: normalizeFormString(entry.form),
    }))
    .sort((a, b) => a.position - b.position);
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

function extractEnvelopeError(error: GoalApiEnvelope<unknown>['error']): string | null {
  if (!error) return null;
  if (typeof error === 'string') {
    return error.trim() || null;
  }
  const code = error.code ? `${error.code}: ` : '';
  const msg = error.message ?? 'Unknown Goal API error';
  return `${code}${msg}`;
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
      baseUrl: (
        options.baseUrl ??
        process.env['GOAL_API_BASE_URL'] ??
        'https://api.goalapi.com/v1'
      ).replace(/\/+$/, ''),
      authHeader: (options.authHeader ?? process.env['GOAL_API_AUTH_HEADER'] ?? 'x-api-key').trim(),
      authScheme: options.authScheme ?? parseAuthScheme(process.env['GOAL_API_AUTH_SCHEME']),
      competitionIds:
        options.competitionIds ?? parseCompetitionIdsEnv(process.env['GOAL_API_COMPETITION_IDS']),
      season,
      requestsPerMinute:
        options.requestsPerMinute ?? parsePositiveIntEnv(process.env['GOAL_API_RPM'], 30),
      dailyQuota:
        options.dailyQuota ?? parsePositiveIntEnv(process.env['GOAL_API_DAILY_LIMIT'], 100),
      requestTimeoutMs:
        options.requestTimeoutMs ?? parsePositiveIntEnv(process.env['GOAL_API_TIMEOUT_MS'], 8_000),
      maxRetries:
        options.maxRetries ?? parseNonNegativeIntEnv(process.env['GOAL_API_MAX_RETRIES'], 2),
      retryBaseDelayMs:
        options.retryBaseDelayMs ??
        parseNonNegativeIntEnv(process.env['GOAL_API_RETRY_BASE_DELAY_MS'], 250),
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
    const items = await this.requestWithCache<GoalApiMatchItem[]>(
      '/matches/live',
      'live:all',
      this.config.cacheTtlSeconds.live,
    );

    const allowed = new Set(this.config.competitionIds.map((c) => c.trim().toUpperCase()));
    const filtered =
      allowed.size > 0
        ? items.filter((item) => {
            const idMatch = allowed.has(String(item.competition.id).trim().toUpperCase());
            const codeMatch = item.competition.code
              ? allowed.has(item.competition.code.trim().toUpperCase())
              : false;
            return idMatch || codeMatch;
          })
        : items;

    return filtered.map((item) => mapGoalApiMatchToRawMatch(item, this.name));
  }

  async fetchFixtures(from: string, to: string): Promise<RawFixture[]> {
    const results: RawFixture[] = [];

    for (const competitionId of this.config.competitionIds) {
      const normalized = competitionId.trim().toUpperCase();
      const mappedId = COMPETITION_CODE_TO_GOAL_API_ID[normalized] ?? competitionId.trim();
      const path = `/matches?competition=${encodeURIComponent(mappedId)}&season=${this.config.season}&from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`;
      const cacheKey = `fixtures:${mappedId}:${this.config.season}:${from}:${to}`;

      try {
        const items = await this.requestWithCache<GoalApiMatchItem[]>(
          path,
          cacheKey,
          this.config.cacheTtlSeconds.fixtures,
        );
        for (const item of items) {
          results.push(mapGoalApiMatchToRawFixture(item));
        }
      } catch (err) {
        console.warn(
          `[GoalApi] Failed to fetch fixtures for competition ${mappedId}:`,
          (err as Error).message,
        );
      }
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
    const items = await this.requestWithCache<GoalApiStandingItem[]>(
      path,
      cacheKey,
      this.config.cacheTtlSeconds.standings,
    );

    return mapGoalApiStandings(items);
  }

  async healthCheck(): Promise<{ isHealthy: boolean; rateLimitRemaining: number | null }> {
    if (!this.config.apiKey) {
      return { isHealthy: false, rateLimitRemaining: 0 };
    }

    try {
      const health = await this.requestWithCache<GoalApiHealthResponse>(
        '/health',
        'health:status',
        this.config.cacheTtlSeconds.health,
      );

      const remainingCandidate =
        typeof health.rateLimitRemaining === 'number'
          ? health.rateLimitRemaining
          : typeof health.remaining === 'number'
            ? health.remaining
            : null;

      if (remainingCandidate !== null && Number.isFinite(remainingCandidate)) {
        const remaining = Math.max(0, Math.floor(remainingCandidate));
        this.rateLimiter.recordUpstreamRemaining(remaining);
        const isHealthy = health.healthy ?? (health.status ? health.status.toLowerCase() !== 'error' : true);
        return { isHealthy, rateLimitRemaining: remaining };
      }

      const isHealthy = health.healthy ?? (health.status ? health.status.toLowerCase() !== 'error' : true);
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
    if (ttlSeconds <= 0) return;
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

        const remainingHeader =
          response.headers.get('x-ratelimit-remaining') ??
          response.headers.get('x-ratelimit-requests-remaining');
        if (remainingHeader !== null) {
          const parsedRemaining = Number.parseInt(remainingHeader, 10);
          if (Number.isFinite(parsedRemaining)) {
            this.rateLimiter.recordUpstreamRemaining(parsedRemaining);
          }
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

        const json = (await response.json()) as GoalApiEnvelope<T>;
        if (typeof json.meta?.rateLimitRemaining === 'number') {
          this.rateLimiter.recordUpstreamRemaining(json.meta.rateLimitRemaining);
        }

        const envelopeError = extractEnvelopeError(json.error);
        if (envelopeError) {
          const lower = envelopeError.toLowerCase();
          if (lower.includes('limit') || lower.includes('quota') || lower.includes('rate')) {
            this.rateLimiter.markExhausted();
          }
          throw new NonRetryableProviderError(`[GoalApi] API error: ${envelopeError}`);
        }

        return json.data;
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

        const delayMs = this.config.retryBaseDelayMs * Math.pow(2, attempt);
        await this.config.sleepFn(delayMs);
      } finally {
        clearTimeout(timeoutHandle);
      }
    }

    throw lastError;
  }
}
