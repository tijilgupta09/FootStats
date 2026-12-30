// ═══════════════════════════════════════════════════════════════
// FootStats — Fixture Sync Worker (BullMQ)
// ═══════════════════════════════════════════════════════════════
//
// Periodically fetches upcoming fixtures from the data provider
// and upserts them into the matches table. Runs every 5 minutes
// for the next 7 days window. Also resolves entity aliases for
// provider → internal team/competition ID mapping.
//

import { Worker, Queue, type Job } from 'bullmq';
import { config } from '../config';
import { QueueNames } from '@footstats/shared-types';
import type { DataProvider, RawFixture } from './provider.interface';
import { transaction } from '@footstats/db';
import {
  findOrCreateCompetition,
  findOrCreateSeason,
  findOrCreateTeam,
  type TxClient,
} from './consumers';

const FINISHED_STATUSES = new Set(['FT', 'AET', 'AP']);

function resolveFixtureSyncIntervalMs(
  providerName: string,
  env: NodeJS.ProcessEnv = process.env,
): number {
  const raw = env['FIXTURE_SYNC_INTERVAL_MS'];
  if (raw && raw.trim()) {
    const parsed = Number.parseInt(raw.trim(), 10);
    if (Number.isFinite(parsed) && parsed >= 10_000) {
      return parsed;
    }
  }
  return providerName.trim().toLowerCase() === 'mock' ? 300_000 : 1_800_000;
}

/**
 * Start the fixture sync worker.
 * Immediately syncs Yesterday, Today, and Tomorrow (UTC) on startup, then repeats
 * on a quota-safe interval.
 */
export async function startFixtureSyncWorker(
  provider: DataProvider,
): Promise<{ worker: Worker; queue: Queue; syncIntervalMs: number }> {
  const syncIntervalMs = resolveFixtureSyncIntervalMs(provider.name);
  const connection = {
    host: config.redis.host,
    port: config.redis.port,
    password: config.redis.password,
  };

  const queue = new Queue(QueueNames.FIXTURE_SYNC, { connection });

  // Clean existing repeatable jobs
  const existing = await queue.getRepeatableJobs();
  for (const job of existing) {
    await queue.removeRepeatableByKey(job.key);
  }

  // Schedule repeatable job
  await queue.add(
    'sync-fixtures',
    { providerName: provider.name },
    {
      repeat: { every: syncIntervalMs },
      removeOnComplete: { count: 5 },
      removeOnFail: { count: 20 },
    },
  );

  // Trigger immediately on startup for Yesterday, Today, and Tomorrow (UTC)
  await queue.add(
    'sync-fixtures-initial',
    { providerName: provider.name, initial: true },
    {
      priority: 1,
      removeOnComplete: { count: 1 },
      removeOnFail: { count: 5 },
    },
  );

  const worker = new Worker(
    QueueNames.FIXTURE_SYNC,
    async (job: Job) => {
      return await processFixtureSync(job, provider);
    },
    {
      connection,
      concurrency: 1,
    },
  );

  worker.on('completed', (job) => {
    const rv = job.returnvalue as
      | {
          fetchedCount: number;
          persistedCount: number;
          skippedCount: number;
          skipReasons?: Record<string, number>;
        }
      | null;
    if (rv) {
      const reasons =
        rv.skipReasons && Object.keys(rv.skipReasons).length > 0
          ? ` skipReasons=${JSON.stringify(rv.skipReasons)}`
          : '';
      console.log(
        `[FixtureSync] ✓ Synced fetchedCount=${rv.fetchedCount} persistedCount=${rv.persistedCount} skippedCount=${rv.skippedCount}${reasons}`,
      );
    }
  });

  worker.on('failed', (job, err) => {
    console.error(`[FixtureSync] ✗ Sync #${job?.id} failed:`, err.message);
  });

  return { worker, queue, syncIntervalMs };
}

/**
 * Core fixture sync handler.
 * 1. Build UTC window (Yesterday -> Today -> Tomorrow)
 * 2. Fetch fixtures from provider
 * 3. Resolve or auto-provision competition, season, and teams
 * 4. Upsert into matches table with status/scores
 */
async function processFixtureSync(
  _job: Job,
  provider: DataProvider,
): Promise<{
  fetchedCount: number;
  persistedCount: number;
  skippedCount: number;
  skipReasons: Record<string, number>;
}> {
  const now = new Date();
  const yesterday = new Date(now.getTime() - 86_400_000);
  const tomorrow = new Date(now.getTime() + 86_400_000);
  const from = yesterday.toISOString().slice(0, 10);
  const to = tomorrow.toISOString().slice(0, 10);

  // 1. Fetch fixtures from provider
  const fixtures = await provider.fetchFixtures(from, to);

  let persistedCount = 0;
  let skippedCount = 0;
  const skipReasons: Record<string, number> = {};

  // 2. Process each fixture
  for (const fixture of fixtures) {
    try {
      const result = await upsertFixture(fixture, provider.name);
      if (result.persisted) {
        persistedCount++;
      } else {
        skippedCount++;
        const reason = result.reason ?? 'unknown';
        skipReasons[reason] = (skipReasons[reason] ?? 0) + 1;
      }
    } catch (err) {
      skippedCount++;
      const reason = `error:${(err as Error).message.slice(0, 60)}`;
      skipReasons[reason] = (skipReasons[reason] ?? 0) + 1;
      console.warn(
        `[FixtureSync] Failed to upsert fixture ${fixture.providerId}:`,
        (err as Error).message,
      );
    }
  }

  return {
    fetchedCount: fixtures.length,
    persistedCount,
    skippedCount,
    skipReasons,
  };
}

/**
 * Upsert a single fixture into the matches table using idempotent
 * auto-provisioning entity helpers.
 */
async function upsertFixture(
  fixture: RawFixture,
  providerName: string,
): Promise<{ persisted: boolean; reason?: string }> {
  if (!fixture.providerId) {
    return { persisted: false, reason: 'missing_provider_id' };
  }
  if (!fixture.kickoffAt) {
    return { persisted: false, reason: 'missing_kickoff_at' };
  }

  return transaction(async (client: TxClient) => {
    const competitionId = await findOrCreateCompetition(client, {
      providerName,
      externalId: fixture.competitionProvId,
      name: fixture.competitionName,
    });
    if (!competitionId) {
      return {
        persisted: false,
        reason: `missing_competition(${fixture.competitionProvId || fixture.competitionName || 'unknown'})`,
      };
    }

    const seasonId = await findOrCreateSeason(client, competitionId, fixture.kickoffAt);
    const homeTeamId = await findOrCreateTeam(client, {
      providerName,
      externalId: fixture.homeTeamProvId,
      name: fixture.homeTeamName,
    });
    const awayTeamId = await findOrCreateTeam(client, {
      providerName,
      externalId: fixture.awayTeamProvId,
      name: fixture.awayTeamName,
    });

    if (!homeTeamId || !awayTeamId) {
      return {
        persisted: false,
        reason: `missing_team(home=${homeTeamId ? 'ok' : 'missing'},away=${awayTeamId ? 'ok' : 'missing'})`,
      };
    }

    const status = fixture.status ?? 'SCHEDULED';
    const isFinished = FINISHED_STATUSES.has(status);
    const homeScore = fixture.homeScore ?? 0;
    const awayScore = fixture.awayScore ?? 0;

    // Check for existing match by provider ID to avoid duplicates
    const existingRes = await client.query(
      'SELECT id, status FROM matches WHERE provider_ids->>$1 = $2 LIMIT 1',
      [providerName, fixture.providerId],
    );
    const existing = existingRes.rows[0] as { id: string; status: string } | undefined;

    if (existing) {
      const shouldUpdateState =
        fixture.status !== undefined &&
        (!FINISHED_STATUSES.has(existing.status) || isFinished);
      await client.query(
        `UPDATE matches SET
          matchday = COALESCE($1, matchday),
          round_name = COALESCE($2, round_name),
          status = CASE WHEN $3::boolean THEN $4 ELSE status END,
          minute = CASE WHEN $3::boolean THEN COALESCE($5, minute) ELSE minute END,
          added_time = CASE WHEN $3::boolean THEN COALESCE($6, added_time) ELSE added_time END,
          home_score = CASE WHEN $3::boolean THEN $7 ELSE home_score END,
          away_score = CASE WHEN $3::boolean THEN $8 ELSE away_score END,
          home_ht_score = CASE WHEN $3::boolean THEN COALESCE($9, home_ht_score) ELSE home_ht_score END,
          away_ht_score = CASE WHEN $3::boolean THEN COALESCE($10, away_ht_score) ELSE away_ht_score END,
          home_ft_score = CASE WHEN $3::boolean AND $11::boolean THEN $7 ELSE home_ft_score END,
          away_ft_score = CASE WHEN $3::boolean AND $11::boolean THEN $8 ELSE away_ft_score END,
          provider_ids = provider_ids || $12::jsonb,
          updated_at = NOW()
        WHERE id = $13`,
        [
          fixture.matchday,
          fixture.roundName,
          shouldUpdateState,
          status,
          fixture.minute ?? null,
          fixture.addedTime ?? null,
          homeScore,
          awayScore,
          fixture.homeHtScore ?? null,
          fixture.awayHtScore ?? null,
          isFinished,
          JSON.stringify({ [providerName]: fixture.providerId }),
          existing.id,
        ],
      );
      return { persisted: true };
    }

    // Insert new match
    const insertRes = await client.query(
      `INSERT INTO matches (
        competition_id, season_id, home_team_id, away_team_id,
        kickoff_at, status, minute, added_time,
        home_score, away_score, home_ht_score, away_ht_score,
        home_ft_score, away_ft_score,
        matchday, round_name, provider_ids
      ) VALUES (
        $1, $2, $3, $4,
        $5, $6, $7, $8,
        $9, $10, $11, $12,
        $13, $14,
        $15, $16, $17::jsonb
      )
      RETURNING id`,
      [
        competitionId,
        seasonId,
        homeTeamId,
        awayTeamId,
        fixture.kickoffAt,
        status,
        fixture.minute ?? null,
        fixture.addedTime ?? 0,
        homeScore,
        awayScore,
        fixture.homeHtScore ?? null,
        fixture.awayHtScore ?? null,
        isFinished ? homeScore : null,
        isFinished ? awayScore : null,
        fixture.matchday,
        fixture.roundName,
        JSON.stringify({ [providerName]: fixture.providerId }),
      ],
    );

    if (insertRes.rows.length > 0) {
      return { persisted: true };
    }
    return { persisted: false, reason: 'insert_returned_empty' };
  });
}
