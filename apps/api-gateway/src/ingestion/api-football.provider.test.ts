// ═══════════════════════════════════════════════════════════════
// FootStats — API-Football Provider & Fallback Unit Tests
// ═══════════════════════════════════════════════════════════════

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { MatchStatus, EventType } from '@footstats/shared-types';
import {
  ApiFootballProvider,
  SlidingWindowRateLimiter,
  mapApiFootballStatus,
  mapApiFootballEventType,
  parseMatchdayFromRound,
  mapApiFootballFixtureToRawMatch,
  mapApiFootballFixtureToRawFixture,
  mapApiFootballStandings,
  type ApiFootballFixtureResponseItem,
  type ApiFootballStandingsResponseItem,
} from './api-football.provider';
import {
  FallbackDataProvider,
  createDataProvider,
  describeProviderSelection,
  isCircuitBreakerFailure,
} from './provider.factory';
import type { DataProvider, RawFixture, RawMatchData, RawStandingRow } from './provider.interface';

function createSampleFixtureItem(overrides: Partial<ApiFootballFixtureResponseItem> = {}): ApiFootballFixtureResponseItem {
  return {
    fixture: {
      id: 1001,
      date: '2026-12-14T15:00:00Z',
      venue: { name: 'Emirates Stadium' },
      status: { short: '2H', elapsed: 67, extra: 2 },
    },
    league: {
      id: 39,
      name: 'Premier League',
      round: 'Regular Season - 16',
    },
    teams: {
      home: { id: 42, name: 'Arsenal' },
      away: { id: 50, name: 'Manchester City' },
    },
    goals: { home: 2, away: 1 },
    score: {
      halftime: { home: 1, away: 0 },
    },
    events: [
      {
        time: { elapsed: 23, extra: null },
        team: { id: 42, name: 'Arsenal' },
        player: { id: 7, name: 'B. Saka' },
        assist: { id: 8, name: 'M. Ødegaard' },
        type: 'Goal',
        detail: 'Normal Goal',
      },
      {
        time: { elapsed: 55, extra: null },
        team: { id: 50, name: 'Manchester City' },
        player: { id: 16, name: 'Rodri' },
        assist: { id: null, name: null },
        type: 'Card',
        detail: 'Second Yellow card',
      },
    ],
    statistics: [
      {
        team: { id: 42, name: 'Arsenal' },
        statistics: [
          { type: 'Ball Possession', value: '58%' },
          { type: 'expected_goals', value: '1.85' },
          { type: 'Total Shots', value: 14 },
          { type: 'Shots on Goal', value: 6 },
          { type: 'Passes %', value: '87%' },
        ],
      },
      {
        team: { id: 50, name: 'Manchester City' },
        statistics: [
          { type: 'Ball Possession', value: '42%' },
          { type: 'expected_goals', value: '0.94' },
          { type: 'Total Shots', value: 9 },
          { type: 'Shots on Goal', value: 3 },
          { type: 'Passes %', value: '84%' },
        ],
      },
    ],
    ...overrides,
  };
}

function createJsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json',
      ...headers,
    },
  });
}

describe('API-Football Mapping Helpers', () => {
  it('maps API-Football status codes to canonical MatchStatus', () => {
    assert.equal(mapApiFootballStatus('NS'), MatchStatus.SCHEDULED);
    assert.equal(mapApiFootballStatus('1H'), MatchStatus.FIRST_HALF);
    assert.equal(mapApiFootballStatus('HT'), MatchStatus.HALFTIME);
    assert.equal(mapApiFootballStatus('2H'), MatchStatus.SECOND_HALF);
    assert.equal(mapApiFootballStatus('ET'), MatchStatus.EXTRA_TIME_FIRST_HALF);
    assert.equal(mapApiFootballStatus('P'), MatchStatus.PENALTY_SHOOTOUT);
    assert.equal(mapApiFootballStatus('FT'), MatchStatus.FULL_TIME);
    assert.equal(mapApiFootballStatus('PEN'), MatchStatus.AFTER_PENALTIES);
    assert.equal(mapApiFootballStatus('INT'), MatchStatus.SUSPENDED);
    assert.equal(mapApiFootballStatus('UNKNOWN'), MatchStatus.SCHEDULED);
  });

  it('maps API-Football event types & details to canonical EventType', () => {
    assert.equal(mapApiFootballEventType('Goal', 'Normal Goal'), EventType.GOAL);
    assert.equal(mapApiFootballEventType('Goal', 'Own Goal'), EventType.OWN_GOAL);
    assert.equal(mapApiFootballEventType('Goal', 'Penalty'), EventType.PENALTY_GOAL);
    assert.equal(mapApiFootballEventType('Goal', 'Missed Penalty'), EventType.PENALTY_MISS);
    assert.equal(mapApiFootballEventType('Card', 'Yellow Card'), EventType.YELLOW_CARD);
    assert.equal(mapApiFootballEventType('Card', 'Second Yellow card'), EventType.SECOND_YELLOW);
    assert.equal(mapApiFootballEventType('Card', 'Red Card'), EventType.RED_CARD);
    assert.equal(mapApiFootballEventType('subst', 'Substitution 1'), EventType.SUBSTITUTION);
    assert.equal(mapApiFootballEventType('Var', 'Goal Disallowed - Offside'), EventType.VAR_GOAL_DISALLOWED);
    assert.equal(mapApiFootballEventType('Var', 'Goal Confirmed'), EventType.VAR_GOAL_CONFIRMED);
    assert.equal(mapApiFootballEventType('Other', 'Something'), null);
  });

  it('parses matchday numbers from round strings', () => {
    assert.equal(parseMatchdayFromRound('Regular Season - 16'), 16);
    assert.equal(parseMatchdayFromRound('Matchday 4'), 4);
    assert.equal(parseMatchdayFromRound('Final'), null);
    assert.equal(parseMatchdayFromRound(null), null);
  });

  it('maps fixture response item to RawMatchData and RawFixture', () => {
    const item = createSampleFixtureItem();
    const rawMatch = mapApiFootballFixtureToRawMatch(item);

    assert.equal(rawMatch.providerId, '1001');
    assert.equal(rawMatch.providerName, 'api-football');
    assert.equal(rawMatch.status, '2H');
    assert.equal(rawMatch.minute, 67);
    assert.equal(rawMatch.addedTime, 2);
    assert.equal(rawMatch.homeScore, 2);
    assert.equal(rawMatch.awayScore, 1);
    assert.equal(rawMatch.homeHtScore, 1);
    assert.equal(rawMatch.awayHtScore, 0);
    assert.equal(rawMatch.stats?.home.possession, 58);
    assert.equal(rawMatch.stats?.home.xg, 1.85);
    assert.equal(rawMatch.stats?.away.passAccuracy, 84);
    assert.equal(rawMatch.events?.length, 2);
    assert.equal(rawMatch.events?.[0]?.eventType, EventType.GOAL);
    assert.equal(rawMatch.events?.[0]?.teamSide, 'home');
    assert.equal(rawMatch.events?.[1]?.eventType, EventType.SECOND_YELLOW);
    assert.equal(rawMatch.events?.[1]?.teamSide, 'away');

    const rawFixture = mapApiFootballFixtureToRawFixture(item);
    assert.equal(rawFixture.providerId, '1001');
    assert.equal(rawFixture.matchday, 16);
    assert.equal(rawFixture.venueName, 'Emirates Stadium');
  });

  it('maps standings response and formats form string', () => {
    const standingsResponse: ApiFootballStandingsResponseItem[] = [
      {
        league: {
          id: 39,
          name: 'Premier League',
          standings: [
            [
              {
                rank: 2,
                team: { id: 50, name: 'Manchester City' },
                points: 35,
                form: 'WDWWW',
                all: { played: 16, win: 11, draw: 2, lose: 3, goals: { for: 36, against: 18 } },
              },
              {
                rank: 1,
                team: { id: 42, name: 'Arsenal' },
                points: 38,
                form: 'WWDWW',
                all: { played: 16, win: 12, draw: 2, lose: 2, goals: { for: 39, against: 14 } },
              },
            ],
          ],
        },
      },
    ];

    const rows = mapApiFootballStandings(standingsResponse);
    assert.equal(rows.length, 2);
    assert.equal(rows[0]?.position, 1);
    assert.equal(rows[0]?.teamName, 'Arsenal');
    assert.equal(rows[0]?.form, 'W-W-D-W-W');
    assert.equal(rows[1]?.position, 2);
  });
});

describe('SlidingWindowRateLimiter', () => {
  it('enforces per-minute limit and resets after 60s', () => {
    let now = 1_700_000_000_000;
    const limiter = new SlidingWindowRateLimiter(2, 100, () => now);

    assert.equal(limiter.tryAcquire().allowed, true);
    assert.equal(limiter.tryAcquire().allowed, true);
    const blocked = limiter.tryAcquire();
    assert.equal(blocked.allowed, false);
    assert.ok(blocked.retryAfterMs > 0);

    now += 60_001;
    assert.equal(limiter.tryAcquire().allowed, true);
  });

  it('enforces daily quota and resets on UTC day rollover', () => {
    let now = Date.parse('2026-12-14T23:59:50Z');
    const limiter = new SlidingWindowRateLimiter(10, 2, () => now);

    assert.equal(limiter.tryAcquire().allowed, true);
    assert.equal(limiter.tryAcquire().allowed, true);
    assert.equal(limiter.tryAcquire().allowed, false);
    assert.equal(limiter.getRemaining(), 0);

    now = Date.parse('2026-12-15T00:00:05Z');
    assert.equal(limiter.getRemaining(), 2);
    assert.equal(limiter.tryAcquire().allowed, true);
  });
});

describe('ApiFootballProvider', () => {
  it('sends auth headers, filters leagues, and serves fresh cache hits without extra HTTP calls', async () => {
    let now = 1_700_000_000_000;
    let fetchCalls = 0;
    let capturedHeaders: Headers | undefined;

    const provider = new ApiFootballProvider({
      apiKey: 'test-key-123',
      leagueIds: [39],
      redisClient: null,
      nowFn: () => now,
      fetchFn: async (_input, init) => {
        fetchCalls++;
        capturedHeaders = new Headers(init?.headers);
        return createJsonResponse(
          {
            errors: [],
            response: [
              createSampleFixtureItem(),
              createSampleFixtureItem({
                fixture: { id: 2002, date: '2026-12-14T15:00:00Z', status: { short: '1H', elapsed: 12 } },
                league: { id: 999, name: 'Other League' },
              }),
            ],
          },
          200,
          { 'x-ratelimit-requests-remaining': '98' },
        );
      },
    });

    const first = await provider.fetchLiveMatches();
    assert.equal(first.length, 1);
    assert.equal(first[0]?.providerId, '1001');
    assert.equal(fetchCalls, 1);
    assert.ok(capturedHeaders);
    assert.equal(capturedHeaders.get('x-apisports-key'), 'test-key-123');

    // Second call within 15s fresh TTL hits cache
    now += 5_000;
    const second = await provider.fetchLiveMatches();
    assert.equal(second.length, 1);
    assert.equal(fetchCalls, 1);
  });

  it('sends RapidAPI headers when rapidApiHost is configured', async () => {
    let capturedHeaders: Headers | undefined;
    const provider = new ApiFootballProvider({
      apiKey: 'rapid-secret',
      rapidApiHost: 'api-football-v1.p.rapidapi.com',
      leagueIds: [39],
      redisClient: null,
      fetchFn: async (_input, init) => {
        capturedHeaders = new Headers(init?.headers);
        return createJsonResponse({ errors: [], response: [] });
      },
    });

    await provider.fetchLiveMatches();
    assert.ok(capturedHeaders);
    assert.equal(capturedHeaders.get('x-rapidapi-key'), 'rapid-secret');
    assert.equal(capturedHeaders.get('x-rapidapi-host'), 'api-football-v1.p.rapidapi.com');
    assert.equal(capturedHeaders.get('x-apisports-key'), null);
  });

  it('falls back to stale cache on HTTP 429 or API-Football errors payload', async () => {
    let now = 1_700_000_000_000;
    let callNum = 0;

    const provider = new ApiFootballProvider({
      apiKey: 'test-key',
      leagueIds: [39],
      maxRetries: 0,
      redisClient: null,
      nowFn: () => now,
      cacheTtlSeconds: { live: 10, staleFallback: 3600 },
      fetchFn: async () => {
        callNum++;
        if (callNum === 1) {
          return createJsonResponse({ errors: [], response: [createSampleFixtureItem()] });
        }
        return createJsonResponse({ errors: { requests: 'Daily limit reached' }, response: [] }, 200);
      },
    });

    const initial = await provider.fetchLiveMatches();
    assert.equal(initial.length, 1);

    // Expire fresh cache, hit API error -> stale cache returned
    now += 20_000;
    const fallback = await provider.fetchLiveMatches();
    assert.equal(fallback.length, 1);
    assert.equal(fallback[0]?.providerId, '1001');
  });

  it('maps competition code PL to league 39 in fetchStandings', async () => {
    let requestedUrl = '';
    const provider = new ApiFootballProvider({
      apiKey: 'test-key',
      season: 2026,
      redisClient: null,
      fetchFn: async (input) => {
        requestedUrl = String(input);
        return createJsonResponse({
          errors: [],
          response: [
            {
              league: {
                id: 39,
                name: 'Premier League',
                standings: [
                  [
                    {
                      rank: 1,
                      team: { id: 42, name: 'Arsenal' },
                      points: 40,
                      form: 'WWWWW',
                      all: { played: 16, win: 13, draw: 1, lose: 2, goals: { for: 40, against: 12 } },
                    },
                  ],
                ],
              },
            },
          ],
        });
      },
    });

    const rows = await provider.fetchStandings('PL');
    assert.ok(requestedUrl.includes('/standings?league=39&season=2026'));
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.teamProvId, '42');
  });

  it('reports healthCheck status accurately', async () => {
    const unconfigured = new ApiFootballProvider({ apiKey: '', redisClient: null });
    assert.deepEqual(await unconfigured.healthCheck(), { isHealthy: false, rateLimitRemaining: 0 });

    const healthy = new ApiFootballProvider({
      apiKey: 'valid-key',
      redisClient: null,
      fetchFn: async () =>
        createJsonResponse({
          errors: [],
          response: { requests: { current: 15, limit_day: 100 } },
        }),
    });
    assert.deepEqual(await healthy.healthCheck(), { isHealthy: true, rateLimitRemaining: 85 });
  });
});

describe('FallbackDataProvider', () => {
  it('falls back to secondary provider, trips circuit, and recovers after resetMs', async () => {
    let now = 1_700_000_000_000;
    let primaryShouldFail = true;
    let primaryCalls = 0;

    const primary: DataProvider = {
      name: 'primary',
      priority: 10,
      fetchLiveMatches: async (): Promise<RawMatchData[]> => {
        primaryCalls++;
        if (primaryShouldFail) throw new Error('primary down');
        return [{
          providerId: 'p-1',
          providerName: 'primary',
          status: '1H',
          minute: 10,
          addedTime: 0,
          homeTeamProvId: '1',
          homeTeamName: 'A',
          awayTeamProvId: '2',
          awayTeamName: 'B',
          competitionProvId: '39',
          competitionName: 'PL',
          homeScore: 1,
          awayScore: 0,
          homeHtScore: null,
          awayHtScore: null,
          kickoffAt: '2026-12-14T15:00:00Z',
        }];
      },
      fetchFixtures: async (): Promise<RawFixture[]> => [],
      fetchStandings: async (): Promise<RawStandingRow[]> => [],
      healthCheck: async () => ({ isHealthy: !primaryShouldFail, rateLimitRemaining: 10 }),
    };

    const secondary: DataProvider = {
      name: 'secondary',
      priority: 999,
      fetchLiveMatches: async (): Promise<RawMatchData[]> => [{
        providerId: 's-1',
        providerName: 'secondary',
        status: '1H',
        minute: 10,
        addedTime: 0,
        homeTeamProvId: '1',
        homeTeamName: 'A',
        awayTeamProvId: '2',
        awayTeamName: 'B',
        competitionProvId: '39',
        competitionName: 'PL',
        homeScore: 0,
        awayScore: 0,
        homeHtScore: null,
        awayHtScore: null,
        kickoffAt: '2026-12-14T15:00:00Z',
      }],
      fetchFixtures: async (): Promise<RawFixture[]> => [],
      fetchStandings: async (): Promise<RawStandingRow[]> => [],
      healthCheck: async () => ({ isHealthy: true, rateLimitRemaining: null }),
    };

    const composite = new FallbackDataProvider([secondary, primary], {
      circuitFailureThreshold: 2,
      circuitResetMs: 30_000,
      nowFn: () => now,
    });

    // Failure 1 & 2 trip circuit
    const r1 = await composite.fetchLiveMatches();
    assert.equal(r1[0]?.providerId, 's-1');
    assert.equal(composite.name, 'secondary');

    const r2 = await composite.fetchLiveMatches();
    assert.equal(r2[0]?.providerId, 's-1');
    assert.equal(primaryCalls, 2);

    // Circuit is open -> primary is skipped
    const r3 = await composite.fetchLiveMatches();
    assert.equal(r3[0]?.providerId, 's-1');
    assert.equal(primaryCalls, 2);

    // Advance past resetMs and recover primary
    now += 31_000;
    primaryShouldFail = false;
    const r4 = await composite.fetchLiveMatches();
    assert.equal(r4[0]?.providerId, 'p-1');
    assert.equal(composite.name, 'primary');
    assert.equal(primaryCalls, 3);
  });

  it('defaults DATA_PROVIDER_FALLBACK_MOCK to false for non-mock providers and exposes selection summary', () => {
    const directAf = createDataProvider({
      DATA_PROVIDER: 'api-football',
      API_FOOTBALL_KEY: 'af-key',
    });
    assert.equal(directAf instanceof FallbackDataProvider, false);
    const directSummary = describeProviderSelection(directAf, {
      DATA_PROVIDER: 'api-football',
      API_FOOTBALL_KEY: 'af-key',
    });
    assert.equal(directSummary.activeProvider, 'api-football');
    assert.equal(directSummary.fallbackMock, false);
    assert.equal(directSummary.mockEligible, false);

    const optInMock = createDataProvider({
      DATA_PROVIDER: 'api-football',
      API_FOOTBALL_KEY: 'af-key',
      DATA_PROVIDER_FALLBACK_MOCK: 'true',
    });
    assert.equal(optInMock instanceof FallbackDataProvider, true);
    const mockSummary = describeProviderSelection(optInMock, {
      DATA_PROVIDER: 'api-football',
      API_FOOTBALL_KEY: 'af-key',
      DATA_PROVIDER_FALLBACK_MOCK: 'true',
    });
    assert.equal(mockSummary.fallbackMock, true);
    assert.equal(mockSummary.mockEligible, true);
  });

  it('does NOT count HTTP 404/400 as circuit-breaker failures and isolates standings from live', async () => {
    assert.equal(isCircuitBreakerFailure(Object.assign(new Error('HTTP 404 from /x'), { statusCode: 404 })), false);
    assert.equal(isCircuitBreakerFailure(Object.assign(new Error('HTTP 400 from /x'), { statusCode: 400 })), false);
    assert.equal(isCircuitBreakerFailure(Object.assign(new Error('HTTP 429 from /x'), { statusCode: 429 })), true);
    assert.equal(isCircuitBreakerFailure(Object.assign(new Error('HTTP 503 from /x'), { statusCode: 503 })), true);
    assert.equal(isCircuitBreakerFailure(new Error('network ECONNRESET')), true);

    let standingsStatus = 404;
    let primaryLiveCalls = 0;
    let primaryStandingsCalls = 0;

    const primary: DataProvider = {
      name: 'primary',
      priority: 10,
      fetchLiveMatches: async () => {
        primaryLiveCalls++;
        return [
          {
            providerId: 'live-1',
            providerName: 'primary',
            status: '1H',
            minute: 22,
            addedTime: 0,
            homeTeamProvId: '1',
            homeTeamName: 'A',
            awayTeamProvId: '2',
            awayTeamName: 'B',
            competitionProvId: '39',
            competitionName: 'PL',
            homeScore: 1,
            awayScore: 0,
            homeHtScore: null,
            awayHtScore: null,
            kickoffAt: '2026-12-14T15:00:00Z',
          },
        ];
      },
      fetchFixtures: async () => [],
      fetchStandings: async () => {
        primaryStandingsCalls++;
        const err = new Error(`[Primary] HTTP ${standingsStatus} from /standings`) as Error & {
          statusCode?: number;
        };
        err.statusCode = standingsStatus;
        throw err;
      },
      healthCheck: async () => ({ isHealthy: true, rateLimitRemaining: 50 }),
    };

    const secondary: DataProvider = {
      name: 'mock',
      priority: 999,
      fetchLiveMatches: async () => [],
      fetchFixtures: async () => [],
      fetchStandings: async () => [
        {
          teamProvId: 'mock-1',
          teamName: 'Mock FC',
          position: 1,
          played: 1,
          won: 1,
          drawn: 0,
          lost: 0,
          goalsFor: 1,
          goalsAgainst: 0,
          points: 3,
          form: 'W',
        },
      ],
      healthCheck: async () => ({ isHealthy: true, rateLimitRemaining: null }),
    };

    const composite = new FallbackDataProvider([primary, secondary], {
      circuitFailureThreshold: 2,
      circuitResetMs: 60_000,
    });

    // Repeated 404s on fetchStandings must NEVER open standings circuit
    await composite.fetchStandings('PL');
    await composite.fetchStandings('PL');
    await composite.fetchStandings('PL');
    assert.equal(primaryStandingsCalls, 3);
    assert.equal(composite.name, 'primary');

    // Repeated 400s on fetchStandings also do not trip circuit
    standingsStatus = 400;
    await composite.fetchStandings('PL');
    assert.equal(primaryStandingsCalls, 4);

    // Repeated 500s open ONLY the standings circuit
    standingsStatus = 500;
    await composite.fetchStandings('PL');
    await composite.fetchStandings('PL');
    const callsWhenOpened = primaryStandingsCalls;
    await composite.fetchStandings('PL');
    assert.equal(primaryStandingsCalls, callsWhenOpened, 'standings circuit should be open');

    // fetchLiveMatches MUST remain completely unaffected and keep calling primary
    const live = await composite.fetchLiveMatches();
    assert.equal(primaryLiveCalls, 1);
    assert.equal(live[0]?.providerId, 'live-1');
    assert.equal(composite.name, 'primary');
  });
});
