// ═══════════════════════════════════════════════════════════════
// FootStats — API-Football v3 Data Provider Adapter
// ═══════════════════════════════════════════════════════════════
//
// Production DataProvider implementation for API-Football v3
// (https://v3.football.api-sports.io or RapidAPI mirror) with:
//   - Sliding-window per-minute & daily quota rate limiting
//   - Bounded exponential-backoff retries for transient failures
//   - Two-tier (in-memory + Redis) fresh & stale fallback caching
//

import {
  MatchStatus,
  EventType,
  type MatchStatusType,
  type EventTypeValue,
} from '@footstats/shared-types';
import { getRedis } from '../infra/redis';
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

export const DEFAULT_API_FOOTBALL_LEAGUE_IDS: readonly number[] = [
  39,  // Premier League
  140, // La Liga
  135, // Serie A
  78,  // Bundesliga
  61,  // Ligue 1
  2,   // UEFA Champions League
];

export const COMPETITION_CODE_TO_API_FOOTBALL_ID: Record<string, string> = {
  PL: '39',
  LL: '140',
  SA: '135',
  BL: '78',
  L1: '61',
  UCL: '2',
};

// ─── Public Interfaces ───────────────────────────────────────

export interface CacheStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, mode: 'EX', ttlSeconds: number): Promise<unknown>;
}

export interface ApiFootballCacheTtls {
  live: number;
  fixtures: number;
  standings: number;
  health: number;
  staleFallback: number;
}

export interface ApiFootballConfig {
  apiKey?: string;
  baseUrl?: string;
  rapidApiHost?: string;
  leagueIds?: number[];
  season?: number;
  requestsPerMinute?: number;
  dailyQuota?: number;
  requestTimeoutMs?: number;
  maxRetries?: number;
  retryBaseDelayMs?: number;
  cacheTtlSeconds?: Partial<ApiFootballCacheTtls>;
  fetchFn?: typeof fetch;
  redisClient?: CacheStore | null;
  nowFn?: () => number;
}

interface ResolvedApiFootballConfig {
  apiKey: string;
  baseUrl: string;
  rapidApiHost: string;
  leagueIds: number[];
  season: number;
  requestsPerMinute: number;
  dailyQuota: number;
  requestTimeoutMs: number;
  maxRetries: number;
  retryBaseDelayMs: number;
  cacheTtlSeconds: ApiFootballCacheTtls;
  fetchFn: typeof fetch;
  redisClient: CacheStore | null | undefined;
  nowFn: () => number;
}

// ─── API-Football Response Shapes ────────────────────────────

interface ApiFootballEnvelope<T> {
  errors?: unknown;
  results?: number;
  response: T;
}

interface ApiFootballStatItem {
  type: string;
  value: number | string | null;
}

interface ApiFootballTeamStatsBlock {
  team: { id: number; name: string };
  statistics: ApiFootballStatItem[];
}

interface ApiFootballEventItem {
  time: { elapsed: number | null; extra: number | null };
  team: { id: number | null; name: string | null };
  player: { id: number | null; name: string | null };
  assist: { id: number | null; name: string | null };
  type: string | null;
  detail: string | null;
  comments?: string | null;
}

interface ApiFootballLineupPlayer {
  player: {
    id: number | null;
    name: string | null;
    number: number | null;
    pos: string | null;
  };
}

interface ApiFootballLineupBlock {
  team: { id: number; name: string };
  formation: string | null;
  startXI?: ApiFootballLineupPlayer[];
  substitutes?: ApiFootballLineupPlayer[];
}

export interface ApiFootballFixtureResponseItem {
  fixture: {
    id: number;
    date: string;
    venue?: { name: string | null } | null;
    status: {
      short: string | null;
      elapsed: number | null;
      extra?: number | null;
    };
  };
  league: {
    id: number;
    name: string;
    round?: string | null;
  };
  teams: {
    home: { id: number; name: string };
    away: { id: number; name: string };
  };
  goals: {
    home: number | null;
    away: number | null;
  };
  score?: {
    halftime?: { home: number | null; away: number | null };
  };
  events?: ApiFootballEventItem[];
  statistics?: ApiFootballTeamStatsBlock[];
  lineups?: ApiFootballLineupBlock[];
}

export interface ApiFootballStandingEntry {
  rank: number;
  team: { id: number; name: string };
  points: number;
  form?: string | null;
  all: {
    played: number;
    win: number;
    draw: number;
    lose: number;
    goals: {
      for: number;
      against: number;
    };
  };
}

export interface ApiFootballStandingsResponseItem {
  league: {
    id: number;
    name: string;
    standings?: ApiFootballStandingEntry[][];
  };
}

interface ApiFootballStatusResponse {
  requests?: {
    current?: number;
    limit_day?: number;
  };
}

// ─── Sliding Window + Daily Rate Limiter ─────────────────────

export interface RateLimitAcquireResult {
  allowed: boolean;
  retryAfterMs: number;
  remainingMinute: number;
  remainingDaily: number;
}

export class SlidingWindowRateLimiter {
  private readonly requestsPerMinute: number;
  private readonly dailyQuota: number;
  private readonly nowFn: () => number;

  private minuteTimestamps: number[] = [];
  private currentDayKey: string;
  private dailyUsed = 0;
  private upstreamRemaining: number | null = null;

  constructor(
    requestsPerMinute: number,
    dailyQuota: number,
    nowFn: () => number = () => Date.now(),
  ) {
    this.requestsPerMinute = Math.max(1, requestsPerMinute);
    this.dailyQuota = Math.max(1, dailyQuota);
    this.nowFn = nowFn;
    this.currentDayKey = this.formatUtcDay(this.nowFn());
  }

  private formatUtcDay(timestampMs: number): string {
    return new Date(timestampMs).toISOString().slice(0, 10);
  }

  private pruneAndRollDay(now: number): void {
    const dayKey = this.formatUtcDay(now);
    if (dayKey !== this.currentDayKey) {
      this.currentDayKey = dayKey;
      this.dailyUsed = 0;
      this.upstreamRemaining = null;
    }

    const cutoff = now - 60_000;
    while (this.minuteTimestamps.length > 0 && this.minuteTimestamps[0]! <= cutoff) {
      this.minuteTimestamps.shift();
    }
  }

  tryAcquire(): RateLimitAcquireResult {
    const now = this.nowFn();
    this.pruneAndRollDay(now);

    if (this.upstreamRemaining !== null && this.upstreamRemaining <= 0) {
      return {
        allowed: false,
        retryAfterMs: 60_000,
        remainingMinute: Math.max(0, this.requestsPerMinute - this.minuteTimestamps.length),
        remainingDaily: 0,
      };
    }

    if (this.dailyUsed >= this.dailyQuota) {
      return {
        allowed: false,
        retryAfterMs: 60_000,
        remainingMinute: Math.max(0, this.requestsPerMinute - this.minuteTimestamps.length),
        remainingDaily: 0,
      };
    }

    if (this.minuteTimestamps.length >= this.requestsPerMinute) {
      const oldest = this.minuteTimestamps[0] ?? now;
      const retryAfterMs = Math.max(1, oldest + 60_000 - now);
      return {
        allowed: false,
        retryAfterMs,
        remainingMinute: 0,
        remainingDaily: Math.max(0, this.dailyQuota - this.dailyUsed),
      };
    }

    this.minuteTimestamps.push(now);
    this.dailyUsed += 1;

    return {
      allowed: true,
      retryAfterMs: 0,
      remainingMinute: Math.max(0, this.requestsPerMinute - this.minuteTimestamps.length),
      remainingDaily: Math.max(0, this.dailyQuota - this.dailyUsed),
    };
  }

  recordUpstreamRemaining(
    remaining: number | null,
    options?: { allowIncrease?: boolean },
  ): void {
    if (remaining === null || !Number.isFinite(remaining)) {
      return;
    }
    this.pruneAndRollDay(this.nowFn());
    const normalized = Math.max(0, Math.floor(remaining));
    if (options?.allowIncrease === false && this.upstreamRemaining !== null) {
      this.upstreamRemaining = Math.min(this.upstreamRemaining, normalized);
      return;
    }
    this.upstreamRemaining = normalized;
  }

  markExhausted(): void {
    this.pruneAndRollDay(this.nowFn());
    this.upstreamRemaining = 0;
  }

  getUpstreamRemaining(): number | null {
    this.pruneAndRollDay(this.nowFn());
    return this.upstreamRemaining;
  }

  getRemaining(): number {
    this.pruneAndRollDay(this.nowFn());
    const localRemaining = Math.max(0, this.dailyQuota - this.dailyUsed);
    if (this.upstreamRemaining === null) {
      return localRemaining;
    }
    return Math.min(localRemaining, this.upstreamRemaining);
  }
}

// ─── Pure Mapping Helpers ────────────────────────────────────

export function mapApiFootballStatus(shortStatus: string | null | undefined): MatchStatusType {
  const code = (shortStatus ?? '').trim().toUpperCase();
  switch (code) {
    case 'TBD':
      return MatchStatus.TO_BE_DEFINED;
    case 'NS':
      return MatchStatus.SCHEDULED;
    case '1H':
      return MatchStatus.FIRST_HALF;
    case 'HT':
      return MatchStatus.HALFTIME;
    case '2H':
      return MatchStatus.SECOND_HALF;
    case 'ET':
      return MatchStatus.EXTRA_TIME_FIRST_HALF;
    case 'BT':
      return MatchStatus.BREAK_TIME;
    case 'P':
      return MatchStatus.PENALTY_SHOOTOUT;
    case 'FT':
      return MatchStatus.FULL_TIME;
    case 'AET':
      return MatchStatus.AFTER_EXTRA_TIME;
    case 'PEN':
      return MatchStatus.AFTER_PENALTIES;
    case 'SUSP':
    case 'INT':
      return MatchStatus.SUSPENDED;
    case 'PST':
      return MatchStatus.POSTPONED;
    case 'CANC':
      return MatchStatus.CANCELLED;
    case 'ABD':
      return MatchStatus.ABANDONED;
    case 'AWD':
      return MatchStatus.AWARDED;
    case 'WO':
      return MatchStatus.WALKOVER;
    default:
      return MatchStatus.SCHEDULED;
  }
}

export function mapApiFootballEventType(
  type: string | null | undefined,
  detail: string | null | undefined,
): EventTypeValue | null {
  const normalizedType = (type ?? '').trim().toLowerCase();
  const normalizedDetail = (detail ?? '').trim().toLowerCase();

  if (normalizedType === 'goal') {
    if (normalizedDetail.includes('own goal')) return EventType.OWN_GOAL;
    if (normalizedDetail.includes('missed penalty')) return EventType.PENALTY_MISS;
    if (normalizedDetail.includes('penalty')) return EventType.PENALTY_GOAL;
    return EventType.GOAL;
  }

  if (normalizedType === 'card') {
    if (normalizedDetail.includes('second yellow')) return EventType.SECOND_YELLOW;
    if (normalizedDetail.includes('red')) return EventType.RED_CARD;
    return EventType.YELLOW_CARD;
  }

  if (normalizedType === 'subst') {
    return EventType.SUBSTITUTION;
  }

  if (normalizedType === 'var') {
    const isCancel = normalizedDetail.includes('cancel') || normalizedDetail.includes('disallow');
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

  return null;
}

export function parseMatchdayFromRound(round: string | null | undefined): number | null {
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

function mapSingleTeamStats(
  items: ApiFootballStatItem[] | undefined,
): RawTeamStats['home'] {
  const out: RawTeamStats['home'] = {};
  if (!items) return out;

  for (const item of items) {
    const num = parseNumericStat(item.value);
    if (num === undefined) continue;

    switch (item.type.trim().toLowerCase()) {
      case 'ball possession':
        out.possession = num;
        break;
      case 'expected_goals':
      case 'expected goals':
        out.xg = num;
        break;
      case 'total shots':
        out.totalShots = num;
        break;
      case 'shots on goal':
        out.shotsOnTarget = num;
        break;
      case 'corner kicks':
        out.corners = num;
        break;
      case 'fouls':
        out.fouls = num;
        break;
      case 'yellow cards':
        out.yellowCards = num;
        break;
      case 'red cards':
        out.redCards = num;
        break;
      case 'total passes':
        out.passes = num;
        break;
      case 'passes %':
        out.passAccuracy = num;
        break;
      default:
        break;
    }
  }

  return out;
}

export function mapApiFootballStats(
  statistics: ApiFootballTeamStatsBlock[] | undefined,
  homeTeamId: number,
  awayTeamId: number,
): RawTeamStats | undefined {
  if (!statistics || statistics.length === 0) return undefined;

  const homeBlock = statistics.find((s) => s.team.id === homeTeamId) ?? statistics[0];
  const awayBlock = statistics.find((s) => s.team.id === awayTeamId) ?? statistics[1];

  const home = mapSingleTeamStats(homeBlock?.statistics);
  const away = mapSingleTeamStats(awayBlock?.statistics);

  if (Object.keys(home).length === 0 && Object.keys(away).length === 0) {
    return undefined;
  }

  return { home, away };
}

function mapLineupBlock(block: ApiFootballLineupBlock | undefined): RawLineupData['home'] {
  if (!block) {
    return { formation: '', players: [] };
  }

  const starters = (block.startXI ?? []).map((p) => ({
    name: p.player.name ?? 'Unknown',
    number: p.player.number ?? 0,
    position: p.player.pos ?? '',
    isStarter: true,
  }));

  const subs = (block.substitutes ?? []).map((p) => ({
    name: p.player.name ?? 'Unknown',
    number: p.player.number ?? 0,
    position: p.player.pos ?? '',
    isStarter: false,
  }));

  return {
    formation: block.formation ?? '',
    players: [...starters, ...subs],
  };
}

function mapApiFootballLineups(
  lineups: ApiFootballLineupBlock[] | undefined,
  homeTeamId: number,
  awayTeamId: number,
): RawLineupData | undefined {
  if (!lineups || lineups.length === 0) return undefined;
  const homeBlock = lineups.find((l) => l.team.id === homeTeamId) ?? lineups[0];
  const awayBlock = lineups.find((l) => l.team.id === awayTeamId) ?? lineups[1];
  return {
    home: mapLineupBlock(homeBlock),
    away: mapLineupBlock(awayBlock),
  };
}

export function mapApiFootballFixtureToRawMatch(
  item: ApiFootballFixtureResponseItem,
  providerName = 'api-football',
): RawMatchData {
  const homeTeamId = item.teams.home.id;
  const awayTeamId = item.teams.away.id;

  const events: RawMatchEvent[] = [];
  for (const ev of item.events ?? []) {
    const mappedType = mapApiFootballEventType(ev.type, ev.detail);
    if (!mappedType) continue;

    const teamSide: 'home' | 'away' = ev.team.id === homeTeamId ? 'home' : 'away';
    const rawEvent: RawMatchEvent = {
      eventType: mappedType,
      minute: ev.time.elapsed ?? 0,
      addedTime: ev.time.extra ?? 0,
      playerName: ev.player.name ?? null,
      relatedPlayerName: ev.assist.name ?? null,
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

  const stats = mapApiFootballStats(item.statistics, homeTeamId, awayTeamId);
  const lineups = mapApiFootballLineups(item.lineups, homeTeamId, awayTeamId);

  const match: RawMatchData = {
    providerId: String(item.fixture.id),
    providerName,
    status: mapApiFootballStatus(item.fixture.status.short),
    minute: item.fixture.status.elapsed ?? null,
    addedTime: item.fixture.status.extra ?? 0,
    homeTeamProvId: String(homeTeamId),
    homeTeamName: item.teams.home.name,
    awayTeamProvId: String(awayTeamId),
    awayTeamName: item.teams.away.name,
    competitionProvId: String(item.league.id),
    competitionName: item.league.name,
    homeScore: item.goals.home ?? 0,
    awayScore: item.goals.away ?? 0,
    homeHtScore: item.score?.halftime?.home ?? null,
    awayHtScore: item.score?.halftime?.away ?? null,
    kickoffAt: item.fixture.date,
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

export function mapApiFootballFixtureToRawFixture(
  item: ApiFootballFixtureResponseItem,
): RawFixture {
  const roundName = item.league.round ?? null;
  const fixture: RawFixture = {
    providerId: String(item.fixture.id),
    homeTeamProvId: String(item.teams.home.id),
    homeTeamName: item.teams.home.name,
    awayTeamProvId: String(item.teams.away.id),
    awayTeamName: item.teams.away.name,
    competitionProvId: String(item.league.id),
    competitionName: item.league.name,
    kickoffAt: item.fixture.date,
    matchday: parseMatchdayFromRound(roundName),
    roundName,
    venueName: item.fixture.venue?.name ?? null,
    status: mapApiFootballStatus(item.fixture.status.short),
    minute: item.fixture.status.elapsed ?? null,
    addedTime: item.fixture.status.extra ?? 0,
    homeScore: item.goals.home ?? 0,
    awayScore: item.goals.away ?? 0,
    homeHtScore: item.score?.halftime?.home ?? null,
    awayHtScore: item.score?.halftime?.away ?? null,
  };
  return fixture;
}

function normalizeFormString(form: string | null | undefined): string | null {
  if (!form) return null;
  const trimmed = form.trim().toUpperCase();
  if (!trimmed) return null;
  if (trimmed.includes('-')) return trimmed;
  return trimmed.split('').join('-');
}

export function mapApiFootballStandings(
  response: ApiFootballStandingsResponseItem[],
): RawStandingRow[] {
  const rows: RawStandingRow[] = [];

  for (const item of response) {
    const groups = item.league.standings ?? [];
    for (const group of groups) {
      for (const entry of group) {
        rows.push({
          teamProvId: String(entry.team.id),
          teamName: entry.team.name,
          position: entry.rank,
          played: entry.all.played,
          won: entry.all.win,
          drawn: entry.all.draw,
          lost: entry.all.lose,
          goalsFor: entry.all.goals.for,
          goalsAgainst: entry.all.goals.against,
          points: entry.points,
          form: normalizeFormString(entry.form),
        });
      }
    }
  }

  return rows.sort((a, b) => a.position - b.position);
}

// ─── Helper Errors & Utilities ───────────────────────────────

const DEFAULT_API_FOOTBALL_BASE_URL = 'https://v3.football.api-sports.io';
const MAX_API_FOOTBALL_RETRY_DELAY_MS = 15_000;

class NonRetryableProviderError extends Error {
  readonly statusCode?: number;

  constructor(message: string, statusCode?: number) {
    super(message);
    this.name = 'NonRetryableProviderError';
    this.statusCode = statusCode;
  }
}

function normalizeApiFootballBaseUrl(raw: string | undefined): string {
  const stripped = (raw ?? '').trim().replace(/\/+$/, '');
  return stripped.length > 0 ? stripped : DEFAULT_API_FOOTBALL_BASE_URL;
}

function parseRateLimitRemainingHeader(
  headers: Headers | undefined,
  options?: { dailyHeaderOnly?: boolean },
): number | null {
  if (!headers) return null;
  const headerNames = options?.dailyHeaderOnly
    ? ['x-ratelimit-requests-remaining']
    : ['x-ratelimit-requests-remaining', 'x-ratelimit-remaining'];
  for (const name of headerNames) {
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

function parseLeagueIdsEnv(raw: string | undefined): number[] {
  if (!raw || !raw.trim()) {
    return [...DEFAULT_API_FOOTBALL_LEAGUE_IDS];
  }
  const parsed = raw
    .split(',')
    .map((part) => Number.parseInt(part.trim(), 10))
    .filter((num) => Number.isInteger(num) && num > 0);
  return parsed.length > 0 ? parsed : [...DEFAULT_API_FOOTBALL_LEAGUE_IDS];
}

function getDefaultFootballSeason(nowMs: number): number {
  const now = new Date(nowMs);
  return now.getUTCMonth() >= 6 ? now.getUTCFullYear() : now.getUTCFullYear() - 1;
}

function hasApiErrors(errors: unknown): string | null {
  if (!errors) return null;
  if (Array.isArray(errors)) {
    if (errors.length === 0) return null;
    return errors.map((e) => String(e)).join('; ');
  }
  if (typeof errors === 'object') {
    const values = Object.entries(errors as Record<string, unknown>)
      .map(([k, v]) => `${k}: ${String(v)}`);
    return values.length > 0 ? values.join('; ') : null;
  }
  return String(errors);
}

// ─── Provider Implementation ─────────────────────────────────

export class ApiFootballProvider implements DataProvider {
  readonly name = 'api-football';
  readonly priority = 10;

  private readonly config: ResolvedApiFootballConfig;
  private readonly rateLimiter: SlidingWindowRateLimiter;
  private readonly memoryCache = new Map<string, { value: string; expiresAt: number }>();

  constructor(options: ApiFootballConfig = {}) {
    const nowFn = options.nowFn ?? (() => Date.now());
    const envSeason = process.env['API_FOOTBALL_SEASON'];
    const parsedEnvSeason = envSeason ? Number.parseInt(envSeason, 10) : Number.NaN;
    const season =
      options.season ??
      (Number.isInteger(parsedEnvSeason) && parsedEnvSeason > 1990
        ? parsedEnvSeason
        : getDefaultFootballSeason(nowFn()));

    const envRpm = Number.parseInt(process.env['API_FOOTBALL_RPM'] ?? '30', 10);
    const envDaily = Number.parseInt(process.env['API_FOOTBALL_DAILY_LIMIT'] ?? '100', 10);

    this.config = {
      apiKey: (options.apiKey ?? process.env['API_FOOTBALL_KEY'] ?? '').trim(),
      baseUrl: normalizeApiFootballBaseUrl(options.baseUrl ?? process.env['API_FOOTBALL_BASE_URL']),
      rapidApiHost: (options.rapidApiHost ?? process.env['API_FOOTBALL_RAPIDAPI_HOST'] ?? '').trim(),
      leagueIds: options.leagueIds ?? parseLeagueIdsEnv(process.env['API_FOOTBALL_LEAGUE_IDS']),
      season,
      requestsPerMinute: options.requestsPerMinute ?? (Number.isFinite(envRpm) ? envRpm : 30),
      dailyQuota: options.dailyQuota ?? (Number.isFinite(envDaily) ? envDaily : 100),
      requestTimeoutMs: options.requestTimeoutMs ?? 8_000,
      maxRetries: options.maxRetries ?? 2,
      retryBaseDelayMs: options.retryBaseDelayMs ?? 250,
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
    };

    this.rateLimiter = new SlidingWindowRateLimiter(
      this.config.requestsPerMinute,
      this.config.dailyQuota,
      this.config.nowFn,
    );
  }

  async fetchLiveMatches(): Promise<RawMatchData[]> {
    const items = await this.requestWithCache<ApiFootballFixtureResponseItem[]>(
      '/fixtures?live=all',
      'live:all',
      this.config.cacheTtlSeconds.live,
    );

    const safeItems = Array.isArray(items) ? items : [];
    const allowedLeagues = new Set(this.config.leagueIds);
    const filtered = allowedLeagues.size > 0
      ? safeItems.filter((item) => item?.league && allowedLeagues.has(item.league.id))
      : safeItems;

    return filtered.map((item) => mapApiFootballFixtureToRawMatch(item, this.name));
  }

  async fetchFixtures(from: string, to: string): Promise<RawFixture[]> {
    const results: RawFixture[] = [];
    let succeededCount = 0;
    let lastError: unknown = null;

    for (const leagueId of this.config.leagueIds) {
      const path = `/fixtures?league=${leagueId}&season=${this.config.season}&from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`;
      const cacheKey = `fixtures:${leagueId}:${this.config.season}:${from}:${to}`;

      try {
        const items = await this.requestWithCache<ApiFootballFixtureResponseItem[]>(
          path,
          cacheKey,
          this.config.cacheTtlSeconds.fixtures,
        );
        for (const item of Array.isArray(items) ? items : []) {
          results.push(mapApiFootballFixtureToRawFixture(item));
        }
        succeededCount += 1;
      } catch (err) {
        lastError = err;
        console.warn(
          `[ApiFootball] Failed to fetch fixtures for league ${leagueId}:`,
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
    const normalized = competitionProvId.trim().toUpperCase();
    const mappedId = COMPETITION_CODE_TO_API_FOOTBALL_ID[normalized] ?? competitionProvId.trim();
    if (!/^\d+$/.test(mappedId)) {
      return [];
    }

    const path = `/standings?league=${mappedId}&season=${this.config.season}`;
    const cacheKey = `standings:${mappedId}:${this.config.season}`;
    const items = await this.requestWithCache<ApiFootballStandingsResponseItem[]>(
      path,
      cacheKey,
      this.config.cacheTtlSeconds.standings,
    );

    return mapApiFootballStandings(Array.isArray(items) ? items : []);
  }

  async healthCheck(): Promise<{ isHealthy: boolean; rateLimitRemaining: number | null }> {
    if (!this.config.apiKey) {
      return { isHealthy: false, rateLimitRemaining: 0 };
    }

    try {
      const status = await this.requestWithCache<ApiFootballStatusResponse>(
        '/status',
        'health:status',
        this.config.cacheTtlSeconds.health,
        { allowUpstreamRemainingIncrease: false, dailyHeaderOnly: true },
      );

      const current = status.requests?.current;
      const limitDay = status.requests?.limit_day;
      if (typeof current === 'number' && typeof limitDay === 'number') {
        const reportedRemaining = Math.max(0, limitDay - current);
        this.rateLimiter.recordUpstreamRemaining(reportedRemaining, { allowIncrease: false });
        const effectiveRemaining = this.rateLimiter.getUpstreamRemaining() ?? reportedRemaining;
        return { isHealthy: true, rateLimitRemaining: effectiveRemaining };
      }

      return { isHealthy: true, rateLimitRemaining: this.rateLimiter.getRemaining() };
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
    if (this.config.rapidApiHost) {
      return {
        'x-rapidapi-key': this.config.apiKey,
        'x-rapidapi-host': this.config.rapidApiHost,
      };
    }
    return {
      'x-apisports-key': this.config.apiKey,
    };
  }

  private async requestWithCache<T>(
    path: string,
    cacheKey: string,
    freshTtlSeconds: number,
    options?: { allowUpstreamRemainingIncrease?: boolean; dailyHeaderOnly?: boolean },
  ): Promise<T> {
    const freshKey = `provider:api-football:fresh:${cacheKey}`;
    const staleKey = `provider:api-football:stale:${cacheKey}`;

    const cachedFresh = await this.readCache<T>(freshKey);
    if (cachedFresh !== null) {
      return cachedFresh;
    }

    const lease = this.rateLimiter.tryAcquire();
    if (!lease.allowed) {
      const stale = await this.readCache<T>(staleKey);
      if (stale !== null) {
        console.warn(
          `[ApiFootball] Rate limit reached (retryAfter=${lease.retryAfterMs}ms) — serving stale cache for ${cacheKey}`,
        );
        return stale;
      }
      throw new Error(
        `[ApiFootball] Rate limit exceeded (remainingMinute=${lease.remainingMinute}, remainingDaily=${lease.remainingDaily})`,
      );
    }

    try {
      const data = await this.executeHttpWithRetries<T>(path, options);
      await this.writeCache(freshKey, data, freshTtlSeconds);
      await this.writeCache(staleKey, data, this.config.cacheTtlSeconds.staleFallback);
      return data;
    } catch (err) {
      const stale = await this.readCache<T>(staleKey);
      if (stale !== null) {
        console.warn(
          `[ApiFootball] Upstream error for ${cacheKey} (${(err as Error).message}) — serving stale cache`,
        );
        return stale;
      }
      throw err;
    }
  }

  private async executeHttpWithRetries<T>(
    path: string,
    options?: { allowUpstreamRemainingIncrease?: boolean; dailyHeaderOnly?: boolean },
  ): Promise<T> {
    if (!this.config.apiKey) {
      throw new NonRetryableProviderError('[ApiFootball] API_FOOTBALL_KEY is not configured');
    }

    const url = `${this.config.baseUrl}${path}`;
    let lastError: Error = new Error('[ApiFootball] Unknown request error');

    for (let attempt = 0; attempt <= this.config.maxRetries; attempt++) {
      const controller = new AbortController();
      const timeoutHandle = setTimeout(() => controller.abort(), this.config.requestTimeoutMs);

      try {
        const response = await this.config.fetchFn(url, {
          method: 'GET',
          headers: this.buildHeaders(),
          signal: controller.signal,
        });

        const parsedRemaining = parseRateLimitRemainingHeader(response.headers, {
          dailyHeaderOnly: options?.dailyHeaderOnly,
        });
        if (parsedRemaining !== null) {
          this.rateLimiter.recordUpstreamRemaining(parsedRemaining, {
            allowIncrease: options?.allowUpstreamRemainingIncrease ?? true,
          });
        }

        if (response.status === 429) {
          this.rateLimiter.markExhausted();
          throw new NonRetryableProviderError(
            '[ApiFootball] Upstream rate limit exceeded (HTTP 429)',
            429,
          );
        }

        if (response.status === 401 || response.status === 403) {
          throw new NonRetryableProviderError(
            `[ApiFootball] Authentication failed (HTTP ${response.status})`,
            response.status,
          );
        }

        if (!response.ok) {
          const err = new Error(`[ApiFootball] HTTP ${response.status} from ${path}`);
          if (response.status >= 400 && response.status < 500) {
            throw new NonRetryableProviderError(err.message, response.status);
          }
          throw err;
        }

        const parsed: unknown = await response.json();
        if (!parsed || typeof parsed !== 'object') {
          throw new Error(`[ApiFootball] Invalid JSON payload from ${path}`);
        }
        const json = parsed as ApiFootballEnvelope<T>;
        const apiError = hasApiErrors(json.errors);
        if (apiError) {
          const lower = apiError.toLowerCase();
          if (lower.includes('limit') || lower.includes('quota') || lower.includes('requests')) {
            this.rateLimiter.markExhausted();
          }
          throw new NonRetryableProviderError(`[ApiFootball] API error: ${apiError}`);
        }

        return json.response;
      } catch (err) {
        lastError = err as Error;
        if (err instanceof NonRetryableProviderError || attempt >= this.config.maxRetries) {
          throw lastError;
        }
        const delayMs = Math.min(
          MAX_API_FOOTBALL_RETRY_DELAY_MS,
          this.config.retryBaseDelayMs * Math.pow(2, attempt),
        );
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      } finally {
        clearTimeout(timeoutHandle);
      }
    }

    throw lastError;
  }
}
