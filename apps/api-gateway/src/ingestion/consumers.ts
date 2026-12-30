// ═══════════════════════════════════════════════════════════════
// FootStats — Kafka Consumers (Delta → DB + Redis)
// ═══════════════════════════════════════════════════════════════
//
// Consume events from Kafka topics and persist to PostgreSQL.
// Also handles standings updates and ML inference results.
//

import crypto from 'node:crypto';
import { createConsumer } from '../infra/kafka';
import {
  claimIdempotencyKey,
  DEFAULT_ALERT_DEDUPE_TTL_SECONDS,
  publishAlertEvent,
  type IdempotencyRedisClient,
} from '../infra/redis';
import { KafkaTopics } from '@footstats/shared-types';
import { query, queryOne, transaction } from '@footstats/db';
import type { EachMessagePayload } from 'kafkajs';

const CONSUMER_GROUP = 'footstats-db-writers';
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const GOAL_ALERT_EVENT_TYPES = new Set(['GOAL', 'PENALTY_GOAL', 'OWN_GOAL']);
const RED_CARD_ALERT_EVENT_TYPES = new Set(['RED_CARD', 'SECOND_YELLOW', 'VAR_RED_CARD']);
const FINISHED_STATUSES = new Set(['FT', 'AET', 'AP']);
const DEFAULT_WEB_PUSH_TIMEOUT_MS = 5_000;
const MIN_WEB_PUSH_TIMEOUT_MS = 500;
const MAX_WEB_PUSH_TIMEOUT_MS = 10_000;

export type MatchAlertType = 'GOAL' | 'RED_CARD' | 'LINEUP' | 'FT';

export interface MatchAlertPayload {
  alertType: MatchAlertType;
  dedupeKey: string;
  matchId: string;
  title: string;
  body: string;
  data: Record<string, unknown>;
  timestamp: string;
}

export interface VapidConfig {
  subject: string;
  publicKey: string;
  privateKey: string;
  timeoutMs: number;
}

export interface WebPushSubscriptionRecord {
  endpoint: string;
  p256dh?: string | null;
  auth?: string | null;
  matchId?: string | null;
  teamId?: string | null;
  competitionId?: string | null;
  alertTypes?: string[] | null;
}

export type WebPushSender = (
  subscription: WebPushSubscriptionRecord,
  alert: MatchAlertPayload,
  vapid: VapidConfig,
) => Promise<void>;

export type AlertSubscriptionLoader = (
  alert: MatchAlertPayload,
) => Promise<WebPushSubscriptionRecord[]>;

let customWebPushSender: WebPushSender | null = null;
let customSubscriptionLoader: AlertSubscriptionLoader | null = null;

export function setWebPushSender(sender: WebPushSender | null): void {
  customWebPushSender = sender;
}

export function setAlertSubscriptionLoader(loader: AlertSubscriptionLoader | null): void {
  customSubscriptionLoader = loader;
}

export function getVapidConfig(env: NodeJS.ProcessEnv = process.env): VapidConfig | null {
  const enabled = (env['WEB_PUSH_ENABLED'] ?? '').trim().toLowerCase() === 'true';
  if (!enabled) return null;

  const publicKey = (env['VAPID_PUBLIC_KEY'] ?? '').trim();
  const privateKey = (env['VAPID_PRIVATE_KEY'] ?? '').trim();
  const subject = (env['VAPID_SUBJECT'] ?? '').trim();
  if (!publicKey || !privateKey || !subject) return null;
  if (!subject.startsWith('mailto:') && !subject.startsWith('https://')) return null;

  const rawTimeout = env['WEB_PUSH_TIMEOUT_MS'];
  const parsedTimeout = rawTimeout ? Number.parseInt(rawTimeout, 10) : Number.NaN;
  const timeoutMs = Number.isFinite(parsedTimeout)
    ? Math.max(MIN_WEB_PUSH_TIMEOUT_MS, Math.min(MAX_WEB_PUSH_TIMEOUT_MS, parsedTimeout))
    : DEFAULT_WEB_PUSH_TIMEOUT_MS;

  return { subject, publicKey, privateKey, timeoutMs };
}

export function buildAlertDedupeKey(
  alertType: MatchAlertType,
  matchId: string,
  discriminator?: string,
): string {
  const suffix = discriminator
    ? discriminator
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, 64)
    : '';
  return `alert:dedupe:${alertType.toLowerCase()}:${matchId}${suffix ? `:${suffix}` : ''}`;
}

function toBase64Url(input: Buffer | string): string {
  return Buffer.from(input)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function createVapidJwt(endpoint: string, vapid: VapidConfig): string {
  const origin = new URL(endpoint).origin;
  const header = toBase64Url(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const exp = Math.floor(Date.now() / 1000) + 12 * 60 * 60;
  const payload = toBase64Url(JSON.stringify({ aud: origin, exp, sub: vapid.subject }));
  const unsignedToken = `${header}.${payload}`;

  let keyObject: crypto.KeyObject;
  if (vapid.privateKey.includes('BEGIN')) {
    keyObject = crypto.createPrivateKey(vapid.privateKey);
  } else {
    const pubBytes = Buffer.from(vapid.publicKey, 'base64url');
    if (pubBytes.length !== 65 || pubBytes[0] !== 0x04) {
      throw new Error('VAPID_PUBLIC_KEY must be an uncompressed 65-byte P-256 base64url key');
    }
    keyObject = crypto.createPrivateKey({
      key: {
        kty: 'EC',
        crv: 'P-256',
        x: toBase64Url(pubBytes.subarray(1, 33)),
        y: toBase64Url(pubBytes.subarray(33, 65)),
        d: vapid.privateKey,
      },
      format: 'jwk',
    });
  }

  const signature = crypto.sign('sha256', Buffer.from(unsignedToken), {
    key: keyObject,
    dsaEncoding: 'ieee-p1363',
  });
  return `${unsignedToken}.${toBase64Url(signature)}`;
}

async function defaultSendWebPush(
  subscription: WebPushSubscriptionRecord,
  alert: MatchAlertPayload,
  vapid: VapidConfig,
): Promise<void> {
  const endpoint = subscription.endpoint.trim();
  if (!endpoint) return;

  const controller = new AbortController();
  const timeoutHandle = setTimeout(() => controller.abort(), vapid.timeoutMs);

  try {
    const jwt = createVapidJwt(endpoint, vapid);
    const topic = alert.dedupeKey.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 32);
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `vapid t=${jwt}, k=${vapid.publicKey}`,
        TTL: '300',
        Urgency: 'high',
        Topic: topic,
      },
      signal: controller.signal,
    });

    if (response.status === 404 || response.status === 410) {
      return;
    }
    if (!response.ok) {
      console.warn(`[WebPush] Push endpoint returned HTTP ${response.status} for ${alert.alertType}`);
    }
  } catch (err) {
    console.warn(`[WebPush] Delivery failed for ${alert.alertType}:`, (err as Error).message);
  } finally {
    clearTimeout(timeoutHandle);
  }
}

function asStringArray(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  const out = value
    .map((entry) => (typeof entry === 'string' ? entry.trim().toUpperCase() : ''))
    .filter((entry) => entry.length > 0);
  return out.length > 0 ? out : null;
}

async function defaultLoadMatchingSubscriptions(
  alert: MatchAlertPayload,
): Promise<WebPushSubscriptionRecord[]> {
  try {
    const rows = await query<{ row: Record<string, unknown> }>(
      `SELECT to_jsonb(ns) AS row FROM notification_subscriptions ns LIMIT 200`,
    );

    const homeTeamId = typeof alert.data['homeTeamId'] === 'string' ? alert.data['homeTeamId'] : null;
    const awayTeamId = typeof alert.data['awayTeamId'] === 'string' ? alert.data['awayTeamId'] : null;
    const competitionId =
      typeof alert.data['competitionId'] === 'string' ? alert.data['competitionId'] : null;

    const matched: WebPushSubscriptionRecord[] = [];
    for (const entry of rows) {
      const row = entry.row;
      if (!row || typeof row !== 'object') continue;
      if (row['enabled'] === false || row['is_active'] === false) continue;

      const nestedSub =
        row['subscription'] && typeof row['subscription'] === 'object'
          ? (row['subscription'] as Record<string, unknown>)
          : null;
      const nestedKeys =
        nestedSub?.['keys'] && typeof nestedSub['keys'] === 'object'
          ? (nestedSub['keys'] as Record<string, unknown>)
          : null;

      const endpoint =
        typeof row['endpoint'] === 'string'
          ? row['endpoint'].trim()
          : typeof nestedSub?.['endpoint'] === 'string'
            ? nestedSub['endpoint'].trim()
            : '';
      if (!endpoint) continue;

      const subMatchId = typeof row['match_id'] === 'string' ? row['match_id'] : null;
      const subTeamId = typeof row['team_id'] === 'string' ? row['team_id'] : null;
      const subCompId =
        typeof row['competition_id'] === 'string' ? row['competition_id'] : null;
      const subAlertTypes = asStringArray(row['alert_types'] ?? row['events']);

      if (subAlertTypes && !subAlertTypes.includes(alert.alertType)) {
        continue;
      }

      const isScoped = Boolean(subMatchId || subTeamId || subCompId);
      const isMatch =
        !isScoped ||
        (subMatchId !== null && subMatchId === alert.matchId) ||
        (subTeamId !== null && (subTeamId === homeTeamId || subTeamId === awayTeamId)) ||
        (subCompId !== null && subCompId === competitionId);

      if (!isMatch) continue;

      matched.push({
        endpoint,
        p256dh:
          typeof row['p256dh'] === 'string'
            ? row['p256dh']
            : typeof nestedKeys?.['p256dh'] === 'string'
              ? nestedKeys['p256dh']
              : null,
        auth:
          typeof row['auth'] === 'string'
            ? row['auth']
            : typeof nestedKeys?.['auth'] === 'string'
              ? nestedKeys['auth']
              : null,
        matchId: subMatchId,
        teamId: subTeamId,
        competitionId: subCompId,
        alertTypes: subAlertTypes,
      });
    }
    return matched;
  } catch (err) {
    console.warn('[WebPush] Failed to load notification subscriptions:', (err as Error).message);
    return [];
  }
}

function hasConfirmedLineups(lineups: Record<string, unknown> | null): boolean {
  if (!lineups) return false;
  const checkSide = (side: unknown): boolean => {
    if (!side || typeof side !== 'object') return false;
    const rec = side as Record<string, unknown>;
    if (typeof rec['formation'] === 'string' && rec['formation'].trim().length > 0) return true;
    const lists = [rec['players'], rec['startingXi'], rec['starters']];
    return lists.some((list) => Array.isArray(list) && list.length > 0);
  };
  return checkSide(lineups['home']) || checkSide(lineups['away']);
}

export async function dispatchIdempotentAlert(
  alert: Omit<MatchAlertPayload, 'dedupeKey'> & { discriminator?: string },
  options?: {
    redisClient?: IdempotencyRedisClient | null;
    env?: NodeJS.ProcessEnv;
    skipRedisPublish?: boolean;
  },
): Promise<boolean> {
  const dedupeKey = buildAlertDedupeKey(alert.alertType, alert.matchId, alert.discriminator);
  const claimed = await claimIdempotencyKey(
    dedupeKey,
    DEFAULT_ALERT_DEDUPE_TTL_SECONDS,
    options?.redisClient,
  );
  if (!claimed) {
    return false;
  }

  const fullPayload: MatchAlertPayload = {
    alertType: alert.alertType,
    dedupeKey,
    matchId: alert.matchId,
    title: alert.title,
    body: alert.body,
    data: alert.data,
    timestamp: alert.timestamp,
  };

  if (!options?.skipRedisPublish) {
    const channelPayload: Record<string, unknown> = { ...fullPayload };
    await Promise.allSettled([
      publishAlertEvent('channel:alerts', channelPayload),
      publishAlertEvent(`channel:match:${alert.matchId}`, channelPayload),
    ]);
  }

  const vapid = getVapidConfig(options?.env);
  if (!vapid) {
    return true;
  }

  try {
    const loader = customSubscriptionLoader ?? defaultLoadMatchingSubscriptions;
    const sender = customWebPushSender ?? defaultSendWebPush;
    const subscriptions = await loader(fullPayload);
    if (subscriptions.length === 0) {
      return true;
    }
    await Promise.allSettled(subscriptions.map((sub) => sender(sub, fullPayload, vapid)));
  } catch (err) {
    console.warn(`[WebPush] Dispatch hook error for ${dedupeKey}:`, (err as Error).message);
  }

  return true;
}

export type MatchStateDeltaPayload = {
  matchProviderId: string;
  providerName?: string;
  isNewMatch: boolean;
  status: string;
  minute: number | null;
  addedTime: number;
  homeScore: number;
  awayScore: number;
  homeHtScore: number | null;
  awayHtScore: number | null;
  stats: Record<string, unknown> | null;
  lineups: Record<string, unknown> | null;
  competitionProvId?: string;
  competitionName?: string;
  homeTeamProvId?: string;
  homeTeamName?: string;
  awayTeamProvId?: string;
  awayTeamName?: string;
  kickoffAt?: string;
  timestamp: string;
};

export interface TxClient {
  query(text: string, values?: unknown[]): Promise<{ rows: unknown[] }>;
}

const CLUB_AFFIX_TOKENS = new Set([
  'fc',
  'cf',
  'sc',
  'ac',
  'as',
  'ssc',
  'ud',
  'cd',
  'rc',
  'sl',
  'sv',
  'afc',
  'fk',
  'sk',
]);

export function normalizeEntityName(raw: string): string {
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function stripClubAffixes(raw: string): string {
  const normalized = normalizeEntityName(raw);
  if (!normalized) return '';
  const tokens = normalized.split(' ').filter(Boolean);
  let start = 0;
  let end = tokens.length;
  while (start < end && CLUB_AFFIX_TOKENS.has(tokens[start]!)) {
    start++;
  }
  while (end > start && CLUB_AFFIX_TOKENS.has(tokens[end - 1]!)) {
    end--;
  }
  const trimmed = tokens.slice(start, end);
  return trimmed.length > 0 ? trimmed.join(' ') : normalized;
}

function deriveShortCode(name: string, maxLen: number): string {
  const cleaned = stripClubAffixes(name) || normalizeEntityName(name);
  const words = cleaned.split(' ').filter(Boolean);
  let code = '';
  if (words.length >= 2) {
    code = words
      .map((w) => w[0] ?? '')
      .join('')
      .toUpperCase();
    if (code.length < 2) {
      code = cleaned.replace(/\s+/g, '').toUpperCase();
    }
  } else {
    code = (words[0] ?? 'FS').toUpperCase();
  }
  return code.slice(0, maxLen) || 'FS';
}

function inferCompetitionType(name: string): 'LEAGUE' | 'CUP' | 'INTERNATIONAL' {
  const lower = name.toLowerCase();
  if (/(world cup|nations league|euro\b|copa america|afcon|international|friendly|friendlies)/.test(lower)) {
    return 'INTERNATIONAL';
  }
  if (/(cup|trophy|pokal|coupe|copa|coppa|champions league|europa|conference|shield|knockout)/.test(lower)) {
    return 'CUP';
  }
  return 'LEAGUE';
}

function deriveSeasonFromDate(kickoffAt?: string | Date | null): {
  name: string;
  startDate: string;
  endDate: string;
  kickoffDate: string;
  isCurrent: boolean;
} {
  const now = new Date();
  let parsed = kickoffAt instanceof Date ? kickoffAt : kickoffAt ? new Date(kickoffAt) : now;
  if (Number.isNaN(parsed.getTime())) {
    parsed = now;
  }
  const startYear =
    parsed.getUTCMonth() >= 6 ? parsed.getUTCFullYear() : parsed.getUTCFullYear() - 1;
  const endYear = startYear + 1;
  const currentStartYear =
    now.getUTCMonth() >= 6 ? now.getUTCFullYear() : now.getUTCFullYear() - 1;

  return {
    name: `${startYear}/${String(endYear).slice(-2)}`,
    startDate: `${startYear}-07-01`,
    endDate: `${endYear}-06-30`,
    kickoffDate: parsed.toISOString().slice(0, 10),
    isCurrent: startYear === currentStartYear,
  };
}

function isUuid(value: string): boolean {
  return UUID_REGEX.test(value);
}

async function queryOneWithClient<T>(
  client: TxClient,
  sql: string,
  params: unknown[],
): Promise<T | null> {
  const res = await client.query(sql, params);
  return (res.rows[0] as T | undefined) ?? null;
}

async function upsertEntityAlias(
  client: TxClient,
  entityType: 'COMPETITION' | 'TEAM',
  internalId: string,
  providerName: string,
  externalId?: string | null,
  externalName?: string | null,
): Promise<void> {
  const cleanExtId = (externalId ?? '').trim();
  if (!cleanExtId || !providerName.trim()) return;
  const cleanExtName = (externalName ?? '').trim() || null;

  await client.query(
    `INSERT INTO entity_aliases (
      entity_type, internal_id, provider, external_id, external_name, confidence, verified
    ) VALUES ($1, $2, $3, $4, $5, 1.00, false)
    ON CONFLICT (entity_type, provider, external_id)
    DO UPDATE SET external_name = COALESCE(EXCLUDED.external_name, entity_aliases.external_name)`,
    [entityType, internalId, providerName.trim(), cleanExtId, cleanExtName],
  );
}

export async function findOrCreateCompetition(
  client: TxClient,
  params: {
    providerName: string;
    externalId?: string | null;
    name?: string | null;
    code?: string | null;
  },
): Promise<string | null> {
  const providerName = params.providerName.trim() || 'unknown';
  const extId = (params.externalId ?? '').trim();
  const cleanName = (params.name ?? '').trim();
  const cleanCode = (params.code ?? '').trim();

  if (extId && isUuid(extId)) return extId;
  const hasRealName = cleanName.length > 0 && cleanName.toLowerCase() !== 'unknown';
  if (!extId && !hasRealName) return null;

  // 1. O(1) alias fast-path
  if (extId) {
    const fastAlias = await queryOneWithClient<{ internal_id: string }>(
      client,
      `SELECT internal_id
       FROM entity_aliases
       WHERE entity_type = 'COMPETITION'
         AND provider = $1
         AND external_id = $2
       LIMIT 1`,
      [providerName, extId],
    );
    if (fastAlias) return fastAlias.internal_id;
  }

  const displayName = hasRealName ? cleanName : extId;
  const lockKey = `entity:COMPETITION:${normalizeEntityName(displayName) || extId}`;
  await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [lockKey]);

  // 2. Re-check aliases after acquiring advisory lock
  if (extId) {
    const lockedAlias = await queryOneWithClient<{ internal_id: string }>(
      client,
      `SELECT internal_id
       FROM entity_aliases
       WHERE entity_type = 'COMPETITION'
         AND external_id = $1
         AND (provider = $2 OR $2 = 'mock')
       ORDER BY CASE WHEN provider = $2 THEN 0 ELSE 1 END, verified DESC, confidence DESC
       LIMIT 1`,
      [extId, providerName],
    );
    if (lockedAlias) return lockedAlias.internal_id;
  }

  // 3. Match existing seeded competition by code, metadata provider_ids, exact name, or fuzzy trigram
  const lookupCode = cleanCode || extId;
  const fuzzyClause =
    displayName.length >= 4
      ? 'OR similarity(LOWER(name), LOWER($2)) >= 0.80'
      : '';
  const existing = await queryOneWithClient<{ id: string }>(
    client,
    `SELECT id
     FROM competitions
     WHERE UPPER(code) = UPPER($1)
        OR ($3::text <> '' AND metadata->'provider_ids'->>$4 = $3)
        OR LOWER(name) = LOWER($2)
        OR LOWER(short_name) = LOWER($2)
        ${fuzzyClause}
     ORDER BY
       CASE
         WHEN UPPER(code) = UPPER($1) THEN 0
         WHEN $3::text <> '' AND metadata->'provider_ids'->>$4 = $3 THEN 1
         WHEN LOWER(name) = LOWER($2) THEN 2
         WHEN LOWER(short_name) = LOWER($2) THEN 3
         ELSE 4
       END
     LIMIT 1`,
    [lookupCode, displayName, extId, providerName],
  );

  if (existing) {
    await upsertEntityAlias(client, 'COMPETITION', existing.id, providerName, extId, displayName);
    return existing.id;
  }

  // 4. Auto-provision unseen competition and record alias
  const derivedCode = (cleanCode || deriveShortCode(displayName, 12)).slice(0, 20);
  const compType = inferCompetitionType(displayName);
  const metadata = {
    provider_ids: extId ? { [providerName]: extId } : {},
    auto_provisioned: true,
  };

  const inserted = await queryOneWithClient<{ id: string }>(
    client,
    `INSERT INTO competitions (
      name, short_name, code, tier, type, is_active, display_order, metadata
    ) VALUES ($1, $2, $3, 'TIER_3', $4, true, 500, $5::jsonb)
    RETURNING id`,
    [
      displayName.slice(0, 200),
      displayName.slice(0, 50),
      derivedCode,
      compType,
      JSON.stringify(metadata),
    ],
  );

  if (!inserted) return null;
  await upsertEntityAlias(client, 'COMPETITION', inserted.id, providerName, extId, displayName);
  console.log(
    `[EntityResolver] Auto-provisioned competition "${displayName}" (${inserted.id}) for ${providerName}:${extId || 'n/a'}`,
  );
  return inserted.id;
}

export async function findOrCreateSeason(
  client: TxClient,
  competitionId: string,
  kickoffAt?: string | Date | null,
  seasonId?: string | null,
): Promise<string> {
  if (seasonId && isUuid(seasonId)) return seasonId;

  const derived = deriveSeasonFromDate(kickoffAt);
  const existing = await queryOneWithClient<{ id: string }>(
    client,
    `SELECT id
     FROM seasons
     WHERE competition_id = $1
       AND (
         name = $2
         OR (start_date <= $3::date AND (end_date IS NULL OR end_date >= $3::date))
       )
     ORDER BY CASE WHEN name = $2 THEN 0 ELSE 1 END, is_current DESC, start_date DESC
     LIMIT 1`,
    [competitionId, derived.name, derived.kickoffDate],
  );
  if (existing) return existing.id;

  const inserted = await queryOneWithClient<{ id: string }>(
    client,
    `INSERT INTO seasons (
      competition_id, name, start_date, end_date, is_current
    ) VALUES ($1, $2, $3::date, $4::date, $5)
    ON CONFLICT (competition_id, name)
    DO UPDATE SET updated_at = NOW()
    RETURNING id`,
    [competitionId, derived.name, derived.startDate, derived.endDate, derived.isCurrent],
  );

  if (inserted) return inserted.id;

  const fallback = await queryOneWithClient<{ id: string }>(
    client,
    `SELECT id FROM seasons WHERE competition_id = $1 ORDER BY is_current DESC, start_date DESC LIMIT 1`,
    [competitionId],
  );
  if (!fallback) {
    throw new Error(`[EntityResolver] Failed to resolve or create season for competition ${competitionId}`);
  }
  return fallback.id;
}

export async function findOrCreateTeam(
  client: TxClient,
  params: {
    providerName: string;
    externalId?: string | null;
    name?: string | null;
  },
): Promise<string | null> {
  const providerName = params.providerName.trim() || 'unknown';
  const extId = (params.externalId ?? '').trim();
  const cleanName = (params.name ?? '').trim();

  if (extId && isUuid(extId)) return extId;
  const hasRealName = cleanName.length > 0 && cleanName.toLowerCase() !== 'unknown';
  if (!extId && !hasRealName) return null;

  // 1. O(1) alias fast-path
  if (extId) {
    const fastAlias = await queryOneWithClient<{ internal_id: string }>(
      client,
      `SELECT internal_id
       FROM entity_aliases
       WHERE entity_type = 'TEAM'
         AND provider = $1
         AND external_id = $2
       LIMIT 1`,
      [providerName, extId],
    );
    if (fastAlias) return fastAlias.internal_id;
  }

  const displayName = hasRealName ? cleanName : extId;
  const strippedTarget = stripClubAffixes(displayName);
  const lockKey = `entity:TEAM:${strippedTarget || normalizeEntityName(displayName) || extId}`;
  await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [lockKey]);

  // 2. Re-check aliases after acquiring advisory lock
  if (extId) {
    const lockedAlias = await queryOneWithClient<{ internal_id: string }>(
      client,
      `SELECT internal_id
       FROM entity_aliases
       WHERE entity_type = 'TEAM'
         AND external_id = $1
         AND (provider = $2 OR $2 = 'mock')
       ORDER BY CASE WHEN provider = $2 THEN 0 ELSE 1 END, verified DESC, confidence DESC
       LIMIT 1`,
      [extId, providerName],
    );
    if (lockedAlias) return lockedAlias.internal_id;
  }

  // 3. Direct code / provider_ids / exact name / high-confidence trigram match
  const fuzzyClause =
    displayName.length >= 4
      ? 'OR similarity(LOWER(name), LOWER($2)) >= 0.84'
      : '';
  const direct = await queryOneWithClient<{ id: string }>(
    client,
    `SELECT id
     FROM teams
     WHERE UPPER(code) = UPPER($1)
        OR ($3::text <> '' AND metadata->'provider_ids'->>$4 = $3)
        OR LOWER(name) = LOWER($2)
        OR LOWER(short_name) = LOWER($2)
        ${fuzzyClause}
     ORDER BY
       CASE
         WHEN UPPER(code) = UPPER($1) THEN 0
         WHEN $3::text <> '' AND metadata->'provider_ids'->>$4 = $3 THEN 1
         WHEN LOWER(name) = LOWER($2) THEN 2
         WHEN LOWER(short_name) = LOWER($2) THEN 3
         ELSE 4
       END
     LIMIT 1`,
    [extId, displayName, extId, providerName],
  );
  if (direct) {
    await upsertEntityAlias(client, 'TEAM', direct.id, providerName, extId, displayName);
    return direct.id;
  }

  // 4. Stripped club-affix equality check (prevents false merges like Inter Milan vs AC Milan)
  if (strippedTarget.length >= 4) {
    const candidateRes = await client.query(
      `SELECT id, name, short_name
       FROM teams
       WHERE similarity(LOWER(name), LOWER($1)) >= 0.50
       LIMIT 10`,
      [displayName],
    );
    const candidates = candidateRes.rows as Array<{
      id: string;
      name: string;
      short_name: string | null;
    }>;
    const affixMatch = candidates.find(
      (row) =>
        stripClubAffixes(row.name) === strippedTarget ||
        (row.short_name ? stripClubAffixes(row.short_name) === strippedTarget : false),
    );
    if (affixMatch) {
      await upsertEntityAlias(client, 'TEAM', affixMatch.id, providerName, extId, displayName);
      return affixMatch.id;
    }
  }

  // 5. Auto-provision unseen team and record alias
  const derivedCode = deriveShortCode(displayName, 10);
  const metadata = {
    provider_ids: extId ? { [providerName]: extId } : {},
    auto_provisioned: true,
  };
  const inserted = await queryOneWithClient<{ id: string }>(
    client,
    `INSERT INTO teams (
      name, short_name, code, current_elo, metadata
    ) VALUES ($1, $2, $3, 1500.00, $4::jsonb)
    RETURNING id`,
    [displayName.slice(0, 200), displayName.slice(0, 50), derivedCode, JSON.stringify(metadata)],
  );

  if (!inserted) return null;
  await upsertEntityAlias(client, 'TEAM', inserted.id, providerName, extId, displayName);
  console.log(
    `[EntityResolver] Auto-provisioned team "${displayName}" (${inserted.id}) for ${providerName}:${extId || 'n/a'}`,
  );
  return inserted.id;
}

async function resolveEntityId(
  client: TxClient,
  entityType: 'TEAM' | 'COMPETITION',
  table: 'teams' | 'competitions',
  identifier?: string,
  providerName?: string,
  fallbackName?: string,
): Promise<string | null> {
  if (!identifier && !fallbackName) return null;
  if (identifier && isUuid(identifier)) return identifier;

  if (identifier) {
    if (providerName) {
      const aliased = await queryOneWithClient<{ internal_id: string }>(
        client,
        `SELECT internal_id
         FROM entity_aliases
         WHERE entity_type = $1
           AND external_id = $2
           AND provider = $3
         ORDER BY verified DESC, confidence DESC
         LIMIT 1`,
        [entityType, identifier, providerName],
      );
      if (aliased) return aliased.internal_id;
    }

    const anyAlias = await queryOneWithClient<{ internal_id: string }>(
      client,
      `SELECT internal_id
       FROM entity_aliases
       WHERE entity_type = $1
         AND external_id = $2
       ORDER BY verified DESC, confidence DESC
       LIMIT 1`,
      [entityType, identifier],
    );
    if (anyAlias) return anyAlias.internal_id;
  }

  const lookupId = identifier ?? fallbackName ?? '';
  const lookupName = fallbackName ?? identifier ?? '';
  const row = await queryOneWithClient<{ id: string }>(
    client,
    `SELECT id
     FROM ${table}
     WHERE UPPER(code) = UPPER($1)
        OR ($3::text IS NOT NULL AND metadata->'provider_ids'->>$3 = $1)
        OR LOWER(name) = LOWER($2)
        OR LOWER(short_name) = LOWER($2)
     ORDER BY
       CASE
         WHEN UPPER(code) = UPPER($1) THEN 0
         WHEN $3::text IS NOT NULL AND metadata->'provider_ids'->>$3 = $1 THEN 1
         WHEN LOWER(name) = LOWER($2) THEN 2
         ELSE 3
       END
     LIMIT 1`,
    [lookupId, lookupName, providerName ?? null],
  );

  return row?.id ?? null;
}

async function resolveTeamId(
  client: TxClient,
  identifier: string,
  providerName?: string,
  teamName?: string,
): Promise<string | null> {
  if (!identifier) return null;
  return resolveEntityId(client, 'TEAM', 'teams', identifier, providerName, teamName);
}

async function resolveCompetitionId(
  client: TxClient,
  identifier?: string,
  providerName?: string,
  competitionName?: string,
): Promise<string | null> {
  return resolveEntityId(
    client,
    'COMPETITION',
    'competitions',
    identifier,
    providerName,
    competitionName,
  );
}

async function resolveSeasonId(
  client: TxClient,
  competitionId: string,
  seasonId?: string,
): Promise<string | null> {
  if (seasonId && isUuid(seasonId)) return seasonId;
  const row = await queryOneWithClient<{ id: string }>(
    client,
    `SELECT id
     FROM seasons
     WHERE competition_id = $1
     ORDER BY is_current DESC, start_date DESC
     LIMIT 1`,
    [competitionId],
  );
  return row?.id ?? null;
}

function parseSimulatedMatchId(matchProviderId: string): {
  competitionProvId: string;
  homeTeamProvId: string;
  awayTeamProvId: string;
} | null {
  const match = /^(?:sim|fix)_([A-Z0-9]+)_([A-Z0-9]+)_([A-Z0-9]+)(?:_\d+)?$/.exec(
    matchProviderId,
  );
  if (!match) return null;
  return {
    competitionProvId: match[1]!,
    homeTeamProvId: match[2]!,
    awayTeamProvId: match[3]!,
  };
}

/**
 * Start all Kafka consumers for the API Gateway.
 * Each consumer writes to PostgreSQL and/or updates Redis.
 */
export async function startKafkaConsumers(): Promise<void> {
  // ─── Match State Delta Consumer ──────────────────────────
  await createConsumer(
    `${CONSUMER_GROUP}-state`,
    [KafkaTopics.MATCH_STATE_DELTA],
    handleMatchStateDelta,
  );

  // ─── Match Events Consumer ───────────────────────────────
  await createConsumer(
    `${CONSUMER_GROUP}-events`,
    [KafkaTopics.MATCH_EVENTS],
    handleMatchEvent,
  );

  // ─── Standings Update Consumer ───────────────────────────
  await createConsumer(
    `${CONSUMER_GROUP}-standings`,
    [KafkaTopics.STANDINGS_UPDATE],
    handleStandingsUpdate,
  );

  console.log('[KafkaConsumers] All consumers started');
}

/**
 * Upsert a live match state delta into PostgreSQL.
 * Updates existing rows or auto-provisions entities and inserts a new match row.
 */
export async function upsertLiveMatchDetailed(
  delta: MatchStateDeltaPayload,
): Promise<{ id: string | null; skipReason?: string }> {
  const matchId = delta.matchProviderId;
  const providerName = delta.providerName ?? 'mock';
  const isFinished = ['FT', 'AET', 'AP'].includes(delta.status);

  return transaction(async (client) => {
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
      `${providerName}:${matchId}`,
    ]);

    const updateRes = await client.query(
      `UPDATE matches SET
        status = $1,
        minute = $2,
        added_time = $3,
        home_score = $4,
        away_score = $5,
        home_ht_score = COALESCE($6, home_ht_score),
        away_ht_score = COALESCE($7, away_ht_score),
        stats = COALESCE($8::jsonb, stats),
        lineups = COALESCE($9::jsonb, lineups),
        state_version = state_version + 1,
        updated_at = NOW()
      WHERE id::text = $10
        OR provider_ids->>$11 = $10
      RETURNING id`,
      [
        delta.status,
        delta.minute,
        delta.addedTime,
        delta.homeScore,
        delta.awayScore,
        delta.homeHtScore,
        delta.awayHtScore,
        delta.stats ? JSON.stringify(delta.stats) : null,
        delta.lineups ? JSON.stringify(delta.lineups) : null,
        matchId,
        providerName,
      ],
    );

    if (updateRes.rows.length > 0) {
      const internalId = (updateRes.rows[0] as { id: string }).id;
      if (isFinished) {
        await client.query(
          `UPDATE matches SET
            home_ft_score = home_score,
            away_ft_score = away_score
          WHERE id = $1
            AND home_ft_score IS NULL`,
          [internalId],
        );
      }
      return { id: internalId };
    }

    const parsed = parseSimulatedMatchId(matchId);
    const compProvId = delta.competitionProvId ?? parsed?.competitionProvId;
    const homeProvId = delta.homeTeamProvId ?? parsed?.homeTeamProvId;
    const awayProvId = delta.awayTeamProvId ?? parsed?.awayTeamProvId;
    const kickoffAt = delta.kickoffAt ?? delta.timestamp ?? new Date().toISOString();

    const competitionId = await findOrCreateCompetition(client, {
      providerName,
      externalId: compProvId,
      name: delta.competitionName,
    });
    if (!competitionId) {
      const skipReason = `missing_competition(${compProvId ?? delta.competitionName ?? 'unknown'})`;
      console.warn(`[KafkaConsumer:state] Skipping ${matchId}: ${skipReason}`);
      return { id: null, skipReason };
    }

    const seasonId = await findOrCreateSeason(client, competitionId, kickoffAt);
    const homeTeamId = await findOrCreateTeam(client, {
      providerName,
      externalId: homeProvId,
      name: delta.homeTeamName,
    });
    const awayTeamId = await findOrCreateTeam(client, {
      providerName,
      externalId: awayProvId,
      name: delta.awayTeamName,
    });

    if (!homeTeamId || !awayTeamId) {
      const skipReason = `missing_team(home=${homeTeamId ? 'ok' : 'missing'},away=${awayTeamId ? 'ok' : 'missing'})`;
      console.warn(`[KafkaConsumer:state] Skipping ${matchId}: ${skipReason}`);
      return { id: null, skipReason };
    }

    const inserted = await queryOneWithClient<{ id: string }>(
      client,
      `INSERT INTO matches (
        competition_id, season_id, home_team_id, away_team_id,
        kickoff_at, status, minute, added_time,
        home_score, away_score, home_ht_score, away_ht_score,
        home_ft_score, away_ft_score,
        stats, lineups, provider_ids, state_version, updated_at
      ) VALUES (
        $1, $2, $3, $4,
        $5, $6, $7, $8,
        $9, $10, $11, $12,
        $13, $14,
        COALESCE($15::jsonb, '{}'::jsonb), $16::jsonb, $17::jsonb, 1, NOW()
      )
      RETURNING id`,
      [
        competitionId,
        seasonId,
        homeTeamId,
        awayTeamId,
        kickoffAt,
        delta.status,
        delta.minute,
        delta.addedTime,
        delta.homeScore,
        delta.awayScore,
        delta.homeHtScore,
        delta.awayHtScore,
        isFinished ? delta.homeScore : null,
        isFinished ? delta.awayScore : null,
        delta.stats ? JSON.stringify(delta.stats) : null,
        delta.lineups ? JSON.stringify(delta.lineups) : null,
        JSON.stringify({ [providerName]: matchId }),
      ],
    );

    if (inserted) {
      console.log(`[KafkaConsumer:state] Inserted live match ${matchId} (${inserted.id})`);
      return { id: inserted.id };
    }
    return { id: null, skipReason: 'insert_returned_empty' };
  });
}

export async function upsertLiveMatch(delta: MatchStateDeltaPayload): Promise<string | null> {
  const result = await upsertLiveMatchDetailed(delta);
  return result.id;
}

/**
 * Handle match state delta: update or insert the match row in PostgreSQL
 * with the latest score, status, stats, and lineups.
 */
async function handleMatchStateDelta(payload: EachMessagePayload): Promise<void> {
  const { message } = payload;
  if (!message.value) return;

  try {
    const delta = JSON.parse(message.value.toString()) as MatchStateDeltaPayload;
    const internalMatchId = await upsertLiveMatch(delta);
    if (!internalMatchId) return;

    const homeLabel = delta.homeTeamName ?? 'Home';
    const awayLabel = delta.awayTeamName ?? 'Away';

    if (hasConfirmedLineups(delta.lineups)) {
      try {
        await dispatchIdempotentAlert({
          alertType: 'LINEUP',
          matchId: internalMatchId,
          discriminator: 'confirmed',
          title: 'Lineups Confirmed',
          body: `${homeLabel} vs ${awayLabel} starting XIs are out`,
          data: {
            competitionId: delta.competitionProvId ?? null,
            homeTeamName: homeLabel,
            awayTeamName: awayLabel,
            status: delta.status,
          },
          timestamp: delta.timestamp,
        });
      } catch (alertErr) {
        console.warn('[KafkaConsumer:state] Lineup alert hook error:', (alertErr as Error).message);
      }
    }

    if (FINISHED_STATUSES.has(delta.status)) {
      try {
        await dispatchIdempotentAlert({
          alertType: 'FT',
          matchId: internalMatchId,
          title: `Full Time (${delta.status})`,
          body: `${homeLabel} ${delta.homeScore}-${delta.awayScore} ${awayLabel}`,
          data: {
            competitionId: delta.competitionProvId ?? null,
            homeTeamName: homeLabel,
            awayTeamName: awayLabel,
            homeScore: delta.homeScore,
            awayScore: delta.awayScore,
            status: delta.status,
          },
          timestamp: delta.timestamp,
        });
      } catch (alertErr) {
        console.warn('[KafkaConsumer:state] FT alert hook error:', (alertErr as Error).message);
      }
    }
  } catch (err) {
    console.error('[KafkaConsumer:state] Error processing delta:', err);
  }
}

/**
 * Handle individual match events: insert into match_events table.
 * Uses upsert logic to avoid duplicate events.
 */
async function handleMatchEvent(payload: EachMessagePayload): Promise<void> {
  const { message } = payload;
  if (!message.value) return;

  try {
    const data = JSON.parse(message.value.toString()) as {
      matchProviderId: string;
      providerName?: string;
      event: {
        eventType: string;
        minute: number;
        addedTime: number;
        playerName: string | null;
        relatedPlayerName: string | null;
        teamSide: 'home' | 'away';
        detail?: Record<string, unknown>;
      };
      timestamp: string;
    };

    const { event, matchProviderId } = data;
    const providerName = data.providerName ?? 'mock';

    // Look up match to get internal ID and team IDs
    const match = await queryOne<{
      id: string;
      home_team_id: string;
      away_team_id: string;
      home_score: number;
      away_score: number;
    }>(
      `SELECT id, home_team_id, away_team_id, home_score, away_score
       FROM matches
       WHERE id::text = $1 OR provider_ids->>$2 = $1`,
      [matchProviderId, providerName],
    );

    if (!match) {
      console.warn(`[KafkaConsumer:events] Match not found: ${matchProviderId}`);
      return;
    }

    const teamId = event.teamSide === 'home' ? match.home_team_id : match.away_team_id;
    const isHome = event.teamSide === 'home';

    // Skip if an identical event has already been persisted for this match
    const existingEvent = await queryOne<{ id: string }>(
      `SELECT id FROM match_events
       WHERE match_id = $1
         AND event_type = $2
         AND minute = $3
         AND added_time = $4
         AND COALESCE(player_name, '') = COALESCE($5, '')
         AND is_home = $6
       LIMIT 1`,
      [
        match.id,
        event.eventType,
        event.minute,
        event.addedTime,
        event.playerName,
        isHome,
      ],
    );
    if (existingEvent) return;

    // Insert the event
    await query(
      `INSERT INTO match_events (
        match_id, event_type, minute, added_time, period,
        player_name, related_player_name,
        team_id, is_home, detail,
        home_score_at_event, away_score_at_event,
        sort_order
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
      ON CONFLICT DO NOTHING`,
      [
        match.id,
        event.eventType,
        event.minute,
        event.addedTime,
        null, // period determined by status
        event.playerName,
        event.relatedPlayerName,
        teamId,
        isHome,
        JSON.stringify(event.detail ?? {}),
        match.home_score,
        match.away_score,
        event.minute * 100 + event.addedTime,
      ],
    );

    const isGoalAlert = GOAL_ALERT_EVENT_TYPES.has(event.eventType);
    const isRedCardAlert = RED_CARD_ALERT_EVENT_TYPES.has(event.eventType);
    if (isGoalAlert || isRedCardAlert) {
      const alertType: MatchAlertType = isGoalAlert ? 'GOAL' : 'RED_CARD';
      const discriminator = `${event.eventType}:${event.minute}:${event.addedTime}:${event.teamSide}:${event.playerName ?? 'unknown'}`;
      const actor = event.playerName ?? event.teamSide.toUpperCase();
      try {
        await dispatchIdempotentAlert({
          alertType,
          matchId: match.id,
          discriminator,
          title: isGoalAlert ? `GOAL (${event.minute}')` : `RED CARD (${event.minute}')`,
          body: isGoalAlert
            ? `${actor} scored (${match.home_score}-${match.away_score})`
            : `${actor} sent off (${event.eventType.replace(/_/g, ' ')})`,
          data: {
            homeTeamId: match.home_team_id,
            awayTeamId: match.away_team_id,
            homeScore: match.home_score,
            awayScore: match.away_score,
            minute: event.minute,
            addedTime: event.addedTime,
            teamSide: event.teamSide,
            playerName: event.playerName,
            eventType: event.eventType,
          },
          timestamp: data.timestamp,
        });
      } catch (alertErr) {
        console.warn(
          `[KafkaConsumer:events] ${alertType} alert hook error:`,
          (alertErr as Error).message,
        );
      }
    }
  } catch (err) {
    console.error('[KafkaConsumer:events] Error processing event:', err);
  }
}

/**
 * Handle standings updates from the standings poller.
 */
async function handleStandingsUpdate(payload: EachMessagePayload): Promise<void> {
  const { message } = payload;
  if (!message.value) return;

  try {
    const data = JSON.parse(message.value.toString()) as {
      competitionId: string;
      seasonId?: string;
      providerName?: string;
      standings: Array<{
        teamId: string;
        teamName?: string;
        position: number;
        played: number;
        won: number;
        drawn: number;
        lost: number;
        goalsFor: number;
        goalsAgainst: number;
        points: number;
        form: string | null;
      }>;
    };

    await transaction(async (client) => {
      const competitionId = await resolveCompetitionId(
        client,
        data.competitionId,
        data.providerName,
      );
      if (!competitionId) {
        console.warn(
          `[KafkaConsumer:standings] Unresolved competition identifier "${data.competitionId}"; skipping standings batch`,
        );
        return;
      }

      const seasonId = await resolveSeasonId(client, competitionId, data.seasonId);
      if (!seasonId) {
        console.warn(
          `[KafkaConsumer:standings] Unresolved season for competition ${competitionId}; skipping standings batch`,
        );
        return;
      }

      const teamCache = new Map<string, string | null>();
      const fetchedCount = data.standings.length;
      let persistedCount = 0;
      let skippedCount = 0;

      for (const row of data.standings) {
        let resolvedTeamId = teamCache.get(row.teamId);
        if (resolvedTeamId === undefined) {
          resolvedTeamId = await findOrCreateTeam(client, {
            providerName: data.providerName ?? 'unknown',
            externalId: row.teamId,
            name: row.teamName,
          });
          teamCache.set(row.teamId, resolvedTeamId);
        }

        if (!resolvedTeamId) {
          skippedCount++;
          console.warn(
            `[KafkaConsumer:standings] Skipping row teamId="${row.teamId}" for competition ${competitionId}: unresolved_team`,
          );
          continue;
        }

        await client.query(
          `INSERT INTO standings (
            competition_id, season_id, group_name, team_id,
            position, played, won, drawn, lost,
            goals_for, goals_against, points, form,
            updated_at
          ) VALUES ($1, $2, '', $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, NOW())
          ON CONFLICT (competition_id, season_id, COALESCE(group_name, ''), team_id)
          DO UPDATE SET
            position = EXCLUDED.position,
            played = EXCLUDED.played,
            won = EXCLUDED.won,
            drawn = EXCLUDED.drawn,
            lost = EXCLUDED.lost,
            goals_for = EXCLUDED.goals_for,
            goals_against = EXCLUDED.goals_against,
            points = EXCLUDED.points,
            form = EXCLUDED.form,
            live_position_delta = standings.position - EXCLUDED.position,
            updated_at = NOW()`,
          [
            competitionId,
            seasonId,
            resolvedTeamId,
            row.position,
            row.played,
            row.won,
            row.drawn,
            row.lost,
            row.goalsFor,
            row.goalsAgainst,
            row.points,
            row.form,
          ],
        );
        persistedCount++;
      }

      console.log(
        `[KafkaConsumer:standings] competition=${competitionId} fetchedCount=${fetchedCount} persistedCount=${persistedCount} skippedCount=${skippedCount}`,
      );
    });
  } catch (err) {
    console.error('[KafkaConsumer:standings] Error processing update:', err);
  }
}
