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
import { GoalApiProvider, type GoalApiAuthScheme, type GoalApiConfig } from './goal-api.provider';
import { MockDataProvider } from './mock.provider';

export interface FallbackProviderOptions {
  circuitFailureThreshold?: number;
  circuitResetMs?: number;
  nowFn?: () => number;
}

interface ProviderCircuitState {
  failures: number;
  openUntil: number;
}

/**
 * Composite DataProvider that tries providers in priority order
 * (lowest priority number first) with a per-provider circuit breaker.
 */
export class FallbackDataProvider implements DataProvider {
  private readonly providers: DataProvider[];
  private readonly circuits = new Map<DataProvider, ProviderCircuitState>();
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

    for (const provider of this.providers) {
      this.circuits.set(provider, { failures: 0, openUntil: 0 });
    }
  }

  get name(): string {
    return this.activeProvider.name;
  }

  get priority(): number {
    return this.providers[0]!.priority;
  }

  private isCircuitOpen(provider: DataProvider): boolean {
    const state = this.circuits.get(provider);
    if (!state) return false;
    if (state.openUntil === 0) return false;
    return this.nowFn() < state.openUntil;
  }

  private recordSuccess(provider: DataProvider): void {
    this.circuits.set(provider, { failures: 0, openUntil: 0 });
    this.activeProvider = provider;
  }

  private recordFailure(provider: DataProvider, err: unknown): void {
    const state = this.circuits.get(provider) ?? { failures: 0, openUntil: 0 };
    const failures = state.failures + 1;
    const tripped = failures >= this.failureThreshold;
    const openUntil = tripped ? this.nowFn() + this.resetMs : 0;

    this.circuits.set(provider, { failures, openUntil });

    if (tripped) {
      console.warn(
        `[FallbackProvider] Circuit opened for ${provider.name} after ${failures} failures (reset in ${this.resetMs}ms): ${(err as Error).message}`,
      );
    }
  }

  private getExecutionOrder(): DataProvider[] {
    const closed: DataProvider[] = [];
    const open: DataProvider[] = [];
    for (const provider of this.providers) {
      if (this.isCircuitOpen(provider)) {
        open.push(provider);
      } else {
        closed.push(provider);
      }
    }
    return [...closed, ...open];
  }

  private async executeWithFallback<T>(
    operation: string,
    fn: (provider: DataProvider) => Promise<T>,
  ): Promise<T> {
    const order = this.getExecutionOrder();
    let lastError: unknown;

    for (const provider of order) {
      try {
        const result = await fn(provider);
        this.recordSuccess(provider);
        return result;
      } catch (err) {
        lastError = err;
        this.recordFailure(provider, err);
        console.warn(
          `[FallbackProvider] ${provider.name}.${operation}() failed:`,
          (err as Error).message,
        );
      }
    }

    throw lastError instanceof Error
      ? lastError
      : new Error(`[FallbackProvider] All providers failed for ${operation}`);
  }

  async fetchLiveMatches(): Promise<RawMatchData[]> {
    return this.executeWithFallback('fetchLiveMatches', (p) => p.fetchLiveMatches());
  }

  async fetchFixtures(from: string, to: string): Promise<RawFixture[]> {
    return this.executeWithFallback('fetchFixtures', (p) => p.fetchFixtures(from, to));
  }

  async fetchStandings(competitionProvId: string): Promise<RawStandingRow[]> {
    return this.executeWithFallback('fetchStandings', (p) =>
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
  if (env['API_FOOTBALL_KEY'] !== undefined) options.apiKey = env['API_FOOTBALL_KEY'];
  if (env['API_FOOTBALL_BASE_URL'] !== undefined) options.baseUrl = env['API_FOOTBALL_BASE_URL'];
  if (env['API_FOOTBALL_RAPIDAPI_HOST'] !== undefined) {
    options.rapidApiHost = env['API_FOOTBALL_RAPIDAPI_HOST'];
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
 * Instantiate the configured DataProvider based on environment variables:
 *   - DATA_PROVIDER: 'auto' (default) | 'api-football' | 'goal-api' | 'mock'
 *   - API_FOOTBALL_KEY: API key enabling ApiFootballProvider (primary default)
 *   - GOAL_API_ENABLED: 'true' required to opt into GoalApiProvider
 *   - GOAL_API_KEY: API key enabling GoalApiProvider when GOAL_API_ENABLED=true
 *   - DATA_PROVIDER_FALLBACK_MOCK: 'true' (default) | 'false'
 */
export function createDataProvider(env: NodeJS.ProcessEnv = process.env): DataProvider {
  const mode = (env['DATA_PROVIDER'] ?? 'auto').trim().toLowerCase();
  const apiFootballKey = (env['API_FOOTBALL_KEY'] ?? '').trim();
  const goalApiEnabled = (env['GOAL_API_ENABLED'] ?? 'false').trim().toLowerCase() === 'true';
  const goalApiKey = (env['GOAL_API_KEY'] ?? '').trim();
  const allowMockFallback =
    (env['DATA_PROVIDER_FALLBACK_MOCK'] ?? 'true').trim().toLowerCase() !== 'false';
  const isGoalApiReady = goalApiEnabled && goalApiKey.length > 0;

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
