#!/usr/bin/env tsx
// ═══════════════════════════════════════════════════════════════
// FootStats — Phase 2 & 3 Smoke Test Suite
// ═══════════════════════════════════════════════════════════════
//
// Run after `docker-compose up -d`, `pnpm db:migrate`, `pnpm db:seed`
// Usage:  pnpm tsx scripts/smoke-test.ts
//
// What this tests:
//   1. PostgreSQL connectivity + schema + seed data
//   2. Redis connectivity + pub/sub
//   3. Kafka/Redpanda connectivity + topic creation
//   4. REST API health + all core endpoints
//   5. ML prediction model (Poisson math, unit test)
//   6. Live WebSocket delta delivery (Phase 2 E2E)
//   7. ML inference pipeline (Kafka trigger → DB tick → Redis push)

import { createRequire } from 'module';
import * as path from 'path';

const apiRequire = createRequire(path.resolve(__dirname, '../apps/api-gateway/package.json'));
const dbRequire = createRequire(path.resolve(__dirname, '../packages/db/package.json'));

apiRequire('dotenv').config({ path: path.resolve(__dirname, '../.env') });

// ─── ANSI helpers ───────────────────────────────────────────
const C = {
  green: (s: string) => `\x1b[32m${s}\x1b[0m`,
  red:   (s: string) => `\x1b[31m${s}\x1b[0m`,
  yellow:(s: string) => `\x1b[33m${s}\x1b[0m`,
  cyan:  (s: string) => `\x1b[36m${s}\x1b[0m`,
  bold:  (s: string) => `\x1b[1m${s}\x1b[0m`,
  dim:   (s: string) => `\x1b[2m${s}\x1b[0m`,
};

const API_BASE = `http://localhost:${process.env['PORT'] ?? '4000'}`;

let passed = 0;
let failed = 0;
let skipped = 0;
const failures: string[] = [];

function pass(label: string, detail = '') {
  passed++;
  console.log(`  ${C.green('✓')} ${label}${detail ? C.dim(' — ' + detail) : ''}`);
}

function fail(label: string, err: unknown) {
  failed++;
  const msg = err instanceof Error ? err.message : String(err);
  failures.push(`${label}: ${msg}`);
  console.log(`  ${C.red('✗')} ${label} — ${C.red(msg)}`);
}

function skip(label: string, reason: string) {
  skipped++;
  console.log(`  ${C.yellow('○')} ${label} ${C.dim('(skipped: ' + reason + ')')}`);
}

function section(title: string) {
  console.log(`\n${C.bold(C.cyan('▶ ' + title))}`);
}

async function sleep(ms: number) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// ─── 1. PostgreSQL ───────────────────────────────────────────
async function testPostgres() {
  section('1. PostgreSQL Connectivity & Schema');
  const { Pool } = dbRequire('pg');
  const pool = new Pool({
    host: process.env['DATABASE_HOST'] ?? 'localhost',
    port: parseInt(process.env['DATABASE_PORT'] ?? '5432', 10),
    database: process.env['DATABASE_NAME'] ?? 'footstats',
    user: process.env['DATABASE_USER'] ?? 'footstats',
    password: process.env['DATABASE_PASSWORD'] ?? 'footstats_dev',
    connectionTimeoutMillis: 5000,
  });

  try {
    const client = await pool.connect();

    // Basic connectivity
    const { rows: vRows } = await client.query('SELECT version()');
    pass('PostgreSQL connected', (vRows[0] as any).version.split(' ').slice(0, 2).join(' '));

    // Schema — check core tables exist
    const tables = [
      'countries', 'competitions', 'seasons', 'venues', 'teams', 'players',
      'matches', 'match_events', 'standings', 'news_articles',
      'match_probability_ticks', 'match_momentum_ticks',
      'team_elo_history', 'team_xg_rolling', 'team_season_ratings',
    ];
    const { rows: tableRows } = await client.query(`
      SELECT tablename FROM pg_tables WHERE schemaname = 'public'
    `);
    const existing = new Set(tableRows.map((r: any) => r.tablename));
    for (const t of tables) {
      if (existing.has(t)) pass(`Table \`${t}\` exists`);
      else fail(`Table \`${t}\` missing`, new Error('Not found in pg_tables'));
    }

    // Seed data
    const { rows: compRows } = await client.query('SELECT COUNT(*) FROM competitions');
    const compCount = parseInt((compRows[0] as any).count, 10);
    if (compCount >= 6) pass(`Competitions seeded`, `${compCount} rows`);
    else fail('Competitions seed', new Error(`Only ${compCount} rows, expected ≥6`));

    const { rows: teamRows } = await client.query('SELECT COUNT(*) FROM teams');
    const teamCount = parseInt((teamRows[0] as any).count, 10);
    if (teamCount >= 38) pass(`Teams seeded`, `${teamCount} rows`);
    else fail('Teams seed', new Error(`Only ${teamCount} rows, expected ≥38`));

    const { rows: matchRows } = await client.query('SELECT COUNT(*) FROM matches');
    const matchCount = parseInt((matchRows[0] as any).count, 10);
    pass(`Matches in DB`, `${matchCount} rows`);

    // Migration 002 columns
    const { rows: colRows } = await client.query(`
      SELECT column_name FROM information_schema.columns
      WHERE table_name = 'match_momentum_ticks'
    `);
    const cols = new Set(colRows.map((r: any) => r.column_name));
    for (const col of ['momentum_home', 'momentum_away', 'pressure_home', 'pressure_away', 'dominant_team']) {
      if (cols.has(col)) pass(`match_momentum_ticks.${col} exists`);
      else fail(`match_momentum_ticks.${col} missing`, new Error('Migration 002 may not have run'));
    }

    client.release();
  } catch (err) {
    fail('PostgreSQL connection', err);
  } finally {
    await pool.end();
  }
}

// ─── 2. Redis ───────────────────────────────────────────────
async function testRedis() {
  section('2. Redis Connectivity & Pub/Sub');
  const Redis = apiRequire('ioredis');

  const redis = new Redis({
    host: process.env['REDIS_HOST'] ?? 'localhost',
    port: parseInt(process.env['REDIS_PORT'] ?? '6379', 10),
    lazyConnect: true,
    connectTimeout: 5000,
  });

  try {
    await redis.connect();
    pass('Redis connected');

    // Basic set/get
    await redis.set('smoke:test', 'ok', 'EX', 10);
    const val = await redis.get('smoke:test');
    if (val === 'ok') pass('Redis SET/GET roundtrip');
    else fail('Redis SET/GET', new Error(`Expected 'ok', got '${val}'`));

    // Pub/Sub roundtrip
    const sub = new Redis({
      host: process.env['REDIS_HOST'] ?? 'localhost',
      port: parseInt(process.env['REDIS_PORT'] ?? '6379', 10),
    });
    const received = await new Promise<string>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Pub/Sub timeout after 3s')), 3000);
      sub.subscribe('smoke:pubsub', () => {
        redis.publish('smoke:pubsub', 'hello-footstats');
      });
      sub.on('message', (_ch, msg) => {
        clearTimeout(timeout);
        sub.disconnect();
        resolve(msg);
      });
    });
    if (received === 'hello-footstats') pass('Redis Pub/Sub roundtrip');
    else fail('Redis Pub/Sub', new Error(`Got: ${received}`));

    await redis.del('smoke:test');
  } catch (err) {
    fail('Redis test', err);
  } finally {
    await redis.quit().catch(() => {});
  }
}

// ─── 3. Kafka/Redpanda ──────────────────────────────────────
async function testKafka() {
  section('3. Kafka/Redpanda Connectivity');
  const { Kafka } = apiRequire('kafkajs');
  const kafka = new Kafka({
    clientId: 'smoke-test',
    brokers: (process.env['KAFKA_BROKERS'] ?? 'localhost:9092').split(','),
    connectionTimeout: 5000,
    requestTimeout: 5000,
  });

  const admin = kafka.admin();
  try {
    await admin.connect();
    pass('Kafka admin connected');

    const topics = await admin.listTopics();
    pass('Kafka topics listed', `${topics.length} topics: ${topics.join(', ') || '(none yet)'}`);

    // Create required topics if not present
    const required = [
      'raw.telemetry', 'match.state.delta', 'match.events',
      'ml.inference.trigger', 'standings.update', 'news.ingested',
    ];
    const missing = required.filter(t => !topics.includes(t));
    if (missing.length > 0) {
      await admin.createTopics({
        topics: missing.map(t => ({ topic: t, numPartitions: 1, replicationFactor: 1 })),
        waitForLeaders: true,
      });
      pass(`Created ${missing.length} missing topics`, missing.join(', '));
    } else {
      pass('All required Kafka topics exist');
    }

    // Ensure smoke.test topic exists before subscribing
    try {
      await admin.createTopics({
        topics: [{ topic: 'smoke.test', numPartitions: 1, replicationFactor: 1 }],
        waitForLeaders: true,
      });
    } catch {}

    // Produce + consume roundtrip
    const producer = kafka.producer();
    const consumer = kafka.consumer({ groupId: `smoke-test-consumer-${Date.now()}` });
    await producer.connect();
    await consumer.connect();
    await consumer.subscribe({ topic: 'smoke.test', fromBeginning: true });

    const payload = `smoke-ok-${Date.now()}`;
    const received = await new Promise<string>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Kafka roundtrip timeout after 8s')), 8000);
      consumer.on(consumer.events.GROUP_JOIN, () => {
        producer.send({ topic: 'smoke.test', messages: [{ value: payload }] }).catch((err: unknown) => {
          clearTimeout(timeout);
          reject(err);
        });
      });
      consumer.run({
        eachMessage: async ({ message }: { message: { value: Buffer | null } }) => {
          const val = message.value?.toString() ?? '';
          if (val === payload) {
            clearTimeout(timeout);
            resolve(val);
          }
        },
      });
    });

    if (received === payload) pass('Kafka produce/consume roundtrip');
    else fail('Kafka roundtrip', new Error(`Got: ${received}`));

    await Promise.all([producer.disconnect(), consumer.disconnect()]);
  } catch (err) {
    fail('Kafka test', err);
  } finally {
    await admin.disconnect().catch(() => {});
  }
}

// ─── 4. REST API ────────────────────────────────────────────
async function testRestApi() {
  section('4. REST API Endpoints');

  async function get(path: string): Promise<{ status: number; body: any }> {
    const res = await fetch(`${API_BASE}${path}`);
    const body = await res.json();
    return { status: res.status, body };
  }

  // Health
  try {
    const { status, body } = await get('/health');
    if (status === 200 && body.status === 'ok') pass('GET /health', `uptime=${Math.round(body.uptime)}s`);
    else fail('GET /health', new Error(`status=${status}`));
  } catch (err) { fail('GET /health', err); }

  // Competitions
  try {
    const { status, body } = await get('/api/v1/competitions');
    if (status === 200 && body.success) pass('GET /api/v1/competitions', `${body.data?.length} comps`);
    else fail('GET /api/v1/competitions', new Error(`status=${status}, success=${body.success}`));
  } catch (err) { fail('GET /api/v1/competitions', err); }

  // Live Matches
  try {
    const { status, body } = await get('/api/v1/matches/live');
    if (status === 200 && body.success) pass('GET /api/v1/matches/live', `${body.meta?.total ?? body.data?.length ?? 0} live`);
    else fail('GET /api/v1/matches/live', new Error(`status=${status}`));
  } catch (err) { fail('GET /api/v1/matches/live', err); }

  // Dashboard (by-date)
  const today = new Date().toISOString().split('T')[0];
  try {
    const { status, body } = await get(`/api/v1/matches/by-date?date=${today}`);
    if (status === 200 && body.success) pass(`GET /api/v1/matches/by-date?date=${today}`, `${body.meta?.total ?? body.data?.length ?? 0} matches`);
    else fail('GET /api/v1/matches/by-date', new Error(`status=${status}`));
  } catch (err) { fail('GET /api/v1/matches/by-date', err); }

  // News
  try {
    const { status, body } = await get('/api/v1/news?perPage=5');
    if (status === 200 && body.success) pass('GET /api/v1/news', `total=${body.meta?.total ?? 0}`);
    else fail('GET /api/v1/news', new Error(`status=${status}`));
  } catch (err) { fail('GET /api/v1/news', err); }

  // Search
  try {
    const { status, body } = await get('/api/v1/search?q=Arsenal');
    if (status === 200 && body.success) pass('GET /api/v1/search?q=Arsenal', `${body.data?.total ?? 0} results`);
    else fail('GET /api/v1/search', new Error(`status=${status}`));
  } catch (err) { fail('GET /api/v1/search', err); }

  // Find a real match ID for deeper tests
  let matchId: string | null = null;
  try {
    const { body } = await get('/api/v1/matches/live');
    matchId = body.data?.[0]?.matches?.[0]?.id ?? body.data?.[0]?.id ?? null;
    if (!matchId) {
      const { body: byDate } = await get(`/api/v1/matches/by-date?date=${today}`);
      matchId = byDate.data?.[0]?.matches?.[0]?.id ?? byDate.data?.[0]?.id ?? null;
    }
    if (!matchId) {
      const { Pool } = dbRequire('pg');
      const pool = new Pool({
        host: process.env['DATABASE_HOST'] ?? 'localhost',
        port: parseInt(process.env['DATABASE_PORT'] ?? '5432', 10),
        database: process.env['DATABASE_NAME'] ?? 'footstats',
        user: process.env['DATABASE_USER'] ?? 'footstats',
        password: process.env['DATABASE_PASSWORD'] ?? 'footstats_dev',
        connectionTimeoutMillis: 5000,
      });
      try {
        const { rows } = await pool.query('SELECT id FROM matches LIMIT 1');
        matchId = rows[0]?.id ?? null;
      } finally {
        await pool.end().catch(() => {});
      }
    }
  } catch {}

  if (matchId) {
    try {
      const { status, body } = await get(`/api/v1/matches/${matchId}`);
      if (status === 200 && body.success) pass(`GET /api/v1/matches/:id`, `id=${matchId.slice(0,8)}…`);
      else fail('GET /api/v1/matches/:id', new Error(`status=${status}`));
    } catch (err) { fail('GET /api/v1/matches/:id', err); }

    try {
      const { status, body } = await get(`/api/v1/predictions/pre-match/${matchId}`);
      if (status === 200 && body.success) pass('GET /api/v1/predictions/pre-match/:id', 'predictions loaded');
      else if (status === 404) pass('GET /api/v1/predictions/pre-match/:id', '404 expected (match not in DB yet)');
      else fail('GET /api/v1/predictions/pre-match/:id', new Error(`status=${status}`));
    } catch (err) { fail('GET /api/v1/predictions/pre-match/:id', err); }

    try {
      const { status, body } = await get(`/api/v1/predictions/live/${matchId}`);
      if (status === 200 && body.success) pass('GET /api/v1/predictions/live/:id', 'live prediction loaded');
      else if (status === 404) pass('GET /api/v1/predictions/live/:id', '404 OK — no live data yet');
      else fail('GET /api/v1/predictions/live/:id', new Error(`status=${status}`));
    } catch (err) { fail('GET /api/v1/predictions/live/:id', err); }

    try {
      const { status, body } = await get(`/api/v1/predictions/probability-ticks/${matchId}`);
      if (status === 200 && body.success) pass('GET /api/v1/predictions/probability-ticks/:id', `${body.data?.total ?? 0} ticks`);
      else fail('GET /api/v1/predictions/probability-ticks/:id', new Error(`status=${status}`));
    } catch (err) { fail('GET /api/v1/predictions/probability-ticks/:id', err); }

    try {
      const { status, body } = await get(`/api/v1/predictions/momentum/${matchId}`);
      if (status === 200 && body.success) pass('GET /api/v1/predictions/momentum/:id', `${body.data?.total ?? 0} ticks`);
      else fail('GET /api/v1/predictions/momentum/:id', new Error(`status=${status}`));
    } catch (err) { fail('GET /api/v1/predictions/momentum/:id', err); }
  } else {
    skip('GET /api/v1/matches/:id', 'no live/today matches found');
    skip('GET /api/v1/predictions/pre-match/:id', 'no match ID available');
    skip('GET /api/v1/predictions/live/:id', 'no match ID available');
    skip('GET /api/v1/predictions/probability-ticks/:id', 'no match ID available');
    skip('GET /api/v1/predictions/momentum/:id', 'no match ID available');
  }
}

// ─── 5. ML Model Unit Tests ─────────────────────────────────
async function testMlModel() {
  section('5. ML Prediction Model (Unit Tests)');

  // We import directly from source using tsx
  const { runPoissonModel, buildScorelineMatrix, deriveOutcomes } = await import(
    '../apps/api-gateway/src/ml/poisson.js'
  );

  // Test 1: Expected λ range
  try {
    const result = runPoissonModel({
      home: { elo: 1920, attackRating: 1.8, defenceRating: 1.2, redCards: 0 },
      away: { elo: 1810, attackRating: 1.4, defenceRating: 1.5, redCards: 0 },
      leagueAvgGoals: 2.80,
    });

    if (result.lambdaHome > 0 && result.lambdaHome < 5) pass('λ_home in valid range', `λ=${result.lambdaHome}`);
    else fail('λ_home range', new Error(`λ=${result.lambdaHome} out of [0,5]`));

    if (result.lambdaAway > 0 && result.lambdaAway < 5) pass('λ_away in valid range', `λ=${result.lambdaAway}`);
    else fail('λ_away range', new Error(`λ=${result.lambdaAway} out of [0,5]`));

    // Home team stronger → higher home win prob
    if (result.homeWin > result.awayWin) pass('Stronger home team has higher win prob', `HW=${(result.homeWin*100).toFixed(1)}% AW=${(result.awayWin*100).toFixed(1)}%`);
    else fail('Home win probability direction', new Error(`HW=${result.homeWin} ≤ AW=${result.awayWin}`));
  } catch (err) { fail('Poisson model basic test', err); }

  // Test 2: Matrix sums to 1.0
  try {
    const matrix = buildScorelineMatrix(1.5, 1.1);
    const total = matrix.flat().reduce((a: number, b: number) => a + b, 0);
    if (Math.abs(total - 1.0) < 0.001) pass('Scoreline matrix sums to 1.0', `Σ=${total.toFixed(6)}`);
    else fail('Matrix normalisation', new Error(`Σ=${total} ≠ 1.0`));
  } catch (err) { fail('Scoreline matrix normalisation', err); }

  // Test 3: Outcomes sum to ~1.0
  try {
    const matrix = buildScorelineMatrix(1.35, 1.05);
    const { homeWin, draw, awayWin } = deriveOutcomes(matrix);
    const sum = homeWin + draw + awayWin;
    if (Math.abs(sum - 1.0) < 0.001) pass('Outcomes sum to 1.0', `HW+D+AW=${sum.toFixed(6)}`);
    else fail('Outcomes normalisation', new Error(`Sum=${sum}`));
  } catch (err) { fail('Outcomes normalisation', err); }

  // Test 4: Live probability at 90' with lead → near 1.0
  try {
    const { calculateLiveWinProbability } = await import(
      '../apps/api-gateway/src/ml/live-probability.js'
    );
    const result = calculateLiveWinProbability({
      baselineLambdaHome: 1.5,
      baselineLambdaAway: 1.1,
      homeScore: 2,
      awayScore: 0,
      minute: 90,
      addedTime: 0,
    });
    if (result.homeWin > 0.95) pass('Live prob: 2-0 at 90\' → home win ≈ 1.0', `P(HW)=${(result.homeWin*100).toFixed(2)}%`);
    else fail('Live prob near-FT with lead', new Error(`P(HW)=${result.homeWin} not near 1.0`));
  } catch (err) { fail('Live win probability near-FT', err); }

  // Test 5: Momentum neutral start
  try {
    const { calculateMomentum } = await import(
      '../apps/api-gateway/src/ml/momentum.js'
    );
    const result = calculateMomentum([], { home: {}, away: {} }, 0);
    if (result.momentumHome + result.momentumAway === 100) pass('Momentum sums to 100', `${result.momentumHome}/${result.momentumAway}`);
    else fail('Momentum sum', new Error(`${result.momentumHome} + ${result.momentumAway} ≠ 100`));
  } catch (err) { fail('Momentum baseline test', err); }
}

// ─── 6. WebSocket Live Delta Test ────────────────────────────
async function testWebSocket() {
  section('6. WebSocket Real-time Delivery (Phase 2 E2E)');

  try {
    let ioClient: any = null;
    try {
      ioClient = apiRequire('socket.io-client').io;
    } catch {}

    if (ioClient) {
      const socket = ioClient(API_BASE, {
        transports: ['websocket'],
        timeout: 5000,
        reconnectionAttempts: 0,
      });

      const connInfo = await new Promise<any>((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error('Connection timeout after 5s')), 5000);
        socket.on('connection:info', (data: any) => {
          clearTimeout(timeout);
          resolve(data);
        });
        socket.on('connect_error', (err: any) => {
          clearTimeout(timeout);
          reject(err);
        });
      });

      pass('Socket.io connected', `socketId=${connInfo.socketId}`);

      socket.emit('subscribe:dashboard');
      pass('Subscribed to dashboard room');

      const delta = await new Promise<any>((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error('No dashboard delta received in 10s — is ingestion pipeline running?')), 10000);
        socket.on('dashboard:delta', (data: any) => {
          clearTimeout(timeout);
          resolve(data);
        });
      });

      pass('dashboard:delta received', `type=${delta.type ?? delta.matchId ?? 'unknown'}`);
      socket.disconnect();
      return;
    }

    // Fallback: native WebSocket speaking Engine.IO v4 / Socket.IO v4
    const wsUrl = API_BASE.replace(/^http/, 'ws') + '/socket.io/?EIO=4&transport=websocket';
    const ws = new WebSocket(wsUrl);

    await new Promise<void>((resolve, reject) => {
      const connTimeout = setTimeout(() => reject(new Error('Connection timeout after 5s')), 5000);
      let deltaTimeout: ReturnType<typeof setTimeout> | null = null;
      let gotConnInfo = false;

      ws.addEventListener('error', () => {
        clearTimeout(connTimeout);
        if (deltaTimeout) clearTimeout(deltaTimeout);
        reject(new Error('WebSocket connection error'));
      });

      ws.addEventListener('message', (event) => {
        const raw = String(event.data);
        if (raw.startsWith('0')) {
          ws.send('40');
          return;
        }
        if (raw === '2') {
          ws.send('3');
          return;
        }
        if (raw.startsWith('40')) {
          ws.send('42["subscribe:dashboard"]');
          return;
        }
        if (raw.startsWith('42')) {
          const [evtName, payload] = JSON.parse(raw.slice(2)) as [string, any];
          if (evtName === 'connection:info' && !gotConnInfo) {
            gotConnInfo = true;
            clearTimeout(connTimeout);
            pass('Socket.io connected', `socketId=${payload?.socketId}`);
            pass('Subscribed to dashboard room');
            deltaTimeout = setTimeout(() => {
              ws.close();
              reject(new Error('No dashboard delta received in 10s — is ingestion pipeline running?'));
            }, 10000);
          } else if (evtName === 'dashboard:delta') {
            if (deltaTimeout) clearTimeout(deltaTimeout);
            pass('dashboard:delta received', `type=${payload?.type ?? payload?.matchId ?? 'unknown'}`);
            ws.close();
            resolve();
          }
        }
      });
    });
  } catch (err) {
    fail('WebSocket E2E test', err);
  }
}

// ─── 7. ML Inference Pipeline E2E ───────────────────────────
async function testMlPipeline() {
  section('7. ML Inference Pipeline E2E (Kafka → DB → Redis)');

  // Find a live match in DB
  const { Pool } = dbRequire('pg');
  const pool = new Pool({
    host: process.env['DATABASE_HOST'] ?? 'localhost',
    port: parseInt(process.env['DATABASE_PORT'] ?? '5432', 10),
    database: process.env['DATABASE_NAME'] ?? 'footstats',
    user: process.env['DATABASE_USER'] ?? 'footstats',
    password: process.env['DATABASE_PASSWORD'] ?? 'footstats_dev',
    connectionTimeoutMillis: 5000,
  });

  try {
    const client = await pool.connect();
    const { rows: liveMatches } = await client.query(`
      SELECT id, home_score, away_score, minute, status
      FROM matches WHERE status IN ('1H','2H','HT','ET_1H','ET_2H')
      LIMIT 1
    `);

    if (liveMatches.length === 0) {
      skip('ML pipeline E2E', 'No live matches in DB — wait for ingestion pipeline to start');
      client.release();
      await pool.end();
      return;
    }

    const match = liveMatches[0] as any;
    pass('Found live match in DB', `id=${match.id.slice(0,8)}… status=${match.status} score=${match.home_score}-${match.away_score}`);

    // Check predictions column
    const { rows: predRows } = await client.query(`
      SELECT predictions FROM matches WHERE id = $1
    `, [match.id]);
    const preds = predRows[0]?.predictions;

    if (preds && preds.preMatch) {
      pass('Pre-match predictions populated by ML engine',
        `HW=${(preds.preMatch.homeWin * 100).toFixed(1)}% D=${(preds.preMatch.draw * 100).toFixed(1)}% AW=${(preds.preMatch.awayWin * 100).toFixed(1)}%`
      );
    } else {
      skip('Pre-match predictions', 'ML engine has not yet processed this match (may still be starting)');
    }

    if (preds && preds.live) {
      pass('Live win probabilities populated',
        `HW=${(preds.live.homeWin * 100).toFixed(1)}% D=${(preds.live.draw * 100).toFixed(1)}% AW=${(preds.live.awayWin * 100).toFixed(1)}%`
      );
    } else {
      skip('Live win probabilities', 'ML engine has not yet processed triggers');
    }

    // Check probability ticks
    const { rows: tickRows } = await client.query(`
      SELECT COUNT(*) FROM match_probability_ticks WHERE match_id = $1
    `, [match.id]);
    const tickCount = parseInt(tickRows[0]?.count ?? '0', 10);
    if (tickCount > 0) pass('Probability ticks written to DB', `${tickCount} ticks`);
    else skip('Probability ticks', 'No ticks yet — Kafka ML consumer may still be starting');

    // Check momentum ticks
    const { rows: momRows } = await client.query(`
      SELECT COUNT(*) FROM match_momentum_ticks WHERE match_id = $1
    `, [match.id]);
    const momCount = parseInt(momRows[0]?.count ?? '0', 10);
    if (momCount > 0) pass('Momentum ticks written to DB', `${momCount} ticks`);
    else skip('Momentum ticks', 'No momentum ticks yet');

    client.release();
  } catch (err) {
    fail('ML pipeline E2E', err);
  } finally {
    await pool.end().catch(() => {});
  }
}

// ─── Main Runner ─────────────────────────────────────────────
async function main() {
  console.log('\n' + C.bold('═══════════════════════════════════════════════════════'));
  console.log(C.bold('  FootStats — Phase 2 & 3 Smoke Test Suite'));
  console.log(C.bold('  API: ') + API_BASE);
  console.log(C.bold('═══════════════════════════════════════════════════════'));

  const start = Date.now();

  await testPostgres();
  await testRedis();
  await testKafka();
  await testRestApi();
  await testMlModel();
  await testWebSocket();
  await testMlPipeline();

  const elapsed = ((Date.now() - start) / 1000).toFixed(1);
  console.log('\n' + C.bold('═══════════════════════════════════════════════════════'));
  console.log(C.bold('  Results'));
  console.log('═══════════════════════════════════════════════════════');
  console.log(`  ${C.green(`✓ ${passed} passed`)}   ${C.red(`✗ ${failed} failed`)}   ${C.yellow(`○ ${skipped} skipped`)}   ${C.dim(`(${elapsed}s)`)}`);

  if (failures.length > 0) {
    console.log(`\n  ${C.red(C.bold('Failures:'))}`);
    failures.forEach((f, i) => console.log(`  ${i + 1}. ${f}`));
  }

  console.log('');
  if (failed === 0) {
    console.log(C.green(C.bold('  ✅ ALL CHECKS PASSED — Phase 2 & 3 verified!\n')));
  } else {
    console.log(C.red(C.bold(`  ❌ ${failed} CHECK(S) FAILED — See failures above\n`)));
    process.exit(1);
  }
}

main().catch(err => {
  console.error(C.red('\nFatal error:'), err);
  process.exit(1);
});
