// ═══════════════════════════════════════════════════════════════
// FootStats — Live Poller Worker (BullMQ)
// ═══════════════════════════════════════════════════════════════
//
// A BullMQ repeatable job that polls the data provider for live
// match updates every 5 seconds. When state changes are detected
// via the diff engine, deltas are published to Kafka for
// downstream consumption (DB writes, Redis pub/sub, ML triggers).
//

import { Worker, Queue, type Job } from 'bullmq';
import { queryOne } from '@footstats/db';
import { config } from '../config';
import { QueueNames, KafkaTopics, RedisChannels, GOAL_EVENTS, CARD_EVENTS } from '@footstats/shared-types';
import type { DataProvider, RawMatchData, RawMatchEvent } from './provider.interface';
import { detectDeltas, updateHotCache, updateLiveMatchSet, type MatchDelta } from './state-diff';
import { publishMessage } from '../infra/kafka';
import { getRedis } from '../infra/redis';
import { upsertLiveMatchDetailed, type MatchStateDeltaPayload } from './consumers';

const DEFAULT_IDLE_INTERVAL_MS = 300_000;
const persistedMatches = new Set<string>();

type PollMode = 'active' | 'pre-kickoff' | 'idle';

function parseIntervalEnv(raw: string | undefined): number | undefined {
  if (!raw || !raw.trim()) return undefined;
  const parsed = Number.parseInt(raw.trim(), 10);
  return Number.isFinite(parsed) && parsed >= 1_000 ? parsed : undefined;
}

export function resolveLivePollIntervalMs(
  providerName: string,
  env: NodeJS.ProcessEnv = process.env,
): number {
  const override = parseIntervalEnv(env['LIVE_POLL_INTERVAL_MS']);
  if (override !== undefined) return override;

  switch (providerName.trim().toLowerCase()) {
    case 'mock':
      return 5_000;
    case 'goal-api':
      return 90_000;
    case 'api-football':
      return 600_000;
    default:
      return 90_000;
  }
}

export function resolveLivePollIdleIntervalMs(
  providerName: string,
  activeIntervalMs: number,
  env: NodeJS.ProcessEnv = process.env,
): number {
  const override = parseIntervalEnv(env['LIVE_POLL_IDLE_INTERVAL_MS']);
  if (override !== undefined) {
    return Math.max(activeIntervalMs, override);
  }
  if (providerName.trim().toLowerCase() === 'mock') {
    return activeIntervalMs;
  }
  return Math.max(activeIntervalMs, DEFAULT_IDLE_INTERVAL_MS);
}

async function hasUpcomingKickoffSoon(): Promise<boolean> {
  try {
    const row = await queryOne<{ id: string }>(
      `SELECT id
       FROM matches
       WHERE status IN ('SCHEDULED', 'TBD', 'WARMUP', 'TOSS')
         AND kickoff_at >= NOW() - INTERVAL '5 minutes'
         AND kickoff_at <= NOW() + INTERVAL '15 minutes'
       LIMIT 1`,
      [],
    );
    return Boolean(row);
  } catch (err) {
    console.warn('[LivePoller] Upcoming kickoff check failed:', (err as Error).message);
    return false;
  }
}

/**
 * Create and start the adaptive live polling worker.
 * Uses self-scheduled BullMQ delayed jobs with provider-aware intervals and idle backoff.
 */
export async function startLivePollerWorker(
  provider: DataProvider,
): Promise<{ worker: Worker; queue: Queue; activeIntervalMs: number; idleIntervalMs: number }> {
  const activeIntervalMs = resolveLivePollIntervalMs(provider.name);
  const idleIntervalMs = resolveLivePollIdleIntervalMs(provider.name, activeIntervalMs);
  let lastMode: PollMode = 'active';

  const connection = {
    host: config.redis.host,
    port: config.redis.port,
    password: config.redis.password,
  };

  const queue = new Queue(QueueNames.LIVE_POLL, { connection });

  // Clean existing repeatable and stale delayed/waiting jobs before starting fresh
  const existing = await queue.getRepeatableJobs();
  for (const job of existing) {
    await queue.removeRepeatableByKey(job.key);
  }
  await queue.drain(true);

  const scheduleNext = async (delayMs: number, mode: PollMode): Promise<void> => {
    if (mode !== lastMode) {
      console.log(
        `[LivePoller] Adaptive mode transition: ${lastMode} -> ${mode} (nextDelayMs=${delayMs})`,
      );
      lastMode = mode;
    }
    await queue.add(
      'poll-live',
      { providerName: provider.name, mode },
      {
        delay: Math.max(0, delayMs),
        removeOnComplete: { count: 10 },
        removeOnFail: { count: 50 },
      },
    );
  };

  // Create the worker that processes adaptive poll jobs
  const worker = new Worker(
    QueueNames.LIVE_POLL,
    async (job: Job) => {
      let nextDelayMs = idleIntervalMs;
      let nextMode: PollMode = 'idle';
      try {
        const result = await processPollJob(job, provider, activeIntervalMs);
        if (result.fetchedCount > 0) {
          nextDelayMs = activeIntervalMs;
          nextMode = 'active';
        } else if (await hasUpcomingKickoffSoon()) {
          nextDelayMs = activeIntervalMs;
          nextMode = 'pre-kickoff';
        } else {
          nextDelayMs = idleIntervalMs;
          nextMode = 'idle';
        }
        return result;
      } finally {
        await scheduleNext(nextDelayMs, nextMode).catch((err) => {
          console.error('[LivePoller] Failed to schedule next poll job:', (err as Error).message);
        });
      }
    },
    {
      connection,
      concurrency: 1,
    },
  );

  worker.on('completed', (job) => {
    const rv = job?.returnvalue as
      | {
          fetchedCount?: number;
          deltaCount?: number;
          persistedCount?: number;
          skippedCount?: number;
          skipReasons?: Record<string, number>;
        }
      | undefined;
    if (rv) {
      const reasons =
        rv.skipReasons && Object.keys(rv.skipReasons).length > 0
          ? ` skipReasons=${JSON.stringify(rv.skipReasons)}`
          : '';
      console.log(
        `[LivePoller] Poll #${job?.id}: fetchedCount=${rv.fetchedCount ?? 0} deltaCount=${rv.deltaCount ?? 0} persistedCount=${rv.persistedCount ?? 0} skippedCount=${rv.skippedCount ?? 0}${reasons}`,
      );
    }
  });

  worker.on('failed', (job, err) => {
    console.error(`[LivePoller] ✗ Poll #${job?.id} failed:`, err.message);
  });

  await scheduleNext(0, 'active');

  console.log(
    `[LivePoller] Worker started (provider: ${provider.name}, activeIntervalMs: ${activeIntervalMs}, idleIntervalMs: ${idleIntervalMs})`,
  );
  return { worker, queue, activeIntervalMs, idleIntervalMs };
}

/**
 * Core poll job handler.
 * 1. Fetch live matches from provider
 * 2. Run state diffing
 * 3. Publish deltas to Kafka & persist unseen matches
 * 4. Update Redis hot cache + live match set
 */
async function processPollJob(
  _job: Job,
  provider: DataProvider,
  activeIntervalMs: number,
): Promise<{
  fetchedCount: number;
  deltaCount: number;
  persistedCount: number;
  skippedCount: number;
  skipReasons: Record<string, number>;
}> {
  const startTime = Date.now();

  // 1. Fetch live matches from provider
  let matches: RawMatchData[];
  try {
    matches = await provider.fetchLiveMatches();
  } catch (err) {
    console.error(`[LivePoller] Provider ${provider.name} fetch failed:`, err);
    const redis = getRedis();
    await redis.set(
      `provider:health:${provider.name}`,
      JSON.stringify({ healthy: false, error: (err as Error).message, at: new Date().toISOString() }),
      'EX',
      60,
    );
    throw err;
  }

  // 2. Detect state changes via hash diffing
  const deltas = await detectDeltas(matches);
  let persistedCount = 0;
  let skippedCount = 0;
  const skipReasons: Record<string, number> = {};

  // 3. Process each delta
  for (const delta of deltas) {
    const outcome = await processDelta(delta);
    if (outcome.persisted) {
      persistedCount++;
    } else if (outcome.skipReason) {
      skippedCount++;
      skipReasons[outcome.skipReason] = (skipReasons[outcome.skipReason] ?? 0) + 1;
    }
  }

  // 4. Update the live match set in Redis (exclude finished matches)
  const liveIds = matches
    .filter((m) => !['FT', 'AET', 'AP'].includes(m.status))
    .map((m) => m.providerId);
  await updateLiveMatchSet(liveIds);

  // 5. Update hot cache for ALL live matches (even unchanged ones)
  for (const match of matches) {
    await updateHotCache(match.providerId, match, 30);
  }

  const elapsed = Date.now() - startTime;
  if (elapsed > activeIntervalMs * 0.8) {
    console.warn(`[LivePoller] Poll took ${elapsed}ms — approaching active interval of ${activeIntervalMs}ms`);
  }

  return {
    fetchedCount: matches.length,
    deltaCount: deltas.length,
    persistedCount,
    skippedCount,
    skipReasons,
  };
}

/**
 * Process a single match delta:
 * - Publish raw telemetry to Kafka
 * - Persist unseen live matches synchronously before events/ML triggers fire
 * - Publish state delta, events, and ML triggers to Kafka
 * - Publish to Redis pub/sub for WebSocket bridge
 */
async function processDelta(
  delta: MatchDelta,
): Promise<{ persisted: boolean; skipReason?: string }> {
  const { matchData, matchProviderId, isNewMatch } = delta;
  let persisted = false;
  let skipReason: string | undefined;

  // ─── Kafka: Raw Telemetry ─────────────────────────────────
  await publishMessage(
    KafkaTopics.RAW_TELEMETRY,
    {
      providerId: matchProviderId,
      timestamp: new Date().toISOString(),
      data: matchData,
    },
    matchProviderId,
  );

  const stateDeltaPayload: MatchStateDeltaPayload = {
    matchProviderId,
    providerName: matchData.providerName,
    isNewMatch,
    status: matchData.status,
    minute: matchData.minute,
    addedTime: matchData.addedTime,
    homeScore: matchData.homeScore,
    awayScore: matchData.awayScore,
    homeHtScore: matchData.homeHtScore,
    awayHtScore: matchData.awayHtScore,
    stats: (matchData.stats as unknown as Record<string, unknown>) ?? null,
    lineups: (matchData.lineups as unknown as Record<string, unknown>) ?? null,
    competitionProvId: matchData.competitionProvId,
    competitionName: matchData.competitionName,
    homeTeamProvId: matchData.homeTeamProvId,
    homeTeamName: matchData.homeTeamName,
    awayTeamProvId: matchData.awayTeamProvId,
    awayTeamName: matchData.awayTeamName,
    kickoffAt: matchData.kickoffAt,
    timestamp: new Date().toISOString(),
  };

  // Ensure new live matches are persisted in PostgreSQL before events/ML triggers fire
  if (isNewMatch || !persistedMatches.has(matchProviderId)) {
    try {
      const result = await upsertLiveMatchDetailed(stateDeltaPayload);
      if (result.id) {
        persistedMatches.add(matchProviderId);
        persisted = true;
      } else {
        skipReason = result.skipReason ?? 'upsert_returned_null';
      }
    } catch (err) {
      skipReason = `db_error:${(err as Error).message.slice(0, 60)}`;
      console.error(`[LivePoller] Failed to upsert live match ${matchProviderId}:`, err);
    }
  } else {
    persisted = true;
  }

  if (['FT', 'AET', 'AP'].includes(matchData.status)) {
    persistedMatches.delete(matchProviderId);
  }

  // ─── Kafka: Match State Delta ─────────────────────────────
  await publishMessage(
    KafkaTopics.MATCH_STATE_DELTA,
    stateDeltaPayload,
    matchProviderId,
  );

  // ─── Kafka: Individual Events ─────────────────────────────
  if (matchData.events && matchData.events.length > 0) {
    for (const event of matchData.events) {
      await publishMessage(
        KafkaTopics.MATCH_EVENTS,
        {
          matchProviderId,
          providerName: matchData.providerName,
          event,
          timestamp: new Date().toISOString(),
        },
        matchProviderId,
      );
    }
  }

  // ─── Kafka: ML Inference Trigger ──────────────────────────
  const hasStateAlteringEvent = matchData.events?.some(
    (e) => GOAL_EVENTS.has(e.eventType as any) || CARD_EVENTS.has(e.eventType as any),
  );

  if (hasStateAlteringEvent || isNewMatch) {
    await publishMessage(
      KafkaTopics.ML_INFERENCE_TRIGGER,
      {
        matchProviderId,
        minute: matchData.minute,
        homeScore: matchData.homeScore,
        awayScore: matchData.awayScore,
        stats: matchData.stats,
        triggerReason: isNewMatch ? 'NEW_MATCH' : 'STATE_CHANGE',
        timestamp: new Date().toISOString(),
      },
      matchProviderId,
    );
  }

  // ─── Redis Pub/Sub: Dashboard ─────────────────────────────
  const redis = getRedis();

  const dashboardPayload = buildDashboardPayload(matchData);
  await redis.publish(RedisChannels.DASHBOARD, JSON.stringify(dashboardPayload));

  // ─── Redis Pub/Sub: Match Detail ──────────────────────────
  const matchDetailPayload = {
    matchProviderId,
    status: matchData.status,
    minute: matchData.minute,
    addedTime: matchData.addedTime,
    homeScore: matchData.homeScore,
    awayScore: matchData.awayScore,
    stats: matchData.stats ?? null,
    events: matchData.events ?? [],
    lineups: matchData.lineups ?? null,
    timestamp: new Date().toISOString(),
  };
  await redis.publish(
    RedisChannels.matchDetail(matchProviderId),
    JSON.stringify(matchDetailPayload),
  );

  // ─── Flash Banner for Goals/Red Cards ─────────────────────
  const flashEvent = matchData.events?.find(
    (e) => GOAL_EVENTS.has(e.eventType as any) || e.eventType === 'RED_CARD',
  );

  if (flashEvent) {
    const flashPayload = buildFlashPayload(matchData, flashEvent);
    await redis.publish(
      RedisChannels.matchDetail(matchProviderId),
      JSON.stringify(flashPayload),
    );
  }

  return { persisted, skipReason };
}

/**
 * Build the dashboard delta payload for the global ticker.
 */
function buildDashboardPayload(match: RawMatchData): Record<string, unknown> {
  const goalEvent = match.events?.find(
    (e) => GOAL_EVENTS.has(e.eventType as any),
  );

  return {
    type: goalEvent ? 'EVENT_FLASH' : 'SCORE_UPDATE',
    matchId: match.providerId,
    data: {
      homeScore: match.homeScore,
      awayScore: match.awayScore,
      status: match.status,
      minute: match.minute,
      addedTime: match.addedTime,
      homeTeamName: match.homeTeamName,
      awayTeamName: match.awayTeamName,
      competitionName: match.competitionName,
      ...(goalEvent ? {
        flash: {
          type: goalEvent.eventType === 'RED_CARD' ? 'RED_CARD' : 'GOAL',
          teamSide: goalEvent.teamSide,
          playerName: goalEvent.playerName,
          message: `${goalEvent.playerName ?? 'Goal'} ${goalEvent.minute}'`,
          ttl: 8000,
        },
      } : {}),
    },
    version: Date.now(),
    timestamp: new Date().toISOString(),
  };
}

/**
 * Build a flash banner payload for dramatic events.
 */
function buildFlashPayload(
  match: RawMatchData,
  event: RawMatchEvent,
): Record<string, unknown> {
  const isGoal = GOAL_EVENTS.has(event.eventType as any);
  return {
    flashType: isGoal ? 'GOAL' : 'RED_CARD',
    matchId: match.providerId,
    teamSide: event.teamSide,
    playerName: event.playerName,
    message: isGoal
      ? `⚽ GOAL! ${event.playerName ?? ''} ${event.minute}'`
      : `🟥 RED CARD! ${event.playerName ?? ''} ${event.minute}'`,
    ttl: isGoal ? 8000 : 5000,
    homeTeam: match.homeTeamName,
    awayTeam: match.awayTeamName,
    homeScore: match.homeScore,
    awayScore: match.awayScore,
    competition: match.competitionName,
  };
}
