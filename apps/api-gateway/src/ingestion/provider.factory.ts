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
import { ApiFootballProvider } from './api-football.provider';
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

/**
 * Instantiate the configured DataProvider based on environment variables:
 *   - DATA_PROVIDER: 'auto' (default) | 'api-football' | 'mock'
 *   - API_FOOTBALL_KEY: API key enabling ApiFootballProvider
 *   - DATA_PROVIDER_FALLBACK_MOCK: 'true' (default) | 'false'
 */
export function createDataProvider(): DataProvider {
  const mode = (process.env['DATA_PROVIDER'] ?? 'auto').trim().toLowerCase();
  const apiFootballKey = (process.env['API_FOOTBALL_KEY'] ?? '').trim();
  const allowMockFallback =
    (process.env['DATA_PROVIDER_FALLBACK_MOCK'] ?? 'true').trim().toLowerCase() !== 'false';

  if (mode === 'mock') {
    return new MockDataProvider();
  }

  if (mode === 'api-football') {
    const apiProvider = new ApiFootballProvider();
    return allowMockFallback
      ? new FallbackDataProvider([apiProvider, new MockDataProvider()])
      : apiProvider;
  }

  // Auto mode: prefer API-Football when API key is configured, otherwise Mock
  if (apiFootballKey.length > 0) {
    const apiProvider = new ApiFootballProvider();
    return allowMockFallback
      ? new FallbackDataProvider([apiProvider, new MockDataProvider()])
      : apiProvider;
  }

  return new MockDataProvider();
}
