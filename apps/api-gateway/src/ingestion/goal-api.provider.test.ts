// ═══════════════════════════════════════════════════════════════
// FootStats — Goal API Provider & Factory Gating Unit Tests
// ═══════════════════════════════════════════════════════════════

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { MatchStatus, EventType } from '@footstats/shared-types';
import {
  DEFAULT_GOAL_API_AUTH_HEADER,
  DEFAULT_GOAL_API_BASE_URL,
  GoalApiProvider,
  mapGoalApiStatus,
  mapGoalApiEventType,
  mapGoalApiStats,
  mapGoalApiLineups,
  parseGoalApiMatchday,
  mapGoalApiMatchToRawMatch,
  mapGoalApiMatchToRawFixture,
  mapGoalApiStandings,
  type GoalApiMatchItem,
  type GoalApiStandingItem,
} from './goal-api.provider';
import { FallbackDataProvider, createDataProvider } from './provider.factory';

function createSampleGoalApiMatch(overrides: Partial<GoalApiMatchItem> = {}): GoalApiMatchItem {
  return {
    id: 'goal-1001',
    status: '2H',
    minute: 68,
    addedTime: 3,
    kickoffAt: '2026-12-14T15:00:00Z',
    competition: {
      id: 'comp-pl',
      code: 'PL',
      name: 'Premier League',
    },
    homeTeam: { id: 'ars-1', name: 'Arsenal' },
    awayTeam: { id: 'mci-1', name: 'Manchester City' },
    score: {
      home: 2,
      away: 1,
      halftime: { home: 1, away: 0 },
    },
    matchday: 16,
    round: 'Matchday 16',
    venue: { name: 'Emirates Stadium' },
    events: [
      {
        type: 'goal',
        detail: 'Normal Goal',
        minute: 23,
        addedTime: 0,
        playerName: 'B. Saka',
        relatedPlayerName: 'M. Ødegaard',
        teamSide: 'home',
      },
      {
        type: 'card',
        detail: 'Second Yellow card',
        minute: 55,
        addedTime: 0,
        playerName: 'Rodri',
        relatedPlayerName: null,
        teamId: 'mci-1',
      },
    ],
    stats: {
      home: {
        possession: '58%',
        xg: '1.85',
        totalShots: 14,
        shotsOnTarget: 6,
        passAccuracy: '87%',
      },
      away: {
        possession: '42%',
        xg: 0.94,
        totalShots: 9,
        shotsOnTarget: 3,
        passAccuracy: '84%',
      },
    },
    lineups: {
      home: {
        formation: '4-3-3',
        starters: [{ name: 'D. Raya', number: 22, position: 'GK' }],
        substitutes: [{ name: 'J. Kiwior', number: 15, position: 'DEF' }],
      },
      away: {
        formation: '4-2-3-1',
        players: [{ name: 'Ederson', number: 31, position: 'GK', isStarter: true }],
      },
    },
    ...overrides,
  };
}

function createJsonResponse(
  body: unknown,
  status = 200,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json',
      ...headers,
    },
  });
}

describe('Goal API Mapping Helpers', () => {
  it('maps Goal API status codes to canonical MatchStatus', () => {
    assert.equal(mapGoalApiStatus('NS'), MatchStatus.SCHEDULED);
    assert.equal(mapGoalApiStatus('SCHEDULED'), MatchStatus.SCHEDULED);
    assert.equal(mapGoalApiStatus('LIVE'), MatchStatus.FIRST_HALF);
    assert.equal(mapGoalApiStatus('1H'), MatchStatus.FIRST_HALF);
    assert.equal(mapGoalApiStatus('HT'), MatchStatus.HALFTIME);
    assert.equal(mapGoalApiStatus('2H'), MatchStatus.SECOND_HALF);
    assert.equal(mapGoalApiStatus('ET'), MatchStatus.EXTRA_TIME_FIRST_HALF);
    assert.equal(mapGoalApiStatus('PENALTIES'), MatchStatus.PENALTY_SHOOTOUT);
    assert.equal(mapGoalApiStatus('FT'), MatchStatus.FULL_TIME);
    assert.equal(mapGoalApiStatus('FINISHED'), MatchStatus.FULL_TIME);
    assert.equal(mapGoalApiStatus('AET'), MatchStatus.AFTER_EXTRA_TIME);
    assert.equal(mapGoalApiStatus('AP'), MatchStatus.AFTER_PENALTIES);
    assert.equal(mapGoalApiStatus('PST'), MatchStatus.POSTPONED);
    assert.equal(mapGoalApiStatus('SUSP'), MatchStatus.SUSPENDED);
    assert.equal(mapGoalApiStatus('UNKNOWN'), MatchStatus.SCHEDULED);
  });

  it('maps Goal API event types & details to canonical EventType', () => {
    assert.equal(mapGoalApiEventType('goal', 'Normal Goal'), EventType.GOAL);
    assert.equal(mapGoalApiEventType('goal', 'Own Goal'), EventType.OWN_GOAL);
    assert.equal(mapGoalApiEventType('own_goal'), EventType.OWN_GOAL);
    assert.equal(mapGoalApiEventType('goal', 'Penalty'), EventType.PENALTY_GOAL);
    assert.equal(mapGoalApiEventType('penalty_goal'), EventType.PENALTY_GOAL);
    assert.equal(mapGoalApiEventType('goal', 'Missed Penalty'), EventType.PENALTY_MISS);
    assert.equal(mapGoalApiEventType('penalty_miss'), EventType.PENALTY_MISS);
    assert.equal(mapGoalApiEventType('card', 'Yellow Card'), EventType.YELLOW_CARD);
    assert.equal(mapGoalApiEventType('yellow_card'), EventType.YELLOW_CARD);
    assert.equal(mapGoalApiEventType('card', 'Second Yellow card'), EventType.SECOND_YELLOW);
    assert.equal(mapGoalApiEventType('second_yellow'), EventType.SECOND_YELLOW);
    assert.equal(mapGoalApiEventType('card', 'Red Card'), EventType.RED_CARD);
    assert.equal(mapGoalApiEventType('red_card'), EventType.RED_CARD);
    assert.equal(mapGoalApiEventType('substitution'), EventType.SUBSTITUTION);
    assert.equal(mapGoalApiEventType('var', 'Goal Disallowed - Offside'), EventType.VAR_GOAL_DISALLOWED);
    assert.equal(mapGoalApiEventType('var', 'Goal Confirmed'), EventType.VAR_GOAL_CONFIRMED);
    assert.equal(mapGoalApiEventType('var', 'Penalty Cancelled'), EventType.VAR_PENALTY_CANCELLED);
    assert.equal(mapGoalApiEventType('var', 'Penalty Awarded'), EventType.VAR_PENALTY_AWARDED);
    assert.equal(mapGoalApiEventType('var', 'Red Card Review'), EventType.VAR_RED_CARD);
    assert.equal(mapGoalApiEventType('other', 'Something'), null);
  });

  it('parses matchday numbers from explicit field or round strings', () => {
    assert.equal(parseGoalApiMatchday(12, 'Regular Season - 16'), 12);
    assert.equal(parseGoalApiMatchday(null, 'Regular Season - 16'), 16);
    assert.equal(parseGoalApiMatchday(undefined, 'Matchday 4'), 4);
    assert.equal(parseGoalApiMatchday(null, 'Final'), null);
    assert.equal(parseGoalApiMatchday(null, null), null);
  });

  it('maps Goal API match item to RawMatchData and RawFixture', () => {
    const item = createSampleGoalApiMatch();
    const rawMatch = mapGoalApiMatchToRawMatch(item);

    assert.equal(rawMatch.providerId, 'goal-1001');
    assert.equal(rawMatch.providerName, 'goal-api');
    assert.equal(rawMatch.status, MatchStatus.SECOND_HALF);
    assert.equal(rawMatch.minute, 68);
    assert.equal(rawMatch.addedTime, 3);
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
    assert.equal(rawMatch.lineups?.home.formation, '4-3-3');
    assert.equal(rawMatch.lineups?.home.players.length, 2);
    assert.equal(rawMatch.lineups?.home.players[1]?.isStarter, false);
    assert.equal(rawMatch.lineups?.away.players.length, 1);

    const rawFixture = mapGoalApiMatchToRawFixture(item);
    assert.equal(rawFixture.providerId, 'goal-1001');
    assert.equal(rawFixture.matchday, 16);
    assert.equal(rawFixture.venueName, 'Emirates Stadium');

    const stringVenueFixture = mapGoalApiMatchToRawFixture(
      createSampleGoalApiMatch({ venue: 'Etihad Stadium', matchday: null }),
    );
    assert.equal(stringVenueFixture.venueName, 'Etihad Stadium');
    assert.equal(stringVenueFixture.matchday, 16);
  });

  it('maps standings response and sorts ascending with formatted form string', () => {
    const standings: GoalApiStandingItem[] = [
      {
        position: 2,
        team: { id: 'mci-1', name: 'Manchester City' },
        played: 16,
        won: 11,
        drawn: 2,
        lost: 3,
        goalsFor: 36,
        goalsAgainst: 18,
        points: 35,
        form: 'WDWWW',
      },
      {
        position: 1,
        team: { id: 'ars-1', name: 'Arsenal' },
        played: 16,
        won: 12,
        drawn: 2,
        lost: 2,
        goalsFor: 39,
        goalsAgainst: 14,
        points: 38,
        form: 'W-W-D-W-W',
      },
    ];

    const rows = mapGoalApiStandings(standings);
    assert.equal(rows.length, 2);
    assert.equal(rows[0]?.position, 1);
    assert.equal(rows[0]?.teamName, 'Arsenal');
    assert.equal(rows[0]?.form, 'W-W-D-W-W');
    assert.equal(rows[1]?.position, 2);
    assert.equal(rows[1]?.form, 'W-D-W-W-W');
  });

  it('defensively normalizes missing, null, and malformed optional upstream fields without throwing', () => {
    assert.equal(mapGoalApiStatus(123 as unknown as string), MatchStatus.SCHEDULED);
    assert.equal(mapGoalApiEventType(null, 456 as unknown as string), null);
    assert.equal(parseGoalApiMatchday('7' as unknown as number, null), 7);
    assert.equal(parseGoalApiMatchday(undefined, 999 as unknown as string), null);

    assert.equal(mapGoalApiStats('invalid' as unknown as GoalApiMatchItem['stats']), undefined);
    assert.equal(
      mapGoalApiStats({
        home: { xg: { bad: true } as unknown as number, possession: null },
        away: null as unknown as Record<string, never>,
      }),
      undefined,
    );
    assert.equal(mapGoalApiLineups([] as unknown as GoalApiMatchItem['lineups']), undefined);
    assert.deepEqual(
      mapGoalApiLineups({
        home: {
          formation: null,
          starters: [null as unknown as { name: string }, { name: '  ', number: '10' as unknown as number }],
          substitutes: 'bad' as unknown as [],
        },
      }),
      {
        home: {
          formation: '',
          players: [{ name: 'Unknown', number: 10, position: '', isStarter: true }],
        },
        away: { formation: '', players: [] },
      },
    );

    const partialMatch = mapGoalApiMatchToRawMatch({
      id: 404,
      kickoffAt: undefined,
      competition: undefined,
      homeTeam: undefined,
      awayTeam: null,
      score: { home: '2' as unknown as number, away: null, halftime: null },
      events: [
        null,
        { type: 'unknown' },
        { type: 'goal', minute: '44' as unknown as number, teamSide: 'HOME', playerName: '  A. Striker  ' },
      ],
      stats: null,
      lineups: null,
    } as unknown as GoalApiMatchItem);

    assert.equal(partialMatch.providerId, '404');
    assert.equal(partialMatch.status, MatchStatus.SCHEDULED);
    assert.equal(partialMatch.homeTeamName, 'Unknown');
    assert.equal(partialMatch.awayTeamName, 'Unknown');
    assert.equal(partialMatch.competitionName, 'Unknown');
    assert.equal(partialMatch.homeScore, 2);
    assert.equal(partialMatch.awayScore, 0);
    assert.equal(partialMatch.homeHtScore, null);
    assert.equal(partialMatch.kickoffAt, '');
    assert.equal(partialMatch.events?.length, 1);
    assert.equal(partialMatch.events?.[0]?.minute, 44);
    assert.equal(partialMatch.events?.[0]?.teamSide, 'home');
    assert.equal(partialMatch.events?.[0]?.playerName, 'A. Striker');
    assert.equal('stats' in partialMatch, false);
    assert.equal('lineups' in partialMatch, false);

    const partialFixture = mapGoalApiMatchToRawFixture({
      id: 'fix-99',
      kickoffAt: null,
      homeTeam: undefined,
      awayTeam: { id: 'b', name: '  Away FC ' },
      competition: { id: 'pl' },
      venue: { name: '   ' },
    } as unknown as GoalApiMatchItem);
    assert.equal(partialFixture.providerId, 'fix-99');
    assert.equal(partialFixture.homeTeamName, 'Unknown');
    assert.equal(partialFixture.awayTeamName, 'Away FC');
    assert.equal(partialFixture.competitionName, 'Unknown');
    assert.equal(partialFixture.venueName, null);
    assert.equal(partialFixture.kickoffAt, '');

    assert.deepEqual(mapGoalApiStandings(null as unknown as GoalApiStandingItem[]), []);
    const partialStandings = mapGoalApiStandings([
      null as unknown as GoalApiStandingItem,
      { position: 1 } as unknown as GoalApiStandingItem,
      {
        position: '3' as unknown as number,
        team: { id: 7, name: null as unknown as string },
        played: undefined as unknown as number,
        won: 1,
        drawn: 1,
        lost: 0,
        goalsFor: 4,
        goalsAgainst: 2,
        points: 4,
        form: ['w', 'd', ''] as unknown as string,
      },
      {
        position: 2,
        team: { id: '8', name: 'Club B' },
        played: 2,
        won: 1,
        drawn: 1,
        lost: 0,
        goalsFor: 3,
        goalsAgainst: 1,
        points: 4,
        form: 'W, D, W',
      },
    ]);
    assert.equal(partialStandings.length, 2);
    assert.equal(partialStandings[0]?.position, 2);
    assert.equal(partialStandings[0]?.form, 'W-D-W');
    assert.equal(partialStandings[1]?.teamProvId, '7');
    assert.equal(partialStandings[1]?.teamName, 'Unknown');
    assert.equal(partialStandings[1]?.played, 0);
    assert.equal(partialStandings[1]?.form, 'W-D');
  });
});

describe('GoalApiProvider', () => {
  it('sends default x-api-key header, filters competitions, and serves fresh cache hits', async () => {
    let now = 1_700_000_000_000;
    let fetchCalls = 0;
    let capturedHeaders: Headers | undefined;

    const provider = new GoalApiProvider({
      apiKey: 'goal-secret-key',
      competitionIds: ['PL'],
      redisClient: null,
      nowFn: () => now,
      fetchFn: async (_input, init) => {
        fetchCalls++;
        capturedHeaders = new Headers(init?.headers);
        return createJsonResponse(
          {
            data: [
              createSampleGoalApiMatch(),
              createSampleGoalApiMatch({
                id: 'goal-2002',
                competition: { id: 'comp-other', code: 'OTH', name: 'Other League' },
              }),
            ],
            meta: { rateLimitRemaining: 95 },
          },
          200,
        );
      },
    });

    const first = await provider.fetchLiveMatches();
    assert.equal(first.length, 1);
    assert.equal(first[0]?.providerId, 'goal-1001');
    assert.equal(fetchCalls, 1);
    assert.ok(capturedHeaders);
    assert.equal(capturedHeaders.get('x-api-key'), 'goal-secret-key');

    now += 5_000;
    const second = await provider.fetchLiveMatches();
    assert.equal(second.length, 1);
    assert.equal(fetchCalls, 1);
  });

  it('sends Authorization Bearer header when authScheme is bearer', async () => {
    let capturedHeaders: Headers | undefined;

    const provider = new GoalApiProvider({
      apiKey: 'bearer-token-abc',
      authScheme: 'bearer',
      competitionIds: ['PL'],
      redisClient: null,
      fetchFn: async (_input, init) => {
        capturedHeaders = new Headers(init?.headers);
        return createJsonResponse({ data: [] });
      },
    });

    await provider.fetchLiveMatches();
    assert.ok(capturedHeaders);
    assert.equal(capturedHeaders.get('authorization'), 'Bearer bearer-token-abc');
    assert.equal(capturedHeaders.get('x-api-key'), null);
  });

  it('retries transient HTTP 500/503 responses with exponential backoff and succeeds', async () => {
    let fetchCalls = 0;
    const recordedDelays: number[] = [];

    const provider = new GoalApiProvider({
      apiKey: 'goal-key',
      competitionIds: ['PL'],
      maxRetries: 2,
      retryBaseDelayMs: 100,
      redisClient: null,
      sleepFn: async (ms) => {
        recordedDelays.push(ms);
      },
      fetchFn: async () => {
        fetchCalls++;
        if (fetchCalls === 1) return createJsonResponse({ error: 'temp' }, 500);
        if (fetchCalls === 2) return createJsonResponse({ error: 'busy' }, 503);
        return createJsonResponse({ data: [createSampleGoalApiMatch()] });
      },
    });

    const matches = await provider.fetchLiveMatches();
    assert.equal(matches.length, 1);
    assert.equal(fetchCalls, 3);
    assert.deepEqual(recordedDelays, [100, 200]);
  });

  it('enforces requestTimeoutMs with retries and does not retry non-retryable 401/403/429', async () => {
    let timeoutCalls = 0;
    const timeoutDelays: number[] = [];

    const timeoutProvider = new GoalApiProvider({
      apiKey: 'goal-key',
      requestTimeoutMs: 25,
      maxRetries: 2,
      retryBaseDelayMs: 50,
      redisClient: null,
      sleepFn: async (ms) => {
        timeoutDelays.push(ms);
      },
      fetchFn: async (_input, init) => {
        timeoutCalls++;
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
          });
        });
      },
    });

    await assert.rejects(
      () => timeoutProvider.fetchLiveMatches(),
      /timed out after 25ms/i,
    );
    assert.equal(timeoutCalls, 3);
    assert.deepEqual(timeoutDelays, [50, 100]);

    for (const status of [401, 403, 429]) {
      let calls = 0;
      const nonRetryProvider = new GoalApiProvider({
        apiKey: 'goal-key',
        maxRetries: 2,
        redisClient: null,
        sleepFn: async () => {},
        fetchFn: async () => {
          calls++;
          return createJsonResponse({ error: `HTTP ${status}` }, status);
        },
      });
      await assert.rejects(() => nonRetryProvider.fetchLiveMatches());
      assert.equal(calls, 1, `expected no retries for HTTP ${status}`);
    }
  });

  it('falls back to stale cache on HTTP 429 or API envelope error payload', async () => {
    let now = 1_700_000_000_000;
    let callNum = 0;

    const provider = new GoalApiProvider({
      apiKey: 'goal-key',
      competitionIds: ['PL'],
      maxRetries: 0,
      redisClient: null,
      nowFn: () => now,
      cacheTtlSeconds: { live: 10, staleFallback: 3600 },
      fetchFn: async () => {
        callNum++;
        if (callNum === 1) {
          return createJsonResponse({ data: [createSampleGoalApiMatch()] });
        }
        if (callNum === 2) {
          return createJsonResponse(
            { data: [], error: { code: 'RATE_LIMIT', message: 'Quota exceeded' } },
            200,
          );
        }
        return createJsonResponse({ data: [] }, 429);
      },
    });

    const initial = await provider.fetchLiveMatches();
    assert.equal(initial.length, 1);

    now += 20_000;
    const staleFromEnvelope = await provider.fetchLiveMatches();
    assert.equal(staleFromEnvelope.length, 1);
    assert.equal(staleFromEnvelope[0]?.providerId, 'goal-1001');

    now += 20_000;
    const staleFrom429 = await provider.fetchLiveMatches();
    assert.equal(staleFrom429.length, 1);
    assert.equal(staleFrom429[0]?.providerId, 'goal-1001');
  });

  it('aggregates fixtures across competitions, isolates single failure, and fetches standings', async () => {
    let requestedStandingsUrl = '';
    const provider = new GoalApiProvider({
      apiKey: 'goal-key',
      competitionIds: ['PL', 'LL'],
      season: 2026,
      maxRetries: 0,
      redisClient: null,
      fetchFn: async (input) => {
        const url = String(input);
        if (url.includes('competition=PL')) {
          return createJsonResponse({ data: [createSampleGoalApiMatch()] });
        }
        if (url.includes('competition=LL')) {
          return createJsonResponse({ error: 'Upstream unavailable' }, 500);
        }
        if (url.includes('/standings')) {
          requestedStandingsUrl = url;
          return createJsonResponse({
            data: [
              {
                position: 1,
                team: { id: 'ars-1', name: 'Arsenal' },
                played: 16,
                won: 13,
                drawn: 1,
                lost: 2,
                goalsFor: 40,
                goalsAgainst: 12,
                points: 40,
                form: 'WWWWW',
              },
            ],
          });
        }
        return createJsonResponse({ data: [] });
      },
    });

    const fixtures = await provider.fetchFixtures('2026-12-14', '2026-12-20');
    assert.equal(fixtures.length, 1);
    assert.equal(fixtures[0]?.providerId, 'goal-1001');

    const standings = await provider.fetchStandings('PL');
    assert.ok(requestedStandingsUrl.includes('/competitions/PL/standings?season=2026'));
    assert.equal(standings.length, 1);
    assert.equal(standings[0]?.teamProvId, 'ars-1');
  });

  it('reports healthCheck status accurately', async () => {
    const unconfigured = new GoalApiProvider({ apiKey: '', redisClient: null });
    assert.deepEqual(await unconfigured.healthCheck(), {
      isHealthy: false,
      rateLimitRemaining: 0,
    });

    const healthy = new GoalApiProvider({
      apiKey: 'valid-key',
      redisClient: null,
      fetchFn: async () =>
        createJsonResponse({
          data: { status: 'ok', healthy: true, rateLimitRemaining: 88 },
        }),
    });
    assert.deepEqual(await healthy.healthCheck(), {
      isHealthy: true,
      rateLimitRemaining: 88,
    });

    const unhealthy = new GoalApiProvider({
      apiKey: 'valid-key',
      maxRetries: 0,
      redisClient: null,
      fetchFn: async () => createJsonResponse({ error: 'down' }, 500),
    });
    const badHealth = await unhealthy.healthCheck();
    assert.equal(badHealth.isHealthy, false);
  });

  it('handles alternate envelope shapes, empty error objects, malformed items, and invalid JSON', async () => {
    let now = 1_700_000_000_000;
    const responses: unknown[] = [
      { data: null },
      { data: [createSampleGoalApiMatch(), { broken: true }], error: {} },
      [createSampleGoalApiMatch({ id: 'raw-array-1' })],
      { matches: [createSampleGoalApiMatch({ id: 'nested-1' })], errors: [] },
      'not-an-object-json',
    ];
    let idx = 0;

    const provider = new GoalApiProvider({
      apiKey: 'goal-key',
      competitionIds: ['PL'],
      maxRetries: 0,
      redisClient: null,
      nowFn: () => now,
      cacheTtlSeconds: { live: 5, staleFallback: 3600 },
      fetchFn: async () => createJsonResponse(responses[idx++] ?? { data: [] }),
    });

    assert.deepEqual(await provider.fetchLiveMatches(), []);

    now += 10_000;
    const withEmptyError = await provider.fetchLiveMatches();
    assert.equal(withEmptyError.length, 1);
    assert.equal(withEmptyError[0]?.providerId, 'goal-1001');

    now += 10_000;
    const fromRawArray = await provider.fetchLiveMatches();
    assert.equal(fromRawArray.length, 1);
    assert.equal(fromRawArray[0]?.providerId, 'raw-array-1');

    now += 10_000;
    const fromNested = await provider.fetchLiveMatches();
    assert.equal(fromNested.length, 1);
    assert.equal(fromNested[0]?.providerId, 'nested-1');

    now += 10_000;
    const staleAfterInvalidJson = await provider.fetchLiveMatches();
    assert.equal(staleAfterInvalidJson.length, 1);
    assert.equal(staleAfterInvalidJson[0]?.providerId, 'nested-1');

    const standingsProvider = new GoalApiProvider({
      apiKey: 'goal-key',
      maxRetries: 0,
      redisClient: null,
      fetchFn: async () =>
        createJsonResponse({
          standings: [
            {
              position: 1,
              team: { id: 'ars-1', name: 'Arsenal' },
              played: 1,
              won: 1,
              drawn: 0,
              lost: 0,
              goalsFor: 2,
              goalsAgainst: 0,
              points: 3,
              form: 'W',
            },
          ],
        }),
    });
    const standings = await standingsProvider.fetchStandings('PL');
    assert.equal(standings.length, 1);
    assert.equal(standings[0]?.teamProvId, 'ars-1');
  });

  it('normalizes blank or trailing-slash baseUrl and authHeader config to defaults', async () => {
    const requestedUrls: string[] = [];
    const seenHeaders: Headers[] = [];

    const defaultFallbackProvider = new GoalApiProvider({
      apiKey: 'goal-key',
      baseUrl: '   ',
      authHeader: '   ',
      competitionIds: ['PL'],
      redisClient: null,
      fetchFn: async (input, init) => {
        requestedUrls.push(String(input));
        seenHeaders.push(new Headers(init?.headers));
        return createJsonResponse({ data: [] });
      },
    });
    await defaultFallbackProvider.fetchLiveMatches();
    assert.equal(requestedUrls[0], `${DEFAULT_GOAL_API_BASE_URL}/matches/live`);
    assert.equal(seenHeaders[0]?.get(DEFAULT_GOAL_API_AUTH_HEADER), 'goal-key');

    const trimmedCustomProvider = new GoalApiProvider({
      apiKey: 'goal-key',
      baseUrl: '  https://custom.goal.example/v2///  ',
      authHeader: ' x-goal-token ',
      competitionIds: ['PL'],
      redisClient: null,
      fetchFn: async (input, init) => {
        requestedUrls.push(String(input));
        seenHeaders.push(new Headers(init?.headers));
        return createJsonResponse({ data: [] });
      },
    });
    await trimmedCustomProvider.fetchLiveMatches();
    assert.equal(requestedUrls[1], 'https://custom.goal.example/v2/matches/live');
    assert.equal(seenHeaders[1]?.get('x-goal-token'), 'goal-key');
  });

  it('uses Redis two-tier cache and SlidingWindowRateLimiter quota enforcement', async () => {
    let now = 1_700_000_000_000;
    const redisData = new Map<string, string>();
    const mockRedis = {
      async get(key: string): Promise<string | null> {
        return redisData.get(key) ?? null;
      },
      async set(key: string, value: string): Promise<unknown> {
        redisData.set(key, value);
        return 'OK';
      },
    };

    redisData.set('provider:goal-api:fresh:live:all', JSON.stringify([createSampleGoalApiMatch()]));
    let httpCalls = 0;

    const redisHitProvider = new GoalApiProvider({
      apiKey: 'goal-key',
      competitionIds: ['PL'],
      redisClient: mockRedis,
      nowFn: () => now,
      fetchFn: async () => {
        httpCalls++;
        return createJsonResponse({ data: [] });
      },
    });

    const fromRedis = await redisHitProvider.fetchLiveMatches();
    assert.equal(fromRedis.length, 1);
    assert.equal(httpCalls, 0);

    // Rate limiter serving stale cache when per-minute quota is reached
    redisData.clear();
    let limitedCalls = 0;
    const limitedWithStale = new GoalApiProvider({
      apiKey: 'goal-key',
      competitionIds: ['PL'],
      requestsPerMinute: 1,
      dailyQuota: 10,
      redisClient: mockRedis,
      nowFn: () => now,
      cacheTtlSeconds: { live: 5, staleFallback: 3600 },
      fetchFn: async () => {
        limitedCalls++;
        return createJsonResponse(
          { data: [createSampleGoalApiMatch()] },
          200,
          { 'x-ratelimit-remaining': '4' },
        );
      },
    });

    const first = await limitedWithStale.fetchLiveMatches();
    assert.equal(first.length, 1);
    assert.equal(limitedCalls, 1);

    // Expire fresh cache within same minute window -> rate limit blocks HTTP and serves stale
    now += 10_000;
    redisData.delete('provider:goal-api:fresh:live:all');
    const staleOnLimit = await limitedWithStale.fetchLiveMatches();
    assert.equal(staleOnLimit.length, 1);
    assert.equal(limitedCalls, 1);

    // Without stale cache, hitting per-minute quota rejects
    const noStaleLimiter = new GoalApiProvider({
      apiKey: 'goal-key',
      competitionIds: ['PL'],
      requestsPerMinute: 1,
      dailyQuota: 10,
      redisClient: null,
      nowFn: () => now,
      cacheTtlSeconds: { live: 1, staleFallback: 0 },
      fetchFn: async () => createJsonResponse({ data: [] }),
    });
    await noStaleLimiter.fetchLiveMatches();
    now += 2_000;
    await assert.rejects(() => noStaleLimiter.fetchLiveMatches(), /rate limit exceeded/i);
  });
});

describe('createDataProvider env-var gating & defaults', () => {
  it('defaults to MockDataProvider when no API keys are set', () => {
    const provider = createDataProvider({});
    assert.equal(provider.name, 'mock');
    assert.equal(provider instanceof FallbackDataProvider, false);
  });

  it('selects ApiFootballProvider primary when only API_FOOTBALL_KEY is set', () => {
    const provider = createDataProvider({ API_FOOTBALL_KEY: 'af-key' });
    assert.equal(provider.name, 'api-football');
    assert.equal(provider instanceof FallbackDataProvider, true);
  });

  it('ignores GOAL_API_KEY unless GOAL_API_ENABLED=true', () => {
    const provider = createDataProvider({ GOAL_API_KEY: 'goal-key' });
    assert.equal(provider.name, 'mock');
  });

  it('falls back to default provider when DATA_PROVIDER=goal-api without GOAL_API_ENABLED=true', () => {
    const fallbackMock = createDataProvider({
      DATA_PROVIDER: 'goal-api',
      GOAL_API_KEY: 'goal-key',
    });
    assert.equal(fallbackMock.name, 'mock');

    const fallbackAf = createDataProvider({
      DATA_PROVIDER: 'goal-api',
      GOAL_API_KEY: 'goal-key',
      API_FOOTBALL_KEY: 'af-key',
    });
    assert.equal(fallbackAf.name, 'api-football');
  });

  it('falls back to default provider when DATA_PROVIDER=goal-api without GOAL_API_KEY', () => {
    const fallbackMock = createDataProvider({
      DATA_PROVIDER: 'goal-api',
      GOAL_API_ENABLED: 'true',
      GOAL_API_KEY: '   ',
    });
    assert.equal(fallbackMock.name, 'mock');

    const fallbackAf = createDataProvider({
      DATA_PROVIDER: 'goal-api',
      GOAL_API_ENABLED: 'true',
      API_FOOTBALL_KEY: 'af-key',
    });
    assert.equal(fallbackAf.name, 'api-football');
  });

  it('selects GoalApiProvider when DATA_PROVIDER=goal-api and GOAL_API_ENABLED=true', () => {
    const direct = createDataProvider({
      DATA_PROVIDER: 'goal-api',
      GOAL_API_ENABLED: 'true',
      GOAL_API_KEY: 'goal-key',
      DATA_PROVIDER_FALLBACK_MOCK: 'false',
    });
    assert.equal(direct.name, 'goal-api');
    assert.equal(direct instanceof GoalApiProvider, true);

    const wrapped = createDataProvider({
      DATA_PROVIDER: 'goal-api',
      GOAL_API_ENABLED: 'true',
      GOAL_API_KEY: 'goal-key',
    });
    assert.equal(wrapped.name, 'goal-api');
    assert.equal(wrapped instanceof FallbackDataProvider, true);
  });

  it('selects GoalApiProvider in auto mode only when GOAL_API_ENABLED=true and API_FOOTBALL_KEY is absent', () => {
    const provider = createDataProvider({
      DATA_PROVIDER: 'auto',
      GOAL_API_ENABLED: 'true',
      GOAL_API_KEY: 'goal-key',
    });
    assert.equal(provider.name, 'goal-api');
    assert.equal(provider instanceof FallbackDataProvider, true);
  });

  it('keeps ApiFootballProvider primary in auto mode when both API_FOOTBALL_KEY and Goal API are enabled', () => {
    const provider = createDataProvider({
      DATA_PROVIDER: 'auto',
      API_FOOTBALL_KEY: 'af-key',
      GOAL_API_ENABLED: 'true',
      GOAL_API_KEY: 'goal-key',
    });
    assert.equal(provider.name, 'api-football');
    assert.equal(provider instanceof FallbackDataProvider, true);
  });

  it('preserves explicit mock and api-football modes', () => {
    const mockProvider = createDataProvider({
      DATA_PROVIDER: 'mock',
      API_FOOTBALL_KEY: 'af-key',
      GOAL_API_ENABLED: 'true',
      GOAL_API_KEY: 'goal-key',
    });
    assert.equal(mockProvider.name, 'mock');

    const afDirect = createDataProvider({
      DATA_PROVIDER: 'api-football',
      API_FOOTBALL_KEY: 'af-key',
      DATA_PROVIDER_FALLBACK_MOCK: 'false',
    });
    assert.equal(afDirect.name, 'api-football');
    assert.equal(afDirect instanceof FallbackDataProvider, false);
  });
});
