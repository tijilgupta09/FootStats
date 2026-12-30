// ═══════════════════════════════════════════════════════════════
// FootStats — Redis Client Factory
// ═══════════════════════════════════════════════════════════════

import Redis from 'ioredis';
import { config } from '../config';

let redisClient: Redis | null = null;
let redisSubscriber: Redis | null = null;

/**
 * Returns a shared Redis client instance for caching & pub/sub publishing.
 * Creates the connection lazily on first call.
 */
export function getRedis(): Redis {
  if (!redisClient) {
    redisClient = new Redis({
      host: config.redis.host,
      port: config.redis.port,
      password: config.redis.password,
      maxRetriesPerRequest: 3,
      retryStrategy(times) {
        const delay = Math.min(times * 200, 5000);
        return delay;
      },
      lazyConnect: false,
    });

    redisClient.on('error', (err) => {
      console.error('[Redis] Client error:', err.message);
    });

    redisClient.on('connect', () => {
      console.log('[Redis] Client connected');
    });
  }
  return redisClient;
}

/**
 * Returns a dedicated subscriber Redis instance.
 * Required because ioredis does not allow mixing sub commands with regular ones.
 */
export function getRedisSubscriber(): Redis {
  if (!redisSubscriber) {
    redisSubscriber = new Redis({
      host: config.redis.host,
      port: config.redis.port,
      password: config.redis.password,
      maxRetriesPerRequest: 3,
      retryStrategy(times) {
        return Math.min(times * 200, 5000);
      },
    });

    redisSubscriber.on('error', (err) => {
      console.error('[Redis] Subscriber error:', err.message);
    });

    redisSubscriber.on('connect', () => {
      console.log('[Redis] Subscriber connected');
    });
  }
  return redisSubscriber;
}

export const DEFAULT_ALERT_DEDUPE_TTL_SECONDS = 60 * 60 * 24;
const MAX_FALLBACK_DEDUPE_ENTRIES = 10_000;
const fallbackDedupeKeys = new Map<string, number>();

export interface IdempotencyRedisClient {
  set(
    key: string,
    value: string,
    expiryMode: 'EX',
    ttlSeconds: number,
    condition: 'NX',
  ): Promise<string | null>;
}

function claimFallbackKey(key: string, ttlSeconds: number): boolean {
  const now = Date.now();
  const existingExpiry = fallbackDedupeKeys.get(key);
  if (existingExpiry !== undefined) {
    if (existingExpiry > now) {
      return false;
    }
    fallbackDedupeKeys.delete(key);
  }

  if (fallbackDedupeKeys.size >= MAX_FALLBACK_DEDUPE_ENTRIES) {
    for (const [entryKey, expiresAt] of fallbackDedupeKeys) {
      if (expiresAt <= now) {
        fallbackDedupeKeys.delete(entryKey);
      }
    }
    while (fallbackDedupeKeys.size >= MAX_FALLBACK_DEDUPE_ENTRIES) {
      const oldestKey = fallbackDedupeKeys.keys().next().value;
      if (oldestKey === undefined) break;
      fallbackDedupeKeys.delete(oldestKey);
    }
  }

  fallbackDedupeKeys.set(key, now + ttlSeconds * 1000);
  return true;
}

/**
 * Atomically claim an idempotency key in Redis using SET NX EX.
 * Returns true if this caller is the first to claim the key, false for duplicates.
 * Falls back to a bounded in-memory TTL map if Redis is unavailable (never throws).
 */
export async function claimIdempotencyKey(
  key: string,
  ttlSeconds = DEFAULT_ALERT_DEDUPE_TTL_SECONDS,
  client?: IdempotencyRedisClient | null,
): Promise<boolean> {
  const clampedTtl = Math.max(1, Math.trunc(ttlSeconds));
  if (client === null) {
    return claimFallbackKey(key, clampedTtl);
  }

  try {
    const redis = client ?? getRedis();
    const result = await redis.set(key, '1', 'EX', clampedTtl, 'NX');
    return result === 'OK';
  } catch (err) {
    console.warn(
      `[Redis] Idempotency check failed for "${key}" — using in-memory fallback:`,
      (err as Error).message,
    );
    return claimFallbackKey(key, clampedTtl);
  }
}

/**
 * Best-effort Redis Pub/Sub publish for alert events (fail-open, never throws).
 */
export async function publishAlertEvent(
  channel: string,
  payload: Record<string, unknown>,
): Promise<void> {
  try {
    await getRedis().publish(channel, JSON.stringify(payload));
  } catch (err) {
    console.warn(
      `[Redis] Failed to publish alert event on "${channel}":`,
      (err as Error).message,
    );
  }
}

/**
 * Graceful shutdown for all Redis connections.
 */
export async function closeRedis(): Promise<void> {
  const promises: Promise<void>[] = [];
  if (redisClient) {
    promises.push(redisClient.quit().then(() => { redisClient = null; }));
  }
  if (redisSubscriber) {
    promises.push(redisSubscriber.quit().then(() => { redisSubscriber = null; }));
  }
  await Promise.all(promises);
  console.log('[Redis] All connections closed');
}
