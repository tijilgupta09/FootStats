// ═══════════════════════════════════════════════════════════════
// FootStats — Goal API Provider & Factory Gating Unit Tests
// ═══════════════════════════════════════════════════════════════

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { MatchStatus, EventType } from '@footstats/shared-types';
import {
  DEFAULT_GOAL_API_AUTH_HEADER,
  DEFAULT_GOAL_API_AUTH_SCHEME,
  DEFAULT_GOAL_API_BASE_URL,
  GOAL_API_ROUTES,
  GoalApiProvider,
  expandDateRange,
  extractGoalApiEnvelopeError,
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

  it('maps Goal API v1 flat fixture fields and disruption statuses cleanly', () => {
    assert.equal(mapGoalApiStatus('NOT_STARTED'), MatchStatus.SCHEDULED);
    assert.equal(mapGoalApiStatus('IN_PLAY'), MatchStatus.FIRST_HALF);
    assert.equal(mapGoalApiStatus('HALF_TIME'), MatchStatus.HALFTIME);
    assert.equal(mapGoalApiStatus('EXTRA_TIME'), MatchStatus.EXTRA_TIME_FIRST_HALF);
    assert.equal(mapGoalApiStatus('FULL_TIME'), MatchStatus.FULL_TIME);

    const flatLive = mapGoalApiMatchToRawMatch({
      id: 'cmt71pvtxsiy6t107s1ju9c92',
      matchStatus: 'LIVE',
      matchPeriod: 'SECOND_HALF',
      matchElapsed: 67,
      matchExtra: 2,
      kickoffUtc: '2026-09-11T17:30:00.000Z',
      homeTeamId: 'team-h1',
      homeTeamName: 'Rapperswil-Jona',
      homeTeamScore: '1',
      awayTeamId: 'team-a1',
      awayTeamName: 'Yverdon Sport',
      awayTeamScore: '2',
      leagueId: 'lg-ch',
      leagueCode: 'CH',
      leagueName: 'Challenge League',
      countryName: 'Switzerland',
    });

    assert.equal(flatLive.providerId, 'cmt71pvtxsiy6t107s1ju9c92');
    assert.equal(flatLive.status, MatchStatus.SECOND_HALF);
    assert.equal(flatLive.minute, 67);
    assert.equal(flatLive.addedTime, 2);
    assert.equal(flatLive.kickoffAt, '2026-09-11T17:30:00.000Z');
    assert.equal(flatLive.homeTeamProvId, 'team-h1');
    assert.equal(flatLive.homeTeamName, 'Rapperswil-Jona');
    assert.equal(flatLive.homeScore, 1);
    assert.equal(flatLive.awayTeamProvId, 'team-a1');
    assert.equal(flatLive.awayTeamName, 'Yverdon Sport');
    assert.equal(flatLive.awayScore, 2);
    assert.equal(flatLive.competitionProvId, 'lg-ch');
    assert.equal(flatLive.competitionName, 'Challenge League');

    const flatHalftime = mapGoalApiMatchToRawMatch({
      id: 'flat-ht-1',
      matchStatus: 'LIVE',
      matchPeriod: 'HALF_TIME',
      matchMinute: 45,
      homeTeamName: 'Home FC',
      awayTeamName: 'Away FC',
      leagueName: 'Premier League',
    });
    assert.equal(flatHalftime.status, MatchStatus.HALFTIME);
    assert.equal(flatHalftime.minute, 45);

    const flatPostponed = mapGoalApiMatchToRawMatch({
      id: 'flat-pst-1',
      matchStatus: 'POSTPONED',
      matchPeriod: 'NOT_STARTED',
      homeTeamName: 'Home FC',
      awayTeamName: 'Away FC',
      leagueName: 'Premier League',
    });
    assert.equal(flatPostponed.status, MatchStatus.POSTPONED);

    const finishedOverLegacyLive = mapGoalApiMatchToRawMatch({
      id: 'flat-fin-1',
      matchStatus: 'LIVE',
      matchPeriod: 'FINISHED',
      match_live: true,
      matchElapsed: 90,
      homeTeamName: 'Home FC',
      awayTeamName: 'Away FC',
      leagueName: 'Premier League',
    } as unknown as GoalApiMatchItem);
    assert.equal(finishedOverLegacyLive.status, MatchStatus.FULL_TIME);

    const legacyLiveFallback = mapGoalApiMatchToRawMatch({
      id: 'flat-legacy-live',
      match_live: 1,
      homeTeamName: 'Home FC',
      awayTeamName: 'Away FC',
      leagueName: 'Premier League',
    } as unknown as GoalApiMatchItem);
    assert.equal(legacyLiveFallback.status, MatchStatus.FIRST_HALF);

    const flatFixture = mapGoalApiMatchToRawFixture({
      id: 'flat-fix-1',
      kickoffUtc: '2026-12-14T20:00:00.000Z',
      homeTeamId: 'h-1',
      homeTeamName: 'Arsenal',
      awayTeamId: 'a-1',
      awayTeamName: 'Chelsea',
      leagueId: 'PL',
      leagueName: 'Premier League',
      roundName: 'Matchday 17',
      venueName: 'Emirates Stadium',
    });
    assert.equal(flatFixture.homeTeamName, 'Arsenal');
    assert.equal(flatFixture.awayTeamName, 'Chelsea');
    assert.equal(flatFixture.competitionName, 'Premier League');
    assert.equal(flatFixture.kickoffAt, '2026-12-14T20:00:00.000Z');
    assert.equal(flatFixture.matchday, 17);
    assert.equal(flatFixture.venueName, 'Emirates Stadium');

    assert.deepEqual(expandDateRange('2026-12-14', '2026-12-16'), [
      '2026-12-14',
      '2026-12-15',
      '2026-12-16',
    ]);
    assert.deepEqual(expandDateRange('2026-12-16', '2026-12-14'), []);
    assert.deepEqual(expandDateRange('not-a-date', '2026-12-14'), []);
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
  it('sends default Authorization Bearer header, filters competitions, and serves fresh cache hits', async () => {
    let now = 1_700_000_000_000;
    let fetchCalls = 0;
    let capturedHeaders: Headers | undefined;

    const provider = new GoalApiProvider({
      apiKey: 'goal-secret-key',
      competitionIds: ['PL'],
      filterCompetitions: true,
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
    assert.equal(DEFAULT_GOAL_API_AUTH_SCHEME, 'bearer');
    assert.equal(capturedHeaders.get('authorization'), 'Bearer goal-secret-key');
    assert.equal(capturedHeaders.get('x-api-key'), null);

    now += 5_000;
    const second = await provider.fetchLiveMatches();
    assert.equal(second.length, 1);
    assert.equal(fetchCalls, 1);
  });

  it('sends custom API key header when authScheme is header', async () => {
    let capturedHeaders: Headers | undefined;

    const provider = new GoalApiProvider({
      apiKey: 'custom-header-key',
      authScheme: 'header',
      competitionIds: ['PL'],
      redisClient: null,
      fetchFn: async (_input, init) => {
        capturedHeaders = new Headers(init?.headers);
        return createJsonResponse({ data: [] });
      },
    });

    await provider.fetchLiveMatches();
    assert.ok(capturedHeaders);
    assert.equal(capturedHeaders.get('x-api-key'), 'custom-header-key');
    assert.equal(capturedHeaders.get('authorization'), null);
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

  it('fetches fixtures by date with single-date isolation, filters competitions, and fetches standings', async () => {
    const requestedUrls: string[] = [];
    const provider = new GoalApiProvider({
      apiKey: 'goal-key',
      competitionIds: ['PL'],
      filterCompetitions: true,
      season: 2026,
      maxRetries: 0,
      redisClient: null,
      fetchFn: async (input) => {
        const url = String(input);
        requestedUrls.push(url);
        if (url.includes('/fixtures/date/2026-12-14')) {
          return createJsonResponse({
            success: true,
            data: [
              createSampleGoalApiMatch(),
              createSampleGoalApiMatch({
                id: 'goal-other',
                competition: { id: 'comp-other', code: 'OTH', name: 'Other League' },
              }),
            ],
          });
        }
        if (url.includes('/fixtures/date/2026-12-15')) {
          return createJsonResponse({ error: 'Upstream unavailable' }, 500);
        }
        if (url.includes('/standings/PL')) {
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

    const fixtures = await provider.fetchFixtures('2026-12-14', '2026-12-15');
    assert.ok(requestedUrls.some((u) => u.endsWith('/fixtures/date/2026-12-14')));
    assert.ok(requestedUrls.some((u) => u.endsWith('/fixtures/date/2026-12-15')));
    assert.equal(fixtures.length, 1);
    assert.equal(fixtures[0]?.providerId, 'goal-1001');

    const standings = await provider.fetchStandings('PL');
    assert.ok(requestedUrls.some((u) => u.includes('/standings/PL?season=2026')));
    assert.equal(standings.length, 1);
    assert.equal(standings[0]?.teamProvId, 'ars-1');
  });

  it('resolves league codes to GOAL API IDs via cached /v1/leagues and returns [] on unmapped or 404', async () => {
    let leaguesCalls = 0;
    const requestedUrls: string[] = [];
    let now = 1_700_000_000_000;

    const provider = new GoalApiProvider({
      apiKey: 'goal-key',
      season: 2026,
      maxRetries: 0,
      redisClient: null,
      nowFn: () => now,
      fetchFn: async (input) => {
        const url = String(input);
        requestedUrls.push(url);
        if (url.endsWith('/leagues')) {
          leaguesCalls++;
          return createJsonResponse({
            success: true,
            data: [
              { id: 'lg-pl-1', apiId: 39, code: 'EPL', name: 'Premier League', countryName: 'England' },
              { id: 'lg-ru-1', apiId: 235, code: 'RPL', name: 'Premier League', countryName: 'Russia' },
              { id: 'lg-ll-1', apiId: 140, code: 'PD', name: 'La Liga', countryName: 'Spain' },
              { id: 'lg-sa-1', apiId: 135, code: 'SA', name: 'Serie A', countryName: 'Italy' },
              { id: 'lg-bl-1', apiId: 78, code: 'BL', name: 'Bundesliga', countryName: 'Germany' },
              { id: 'lg-l1-1', apiId: 61, code: 'L1', name: 'Ligue 1', countryName: 'France' },
              { id: 'lg-cl-1', apiId: 2, code: 'UCL', name: 'UEFA Champions League' },
              { id: 'lg-404', code: 'NF404', name: 'Missing Table League' },
            ],
          });
        }
        if (url.includes('/standings/lg-pl-1')) {
          return createJsonResponse({
            success: true,
            data: [
              {
                position: 1,
                team: { id: 'ars-1', name: 'Arsenal' },
                played: 10,
                won: 8,
                drawn: 1,
                lost: 1,
                goalsFor: 24,
                goalsAgainst: 8,
                points: 25,
                form: 'WWWWW',
              },
            ],
          });
        }
        if (url.includes('/standings/lg-404')) {
          return createJsonResponse({ success: false, message: 'Not found' }, 404);
        }
        return createJsonResponse({ success: true, data: [] });
      },
    });

    assert.equal(await provider.resolveLeagueId('PL'), 'lg-pl-1');
    assert.equal(await provider.resolveLeagueId('LL'), 'lg-ll-1');
    assert.equal(await provider.resolveLeagueId('SA'), 'lg-sa-1');
    assert.equal(await provider.resolveLeagueId('BL1'), 'lg-bl-1');
    assert.equal(await provider.resolveLeagueId('FL1'), 'lg-l1-1');
    assert.equal(await provider.resolveLeagueId('CL'), 'lg-cl-1');
    assert.equal(await provider.resolveLeagueId('UNMAPPED_XYZ'), null);
    assert.equal(leaguesCalls, 1, 'league catalog must be cached in memory');

    const plStandings = await provider.fetchStandings('PL');
    assert.equal(plStandings.length, 1);
    assert.equal(plStandings[0]?.teamName, 'Arsenal');

    const unmappedStandings = await provider.fetchStandings('UNMAPPED_XYZ');
    assert.deepEqual(unmappedStandings, []);
    assert.equal(
      requestedUrls.some((u) => u.includes('/standings/UNMAPPED_XYZ')),
      false,
      'unmapped competition must not hit /standings',
    );

    const notFoundStandings = await provider.fetchStandings('NF404');
    assert.deepEqual(notFoundStandings, []);

    // Catalog stays cached within 24h TTL
    now += 60 * 60 * 1000;
    assert.equal(await provider.resolveLeagueId('PL'), 'lg-pl-1');
    assert.equal(leaguesCalls, 1);

    // Catalog refreshes after 24h TTL
    now += 24 * 60 * 60 * 1000;
    assert.equal(await provider.resolveLeagueId('PL'), 'lg-pl-1');
    assert.equal(leaguesCalls, 2);
  });

  it('calls official v1 fixture subresources, leagues, teams, players, and news routes', async () => {
    const requestedUrls: string[] = [];
    const provider = new GoalApiProvider({
      apiKey: 'goal-key',
      maxRetries: 0,
      redisClient: null,
      fetchFn: async (input) => {
        const url = String(input);
        requestedUrls.push(url);
        if (url.endsWith('/fixtures/fx-1/events')) {
          return createJsonResponse({
            success: true,
            data: [{ type: 'goal', minute: 12, playerName: 'B. Saka', teamSide: 'home' }],
          });
        }
        if (url.endsWith('/fixtures/fx-1/lineups')) {
          return createJsonResponse({
            success: true,
            data: { home: { formation: '4-3-3', starters: [{ name: 'D. Raya', number: 22, position: 'GK' }] } },
          });
        }
        if (url.endsWith('/fixtures/fx-1/predictions')) {
          return createJsonResponse({
            success: true,
            data: { homeWin: 0.55, draw: 0.25, awayWin: 0.2 },
          });
        }
        if (url.endsWith('/leagues')) {
          return createJsonResponse({ success: true, data: [{ id: 'PL', name: 'Premier League' }] });
        }
        if (url.includes('/teams')) {
          return createJsonResponse({ success: true, data: [{ id: 'ars-1', name: 'Arsenal' }] });
        }
        if (url.includes('/players')) {
          return createJsonResponse({ success: true, data: [{ id: 'p-1', name: 'B. Saka' }] });
        }
        if (url.endsWith('/news')) {
          return createJsonResponse({ success: true, data: [{ id: 'n-1', title: 'Match Report' }] });
        }
        return createJsonResponse({ success: true, data: [] });
      },
    });

    const events = await provider.fetchFixtureEvents('fx-1');
    assert.equal(events.length, 1);
    assert.equal(events[0]?.eventType, EventType.GOAL);

    const lineups = await provider.fetchFixtureLineups('fx-1');
    assert.equal(lineups?.home.formation, '4-3-3');

    const predictions = await provider.fetchFixturePredictions('fx-1');
    assert.equal(predictions?.['homeWin'], 0.55);

    const leagues = await provider.fetchLeagues();
    assert.equal(leagues[0]?.id, 'PL');

    const teams = await provider.fetchTeams('PL');
    assert.equal(teams[0]?.name, 'Arsenal');

    const players = await provider.fetchPlayers('ars-1');
    assert.equal(players[0]?.['name'], 'B. Saka');

    const news = await provider.fetchNews();
    assert.equal(news[0]?.['title'], 'Match Report');

    assert.deepEqual(requestedUrls, [
      `${DEFAULT_GOAL_API_BASE_URL}${GOAL_API_ROUTES.fixtureEvents('fx-1')}`,
      `${DEFAULT_GOAL_API_BASE_URL}${GOAL_API_ROUTES.fixtureLineups('fx-1')}`,
      `${DEFAULT_GOAL_API_BASE_URL}${GOAL_API_ROUTES.fixturePredictions('fx-1')}`,
      `${DEFAULT_GOAL_API_BASE_URL}${GOAL_API_ROUTES.leagues}`,
      `${DEFAULT_GOAL_API_BASE_URL}${GOAL_API_ROUTES.teams}?leagueId=PL`,
      `${DEFAULT_GOAL_API_BASE_URL}${GOAL_API_ROUTES.players}?teamId=ars-1`,
      `${DEFAULT_GOAL_API_BASE_URL}${GOAL_API_ROUTES.news}`,
    ]);
  });

  it('reports healthCheck status accurately via /leagues', async () => {
    const unconfigured = new GoalApiProvider({ apiKey: '', redisClient: null });
    assert.deepEqual(await unconfigured.healthCheck(), {
      isHealthy: false,
      rateLimitRemaining: 0,
    });

    let arrayHealthUrl = '';
    const healthyArray = new GoalApiProvider({
      apiKey: 'valid-key',
      redisClient: null,
      fetchFn: async (input) => {
        arrayHealthUrl = String(input);
        return createJsonResponse(
          {
            success: true,
            data: [{ id: 'pl', name: 'Premier League' }],
          },
          200,
          { 'ratelimit-remaining': '42' },
        );
      },
    });
    const arrayHealth = await healthyArray.healthCheck();
    assert.equal(arrayHealthUrl, `${DEFAULT_GOAL_API_BASE_URL}/leagues`);
    assert.equal(arrayHealth.isHealthy, true);
    assert.equal(arrayHealth.rateLimitRemaining, 42);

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
      filterCompetitions: true,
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
    assert.equal(DEFAULT_GOAL_API_BASE_URL, 'https://api.goal-api.com/v1');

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
    assert.equal(requestedUrls[0], `${DEFAULT_GOAL_API_BASE_URL}/fixtures/live`);
    assert.equal(seenHeaders[0]?.get('authorization'), 'Bearer goal-key');

    const defaultHeaderModeProvider = new GoalApiProvider({
      apiKey: 'goal-key',
      authScheme: 'header',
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
    await defaultHeaderModeProvider.fetchLiveMatches();
    assert.equal(requestedUrls[1], `${DEFAULT_GOAL_API_BASE_URL}/fixtures/live`);
    assert.equal(seenHeaders[1]?.get(DEFAULT_GOAL_API_AUTH_HEADER), 'goal-key');

    const trimmedCustomProvider = new GoalApiProvider({
      apiKey: 'goal-key',
      authScheme: 'header',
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
    assert.equal(requestedUrls[2], 'https://custom.goal.example/v2/fixtures/live');
    assert.equal(seenHeaders[2]?.get('x-goal-token'), 'goal-key');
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

  it('extracts observed Goal API error envelopes while preserving legacy { error } handling', () => {
    const structured = extractGoalApiEnvelopeError({
      success: false,
      message: 'Route not found',
      code: 'ROUTE_NOT_FOUND',
      category: 'routing',
      details: { path: '/v1/fixtures/live' },
      correlationId: 'corr-123',
      timestamp: '2026-12-30T12:00:00Z',
    });
    assert.ok(structured);
    assert.match(structured, /ROUTE_NOT_FOUND/);
    assert.match(structured, /\[routing\]/);
    assert.match(structured, /Route not found/);
    assert.match(structured, /corr-123/);
    assert.match(structured, /\/v1\/fixtures\/live/);

    assert.equal(extractGoalApiEnvelopeError({ success: false }), 'Unknown Goal API error');
    assert.equal(extractGoalApiEnvelopeError({ success: true, data: [] }), null);
    assert.equal(extractGoalApiEnvelopeError({ data: [], error: {} }), null);
    assert.equal(
      extractGoalApiEnvelopeError({ data: [], error: { code: 'BAD', message: 'Boom' } }),
      'BAD: Boom',
    );
    assert.equal(
      extractGoalApiEnvelopeError({ data: [], errors: ['err-a', 'err-b'] }),
      'err-a; err-b',
    );
  });

  it('surfaces HTTP 404 observed error envelope without retrying and keeps healthCheck non-throwing', async () => {
    let calls = 0;
    const provider = new GoalApiProvider({
      apiKey: 'goal-key',
      maxRetries: 2,
      redisClient: null,
      sleepFn: async () => {},
      fetchFn: async () => {
        calls++;
        return createJsonResponse(
          {
            success: false,
            message: 'Route not found',
            code: 'ROUTE_NOT_FOUND',
            category: 'routing',
            details: { path: '/v1/fixtures/live' },
            correlationId: 'corr-404',
            timestamp: '2026-12-30T12:00:00Z',
          },
          404,
        );
      },
    });

    await assert.rejects(
      () => provider.fetchLiveMatches(),
      (err: unknown) => {
        const msg = (err as Error).message;
        assert.match(msg, /HTTP 404/);
        assert.match(msg, /ROUTE_NOT_FOUND/);
        assert.match(msg, /Route not found/);
        assert.match(msg, /corr-404/);
        return true;
      },
    );
    assert.equal(calls, 1);

    const health = await provider.healthCheck();
    assert.equal(health.isHealthy, false);
    assert.equal(calls, 2);
  });

  it('treats HTTP 200 { success: false } envelopes as errors, skips caching, falls back to stale, and exhausts quota', async () => {
    let now = 1_700_000_000_000;
    let call = 0;

    const coldProvider = new GoalApiProvider({
      apiKey: 'goal-key',
      competitionIds: ['PL'],
      maxRetries: 0,
      redisClient: null,
      nowFn: () => now,
      fetchFn: async () => {
        call++;
        return createJsonResponse({
          success: false,
          message: 'Daily quota reached',
          code: 'QUOTA_EXCEEDED',
          category: 'rate_limit',
          details: null,
          correlationId: 'corr-200',
          timestamp: '2026-12-30T12:00:00Z',
        });
      },
    });

    await assert.rejects(
      () => coldProvider.fetchLiveMatches(),
      /QUOTA_EXCEEDED.*Daily quota reached.*corr-200/,
    );
    assert.equal(call, 1);

    // Rate limiter must be marked exhausted by quota/rate/limit message
    const healthAfterQuota = await coldProvider.healthCheck();
    assert.equal(healthAfterQuota.isHealthy, false);
    assert.equal(healthAfterQuota.rateLimitRemaining, 0);
    assert.equal(call, 1);

    // Warm cache falls back to stale instead of caching { success: false } as empty data
    let warmCall = 0;
    const warmProvider = new GoalApiProvider({
      apiKey: 'goal-key',
      competitionIds: ['PL'],
      maxRetries: 0,
      redisClient: null,
      nowFn: () => now,
      cacheTtlSeconds: { live: 5, staleFallback: 3600 },
      fetchFn: async () => {
        warmCall++;
        if (warmCall === 1) {
          return createJsonResponse({
            success: true,
            data: [createSampleGoalApiMatch({ id: 'ok-1' })],
          });
        }
        return createJsonResponse({
          success: false,
          message: 'Temporary failure',
          code: 'UPSTREAM_ERR',
          category: 'server',
          details: null,
          correlationId: 'corr-warm',
          timestamp: '2026-12-30T12:00:00Z',
        });
      },
    });

    const initial = await warmProvider.fetchLiveMatches();
    assert.equal(initial.length, 1);
    assert.equal(initial[0]?.providerId, 'ok-1');

    now += 10_000;
    const stale = await warmProvider.fetchLiveMatches();
    assert.equal(stale.length, 1);
    assert.equal(stale[0]?.providerId, 'ok-1');
    assert.equal(warmCall, 2);
  });

  it('handles non-JSON HTML error bodies cleanly without crashing and accepts { success: true, data }', async () => {
    let calls = 0;
    const htmlProvider = new GoalApiProvider({
      apiKey: 'goal-key',
      maxRetries: 0,
      redisClient: null,
      fetchFn: async () => {
        calls++;
        const status = calls === 1 ? 404 : 500;
        return new Response('<html><body>Error</body></html>', {
          status,
          headers: { 'content-type': 'text/html' },
        });
      },
    });

    await assert.rejects(() => htmlProvider.fetchLiveMatches(), /HTTP 404 from \/fixtures\/live$/);
    await assert.rejects(() => htmlProvider.fetchLiveMatches(), /HTTP 500 from \/fixtures\/live$/);

    const okProvider = new GoalApiProvider({
      apiKey: 'goal-key',
      competitionIds: ['PL'],
      redisClient: null,
      fetchFn: async () =>
        createJsonResponse({
          success: true,
          data: [createSampleGoalApiMatch({ id: 'succ-1' })],
        }),
    });
    const matches = await okProvider.fetchLiveMatches();
    assert.equal(matches.length, 1);
    assert.equal(matches[0]?.providerId, 'succ-1');
  });

  it('defaults filterCompetitions to false so all GOAL API leagues are ingested unless opted in', async () => {
    const payload = {
      success: true,
      data: [
        createSampleGoalApiMatch({
          id: 'g-pl',
          competition: { id: 'comp-pl', code: 'PL', name: 'Premier League' },
        }),
        createSampleGoalApiMatch({
          id: 'g-seg',
          competition: { id: 'comp-pt2', code: 'PT2', name: 'Segunda Liga' },
        }),
      ],
    };

    const unfiltered = new GoalApiProvider({
      apiKey: 'goal-key',
      competitionIds: ['PL'],
      redisClient: null,
      fetchFn: async () => createJsonResponse(payload),
    });
    const allMatches = await unfiltered.fetchLiveMatches();
    assert.equal(allMatches.length, 2, 'default filterCompetitions=false must keep all competitions');

    const filtered = new GoalApiProvider({
      apiKey: 'goal-key',
      competitionIds: ['PL'],
      filterCompetitions: true,
      redisClient: null,
      fetchFn: async () => createJsonResponse(payload),
    });
    const onlyPl = await filtered.fetchLiveMatches();
    assert.equal(onlyPl.length, 1);
    assert.equal(onlyPl[0]?.providerId, 'g-pl');
  });
});

describe('createDataProvider env-var gating & defaults', () => {
  it('defaults to MockDataProvider when no API keys are set', () => {
    const provider = createDataProvider({});
    assert.equal(provider.name, 'mock');
    assert.equal(provider instanceof FallbackDataProvider, false);
  });

  it('selects ApiFootballProvider directly (no mock fallback) when only API_FOOTBALL_KEY is set', () => {
    const provider = createDataProvider({ API_FOOTBALL_KEY: 'af-key' });
    assert.equal(provider.name, 'api-football');
    assert.equal(provider instanceof FallbackDataProvider, false);

    const withMock = createDataProvider({
      API_FOOTBALL_KEY: 'af-key',
      DATA_PROVIDER_FALLBACK_MOCK: 'true',
    });
    assert.equal(withMock.name, 'api-football');
    assert.equal(withMock instanceof FallbackDataProvider, true);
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
    const defaultDirect = createDataProvider({
      DATA_PROVIDER: 'goal-api',
      GOAL_API_ENABLED: 'true',
      GOAL_API_KEY: 'goal-key',
    });
    assert.equal(defaultDirect.name, 'goal-api');
    assert.equal(defaultDirect instanceof GoalApiProvider, true);

    const explicitNoFallback = createDataProvider({
      DATA_PROVIDER: 'goal-api',
      GOAL_API_ENABLED: 'true',
      GOAL_API_KEY: 'goal-key',
      DATA_PROVIDER_FALLBACK_MOCK: 'false',
    });
    assert.equal(explicitNoFallback.name, 'goal-api');
    assert.equal(explicitNoFallback instanceof GoalApiProvider, true);

    const wrapped = createDataProvider({
      DATA_PROVIDER: 'goal-api',
      GOAL_API_ENABLED: 'true',
      GOAL_API_KEY: 'goal-key',
      DATA_PROVIDER_FALLBACK_MOCK: 'true',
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
    assert.equal(provider instanceof FallbackDataProvider, false);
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
    assert.deepEqual((provider as FallbackDataProvider).getProviderNames(), [
      'api-football',
      'goal-api',
    ]);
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
