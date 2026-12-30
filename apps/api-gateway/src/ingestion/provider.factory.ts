// ═══════════════════════════════════════════════════════════════
// FootStats — Data Provider Factory & Circuit-Breaker Fallback
// ═══════════════════════════════════════════════════════════════
//
// Selects the active DataProvider from environment configuration
// and wraps external providers with automatic circuit-breaking
// fallback to MockDataProvider when configured.
//

import type {
  DataProvider,
  RawFixture,
  RawMatchData,
  RawStandingRow,
} from './provider.interface';
import { ApiFootballProvider, type ApiFootballConfig } from './api-football.provider';
import {
  GoalApiProvider,
  isGoalApiEnabled,
  type GoalApiAuthScheme,
  type GoalApiConfig,
} from './goal-api.provider';
import { MockDataProvider } from './mock.provider';

export type FallbackOperationKey = 'live' | 'fixtures' | 'standings' | 'news' | 'events';

const ALL_FALLBACK_OPERATION_KEYS: readonly FallbackOperationKey[] = [
  'live',
  'fixtures',
  'standings',
  'news',
  'events',
];

export interface FallbackProviderOptions {
  circuitFailureThreshold?: number;
  circuitResetMs?: number;
  nowFn?: () => number;
}

export interface ProviderSelectionSummary {
  activeProvider: string;
  configuredMode: string;
  fallbackMock: boolean;
  mockEligible: boolean;
  providerChain: string[];
}

interface ProviderCircuitState {
  failures: number;
  openUntil: number;
}

/**
 * Determine whether an error should trip the circuit breaker.
 * HTTP 4xx client errors (except 429 Too Many Requests) MUST NOT trip the breaker.
 * 5xx, 429, network errors, timeouts, and unknown errors DO count as failures.
 */
export function isCircuitBreakerFailure(err: unknown): boolean {
  let status: number | undefined;
  if (err && typeof err === 'object') {
    const rec = err as { statusCode?: unknown; status?: unknown };
    if (typeof rec.statusCode === 'number' && Number.isFinite(rec.statusCode)) {
      status = rec.statusCode;
    } else if (typeof rec.status === 'number' && Number.isFinite(rec.status)) {
      status = rec.status;
    }
  }

  if (status === undefined && err instanceof Error) {
    const match = /\bHTTP\s+(\d{3})\b/i.exec(err.message);
    if (match && match[1]) {
      const parsed = Number.parseInt(match[1], 10);
      if (Number.isFinite(parsed)) {
        status = parsed;
      }
    }
  }

  if (status === 429) return true;
  if (status !== undefined && status >= 400 && status < 500) return false;
  return true;
}

/**
 * Composite DataProvider that tries providers in priority order
 * (lowest priority number first) with isolated per-operation,
 * per-provider circuit breakers.
 */
export class FallbackDataProvider implements DataProvider {
  private readonly providers: DataProvider[];
  private readonly circuits = new Map<
    FallbackOperationKey,
    Map<DataProvider, ProviderCircuitState>
  >();
  private readonly failureThreshold: number;
  private readonly resetMs: number;
  private readonly nowFn: () => number;
  private activeProvider: DataProvider;

  constructor(providers: DataProvider[], options: FallbackProviderOptions = {}) {
    if (providers.length === 0) {
      throw new Error('[FallbackDataProvider] At least one DataProvider is required');
    }

    this.providers = [...providers].sort((a, b) => a.priority - b.priority);
    this.activeProvider = this.providers[0]!;
    this.failureThreshold = Math.max(1, options.circuitFailureThreshold ?? 3);
    this.resetMs = Math.max(1_000, options.circuitResetMs ?? 60_000);
    this.nowFn = options.nowFn ?? (() => Date.now());

    for (const opKey of ALL_FALLBACK_OPERATION_KEYS) {
      const opMap = new Map<DataProvider, ProviderCircuitState>();
      for (const provider of this.providers) {
        opMap.set(provider, { failures: 0, openUntil: 0 });
      }
      this.circuits.set(opKey, opMap);
    }
  }

  get name(): string {
    return this.activeProvider.name;
  }

  get priority(): number {
    return this.providers[0]!.priority;
  }

  getProviderNames(): string[] {
    return this.providers.map((p) => p.name);
  }

  private getOpMap(opKey: FallbackOperationKey): Map<DataProvider, ProviderCircuitState> {
    let opMap = this.circuits.get(opKey);
    if (!opMap) {
      opMap = new Map<DataProvider, ProviderCircuitState>();
      this.circuits.set(opKey, opMap);
    }
    return opMap;
  }

  private isCircuitOpen(provider: DataProvider, opKey: FallbackOperationKey): boolean {
    const state = this.getOpMap(opKey).get(provider);
    if (!state) return false;
    if (state.openUntil === 0) return false;
    return this.nowFn() < state.openUntil;
  }

  private recordSuccess(provider: DataProvider, opKey: FallbackOperationKey): void {
    this.getOpMap(opKey).set(provider, { failures: 0, openUntil: 0 });
    if (opKey === 'live' || provider === this.providers[0]) {
      this.activeProvider = provider;
    }
  }

  private recordFailure(
    provider: DataProvider,
    opKey: FallbackOperationKey,
    err: unknown,
  ): void {
    const opMap = this.getOpMap(opKey);
    const state = opMap.get(provider) ?? { failures: 0, openUntil: 0 };
    const failures = state.failures + 1;
    const tripped = failures >= this.failureThreshold;
    const openUntil = tripped ? this.nowFn() + this.resetMs : 0;

    opMap.set(provider, { failures, openUntil });

    if (tripped) {
      console.warn(
        `[FallbackProvider] Circuit opened for ${provider.name} [${opKey}] after ${failures} failures (reset in ${this.resetMs}ms): ${(err as Error).message}`,
      );
    }
  }

  private getExecutionOrder(opKey: FallbackOperationKey): DataProvider[] {
    const closed: DataProvider[] = [];
    const open: DataProvider[] = [];
    for (const provider of this.providers) {
      if (this.isCircuitOpen(provider, opKey)) {
        open.push(provider);
      } else {
        closed.push(provider);
      }
    }
    return [...closed, ...open];
  }

  private async executeWithFallback<T>(
    opKey: FallbackOperationKey,
    operation: string,
    fn: (provider: DataProvider) => Promise<T>,
  ): Promise<T> {
    const order = this.getExecutionOrder(opKey);
    let lastError: unknown;

    for (const provider of order) {
      try {
        const result = await fn(provider);
        this.recordSuccess(provider, opKey);
        return result;
      } catch (err) {
        lastError = err;
        if (isCircuitBreakerFailure(err)) {
          this.recordFailure(provider, opKey, err);
          console.warn(
            `[FallbackProvider] ${provider.name}.${operation}() [${opKey}] failed:`,
            (err as Error).message,
          );
        } else {
          console.warn(
            `[FallbackProvider] ${provider.name}.${operation}() [${opKey}] returned client error (not counting toward circuit breaker):`,
            (err as Error).message,
          );
        }
      }
    }

    throw lastError instanceof Error
      ? lastError
      : new Error(`[FallbackProvider] All providers failed for ${operation}`);
  }

  async fetchLiveMatches(): Promise<RawMatchData[]> {
    return this.executeWithFallback('live', 'fetchLiveMatches', (p) => p.fetchLiveMatches());
  }

  async fetchFixtures(from: string, to: string): Promise<RawFixture[]> {
    return this.executeWithFallback('fixtures', 'fetchFixtures', (p) =>
      p.fetchFixtures(from, to),
    );
  }

  async fetchStandings(competitionProvId: string): Promise<RawStandingRow[]> {
    return this.executeWithFallback('standings', 'fetchStandings', (p) =>
      p.fetchStandings(competitionProvId),
    );
  }

  async healthCheck(): Promise<{ isHealthy: boolean; rateLimitRemaining: number | null }> {
    for (const provider of this.providers) {
      try {
        const health = await provider.healthCheck();
        if (health.isHealthy) {
          this.activeProvider = provider;
          return health;
        }
      } catch {
        // Try next provider
      }
    }
    return { isHealthy: false, rateLimitRemaining: null };
  }
}

function parsePositiveInt(raw: string | undefined): number | undefined {
  if (!raw || !raw.trim()) return undefined;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

function parseNonNegativeInt(raw: string | undefined): number | undefined {
  if (!raw || !raw.trim()) return undefined;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
}

function parseCsvList(raw: string | undefined): string[] | undefined {
  if (!raw || !raw.trim()) return undefined;
  const list = raw
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  return list.length > 0 ? list : undefined;
}

function parseIntList(raw: string | undefined): number[] | undefined {
  const csv = parseCsvList(raw);
  if (!csv) return undefined;
  const nums = csv
    .map((part) => Number.parseInt(part, 10))
    .filter((n) => Number.isInteger(n) && n > 0);
  return nums.length > 0 ? nums : undefined;
}

function buildApiFootballProvider(env: NodeJS.ProcessEnv): ApiFootballProvider {
  const options: ApiFootballConfig = {};
  if (env['API_FOOTBALL_KEY'] !== undefined) {
    options.apiKey = env['API_FOOTBALL_KEY'].trim();
  }
  const baseUrl = env['API_FOOTBALL_BASE_URL']?.trim();
  if (baseUrl) {
    options.baseUrl = baseUrl;
  }
  if (env['API_FOOTBALL_RAPIDAPI_HOST'] !== undefined) {
    options.rapidApiHost = env['API_FOOTBALL_RAPIDAPI_HOST'].trim();
  }
  const leagueIds = parseIntList(env['API_FOOTBALL_LEAGUE_IDS']);
  if (leagueIds !== undefined) options.leagueIds = leagueIds;
  const season = parsePositiveInt(env['API_FOOTBALL_SEASON']);
  if (season !== undefined) options.season = season;
  const rpm = parsePositiveInt(env['API_FOOTBALL_RPM']);
  if (rpm !== undefined) options.requestsPerMinute = rpm;
  const daily = parsePositiveInt(env['API_FOOTBALL_DAILY_LIMIT']);
  if (daily !== undefined) options.dailyQuota = daily;
  return new ApiFootballProvider(options);
}

function buildGoalApiProvider(env: NodeJS.ProcessEnv): GoalApiProvider {
  const options: GoalApiConfig = {};
  if (env['GOAL_API_KEY'] !== undefined) {
    options.apiKey = env['GOAL_API_KEY'].trim();
  }
  const baseUrl = env['GOAL_API_BASE_URL']?.trim();
  if (baseUrl) options.baseUrl = baseUrl;
  const authHeader = env['GOAL_API_AUTH_HEADER']?.trim();
  if (authHeader) options.authHeader = authHeader;
  const authScheme = env['GOAL_API_AUTH_SCHEME']?.trim().toLowerCase();
  if (authScheme !== undefined && authScheme.length > 0) {
    options.authScheme =
      authScheme === 'bearer'
        ? ('bearer' satisfies GoalApiAuthScheme)
        : ('header' satisfies GoalApiAuthScheme);
  }
  const competitionIds = parseCsvList(env['GOAL_API_COMPETITION_IDS']);
  if (competitionIds !== undefined) options.competitionIds = competitionIds;
  if (env['GOAL_API_FILTER_COMPETITIONS'] !== undefined) {
    options.filterCompetitions =
      env['GOAL_API_FILTER_COMPETITIONS'].trim().toLowerCase() === 'true';
  }
  const season = parsePositiveInt(env['GOAL_API_SEASON']);
  if (season !== undefined) options.season = season;
  const rpm = parsePositiveInt(env['GOAL_API_RPM']);
  if (rpm !== undefined) options.requestsPerMinute = rpm;
  const daily = parsePositiveInt(env['GOAL_API_DAILY_LIMIT']);
  if (daily !== undefined) options.dailyQuota = daily;
  const timeoutMs = parsePositiveInt(env['GOAL_API_TIMEOUT_MS']);
  if (timeoutMs !== undefined) options.requestTimeoutMs = timeoutMs;
  const maxRetries = parseNonNegativeInt(env['GOAL_API_MAX_RETRIES']);
  if (maxRetries !== undefined) options.maxRetries = maxRetries;
  const retryBaseDelayMs = parseNonNegativeInt(env['GOAL_API_RETRY_BASE_DELAY_MS']);
  if (retryBaseDelayMs !== undefined) options.retryBaseDelayMs = retryBaseDelayMs;
  return new GoalApiProvider(options);
}

/**
 * Describe active provider selection for startup logging without exposing secrets.
 */
export function describeProviderSelection(
  provider: DataProvider,
  env: NodeJS.ProcessEnv = process.env,
): ProviderSelectionSummary {
  const configuredMode = (env['DATA_PROVIDER'] ?? 'auto').trim().toLowerCase() || 'auto';
  const providerChain =
    provider instanceof FallbackDataProvider ? provider.getProviderNames() : [provider.name];
  const fallbackMock = (env['DATA_PROVIDER_FALLBACK_MOCK'] ?? '').trim().toLowerCase() === 'true';
  return {
    activeProvider: provider.name,
    configuredMode,
    fallbackMock,
    mockEligible: providerChain.includes('mock'),
    providerChain,
  };
}

/**
 * Instantiate the configured DataProvider based on environment variables:
 *   - DATA_PROVIDER: 'auto' (default) | 'api-football' | 'goal-api' | 'mock'
 *   - API_FOOTBALL_KEY: API key enabling ApiFootballProvider (primary default)
 *   - GOAL_API_ENABLED: 'true' required to opt into GoalApiProvider
 *   - GOAL_API_KEY: API key enabling GoalApiProvider when GOAL_API_ENABLED=true
 *   - DATA_PROVIDER_FALLBACK_MOCK: 'false' (default for non-mock) | 'true'
 */
export function createDataProvider(env: NodeJS.ProcessEnv = process.env): DataProvider {
  const mode = (env['DATA_PROVIDER'] ?? 'auto').trim().toLowerCase();
  const apiFootballKey = (env['API_FOOTBALL_KEY'] ?? '').trim();
  const allowMockFallback =
    mode === 'mock'
      ? true
      : (env['DATA_PROVIDER_FALLBACK_MOCK'] ?? '').trim().toLowerCase() === 'true';
  const isGoalApiReady = isGoalApiEnabled(env);

  if (mode === 'mock') {
    return new MockDataProvider();
  }

  if (mode === 'api-football') {
    const apiProvider = buildApiFootballProvider(env);
    return allowMockFallback
      ? new FallbackDataProvider([apiProvider, new MockDataProvider()])
      : apiProvider;
  }

  if (mode === 'goal-api') {
    if (!isGoalApiReady) {
      console.warn(
        '[ProviderFactory] DATA_PROVIDER=goal-api requires GOAL_API_ENABLED=true and GOAL_API_KEY — falling back to default provider selection',
      );
    } else {
      const goalProvider = buildGoalApiProvider(env);
      return allowMockFallback
        ? new FallbackDataProvider([goalProvider, new MockDataProvider()])
        : goalProvider;
    }
  }

  // Auto mode (and fallback when DATA_PROVIDER=goal-api is not enabled):
  // prefer API-Football when API key is configured, then opt-in Goal API, otherwise Mock
  if (apiFootballKey.length > 0) {
    const providers: DataProvider[] = [buildApiFootballProvider(env)];
    if (isGoalApiReady) {
      providers.push(buildGoalApiProvider(env));
    }
    if (allowMockFallback) {
      providers.push(new MockDataProvider());
    }
    return providers.length > 1 ? new FallbackDataProvider(providers) : providers[0]!;
  }

  if (isGoalApiReady) {
    const goalProvider = buildGoalApiProvider(env);
    return allowMockFallback
      ? new FallbackDataProvider([goalProvider, new MockDataProvider()])
      : goalProvider;
  }

  return new MockDataProvider();
}
