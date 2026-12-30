// ═══════════════════════════════════════════════════════════════
// FootStats — API Gateway Configuration
// ═══════════════════════════════════════════════════════════════

import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const configDir = dirname(fileURLToPath(import.meta.url));
const rootEnvPath = resolve(configDir, '../../../.env');
const cwdEnvPath = resolve(process.cwd(), '.env');

if (existsSync(rootEnvPath)) {
  dotenv.config({ path: rootEnvPath });
} else if (existsSync(cwdEnvPath)) {
  dotenv.config({ path: cwdEnvPath });
} else {
  dotenv.config();
}

export const config = {
  server: {
    port: parseInt(process.env['PORT'] ?? '4000', 10),
    host: process.env['HOST'] ?? '0.0.0.0',
    logLevel: (process.env['LOG_LEVEL'] ?? 'info') as 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace',
  },

  cors: {
    origin: process.env['CORS_ORIGIN'] ?? 'http://localhost:3000',
  },

  redis: {
    host: process.env['REDIS_HOST'] ?? 'localhost',
    port: parseInt(process.env['REDIS_PORT'] ?? '6379', 10),
    password: process.env['REDIS_PASSWORD'] || undefined,
  },

  kafka: {
    brokers: (process.env['KAFKA_BROKERS'] ?? 'localhost:9092').split(','),
    clientId: 'footstats-api-gateway',
    consumerGroupId: 'footstats-api-consumers',
  },

  database: {
    host: process.env['DATABASE_HOST'] ?? 'localhost',
    port: parseInt(process.env['DATABASE_PORT'] ?? '5432', 10),
    database: process.env['DATABASE_NAME'] ?? 'footstats',
    user: process.env['DATABASE_USER'] ?? 'footstats',
    password: process.env['DATABASE_PASSWORD'] ?? 'footstats_dev',
  },

  meilisearch: {
    host: process.env['MEILISEARCH_HOST'] ?? 'http://localhost:7700',
    apiKey: process.env['MEILISEARCH_API_KEY'] ?? 'footstats_master_key',
  },

  providers: {
    dataProvider: (process.env['DATA_PROVIDER'] ?? 'auto').trim() || 'auto',
    dataProviderFallbackMock:
      (process.env['DATA_PROVIDER_FALLBACK_MOCK'] ?? '').trim().toLowerCase() === 'true',
    apiFootballKey: (process.env['API_FOOTBALL_KEY'] ?? '').trim(),
    goalApiEnabled: (process.env['GOAL_API_ENABLED'] ?? 'false').trim().toLowerCase() === 'true',
    goalApiFilterCompetitions:
      (process.env['GOAL_API_FILTER_COMPETITIONS'] ?? 'false').trim().toLowerCase() === 'true',
    goalApiKey: (process.env['GOAL_API_KEY'] ?? '').trim(),
    goalApiBaseUrl: (process.env['GOAL_API_BASE_URL'] ?? 'https://api.goal-api.com/v1').trim() || 'https://api.goal-api.com/v1',
    sportmonksApiKey: (process.env['SPORTMONKS_API_KEY'] ?? '').trim(),
    footballDataOrgKey: (process.env['FOOTBALL_DATA_ORG_KEY'] ?? '').trim(),
    guardianApiKey: (process.env['GUARDIAN_API_KEY'] ?? '').trim(),
    theOddsApiKey: (process.env['THE_ODDS_API_KEY'] ?? '').trim(),
    theSportsDbApiKey: (process.env['THESPORTSDB_API_KEY'] ?? '123').trim() || '123',
  },

  webPush: {
    enabled: (process.env['WEB_PUSH_ENABLED'] ?? 'false').trim().toLowerCase() === 'true',
    vapidPublicKey: (process.env['VAPID_PUBLIC_KEY'] ?? '').trim(),
    vapidPrivateKey: (process.env['VAPID_PRIVATE_KEY'] ?? '').trim(),
    vapidSubject: (process.env['VAPID_SUBJECT'] ?? 'mailto:your_email@example.com').trim(),
  },

  cache: {
    // Default TTL in seconds for various cache layers
    liveMatch: 5,
    finishedMatch: 300,
    standings: 30,
    competitions: 86400,
    teamProfile: 3600,
    playerProfile: 3600,
    search: 30,
    news: 120,
    predictions: 600,
  },
} as const;

export type AppConfig = typeof config;
