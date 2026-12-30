# FootStats — Phase-Wise Progress & Context Map

> **Last Updated:** December 31, 2026 (All 3 live-data remediation stages **Complete** — Stage 3 gated all `demo-telemetry.ts` fallbacks across `apps/web` behind `NEXT_PUBLIC_DEMO_MODE === 'true'` (default `false`), surfaced `"Live feed unavailable — check API Gateway"` error banners on API failures, unified `BroadcastHeader.tsx` & `page.tsx` live match counts via shared `['matches', 'live']` query + `computeUnifiedLiveCount`, and added stadium-styled empty state with `All`/`Yesterday`/`Today`/`Tomorrow` actions. Final verification: **`api-gateway`** `48/48` provider unit tests passing + `tsc --noEmit` exit **`0`**; **`web`** `tsc --noEmit` exit **`0`** + `next build` exit **`0`**.)  
> **Previous Update:** December 31, 2026 (Stage 2 **Complete** — added idempotent, concurrency-safe entity auto-provisioning (`findOrCreateCompetition`, `findOrCreateSeason`, `findOrCreateTeam` with `pg_advisory_xact_lock`, normalized/stripped-affix & trigram matching, and `entity_aliases` persistence) in `consumers.ts` & `fixture-sync.worker.ts`; structured `fetchedCount`/`persistedCount`/`skippedCount` logging across `live-poller.worker.ts`, `fixture-sync.worker.ts`, and `consumers.ts`; gated `GoalApiProvider` competition filtering behind `GOAL_API_FILTER_COMPETITIONS=false`; added provider-aware adaptive live polling (`mock=5000ms`, `goal-api=90000ms`, `api-football=600000ms`, idle backoff `300000ms` when 0 live and no kickoff within 15m) and immediate UTC Yesterday/Today/Tomorrow startup fixture sync with status/score upsert; documented new env vars in `.env.example`. Verified **`48/48`** provider unit tests passing and `tsc --noEmit -p apps/api-gateway/tsconfig.json` exit **`0`**.)  
> **Repository Commit:** `65853de` (`Phase 7 CI/CD Clean-Checkout Fix`)  
> **Turborepo Build & CI Status:** ✅ Green on `main` — GitHub Actions run [`#52732755083`](https://github.com/tijilgupta09/FootStats/actions/runs/52732755083) (run #5, `65853de`, `2026-12-30T10:39:47Z`) completed with `success` across **Install dependencies**, **Typecheck all workspaces** (`tsc -b --force` + `api-gateway` + `@footstats/web` — zero `TS6305`), **Run provider unit tests** (both suites, `38/38` passing locally), and **Build api-gateway and web** — confirming `#51999802721` / `TS6305` is resolved. Docker prod stack (`6/6` healthy) and k6 load test (`18858/18858` checks, `p(95)=4.09ms`) verified locally. Remaining runtime verification: live `API_FOOTBALL_KEY` (and optional `GOAL_API_KEY`).

---

## ⚠️ Needs Special Attention / Incomplete Queue
- [x] **[Phase 7 - `.github/workflows/ci.yml`]** Committed and pushed (`65853de`) to `main`; GitHub Actions run [`#52732755083`](https://github.com/tijilgupta09/FootStats/actions/runs/52732755083) is green (`success` across typecheck, provider unit tests, and builds), resolving `#51999802721` / `TS6305`.
- [ ] **[Phase 3 - `apps/api-gateway/src/ingestion/consumers.ts`]** Web Push hooks are env-gated and dormant by default. To activate production push notifications, set `WEB_PUSH_ENABLED=true`, `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, and `VAPID_SUBJECT` (`mailto:` or `https://`), and optionally plug in `web-push` encrypted `aes128gcm` payload delivery via `setWebPushSender(...)` (default sender issues RFC 8292 ES256 tickle pushes).

---

## 🐛 Active Bugs & Known Issues
| Bug ID | Phase | File(s) | Severity | Description & Root Cause | Status |
| :--- | :--- | :--- | :--- | :--- | :--- |
| — | — | — | — | No active open bugs. | — |

---

## Phase 1: Monorepo, Infrastructure & Shared Contracts
- **Status:** Complete
- **File Manifest (Load ONLY these files for Phase 1):**
  - `.gitignore`
  - `docker-compose.yml`
  - `turbo.json`
  - `pnpm-workspace.yaml`
  - `tsconfig.base.json`
  - `package.json`
  - `.env.example`
  - `packages/shared-types/package.json`
  - `packages/shared-types/tsconfig.json`
  - `packages/shared-types/src/api.ts`
  - `packages/shared-types/src/entities.ts`
  - `packages/shared-types/src/enums.ts`
  - `packages/shared-types/src/index.ts`
  - `packages/shared-types/src/websocket.ts`
  - `apps/api-gateway/package.json`
  - `apps/api-gateway/tsconfig.json`
  - `apps/api-gateway/src/config.ts`
  - `apps/api-gateway/src/infra/kafka.ts`
  - `apps/api-gateway/src/infra/redis.ts`
  - `apps/api-gateway/src/infra/socket.ts`
- **Checklist:**
  - [x] Turborepo + pnpm workspace monorepo configuration (`turbo.json`, `pnpm-workspace.yaml`, `tsconfig.base.json`).
  - [x] Docker Compose services configuration (`docker-compose.yml`).
  - [x] Shared TypeScript contracts, enums, entities, API & WebSocket types (`packages/shared-types/src/*`).
  - [x] Kafka Event Bus producer & topic orchestration (`raw.telemetry`, `match.state.delta`, `match.events`, `ml.inference.trigger`, `standings.update`, `news.ingested`).
  - [x] Redis dual-client architecture for command caching and Pub/Sub event distribution (`channel:dashboard`, `channel:match:<id>`, `channel:match:<id>:predictions`).
  - [x] Socket.io Real-Time Gateway with room hierarchy (`room:dashboard`, `room:match:<id>`, `room:competition:<id>`) and Redis-to-WebSocket bridge for live score changes, match events, and flash banners.
  - [x] Environment config cleanup & verification (`.env.example`, `.env`, `apps/api-gateway/src/config.ts`, `docker-compose.prod.yml`): moved Goal API key from `FOOTBALL_DATA_ORG_KEY` to `GOAL_API_KEY` (leaving `FOOTBALL_DATA_ORG_KEY` blank), standardized provider (`DATA_PROVIDER=api-football`, `GOAL_API_*`, `SPORTMONKS_API_KEY`, `GUARDIAN_API_KEY`, `THE_ODDS_API_KEY`, `THESPORTSDB_API_KEY=123`) and dormant Web Push (`WEB_PUSH_ENABLED=false`, `VAPID_*`) env vars with trimmed values and safe defaults (`GOAL_API_ENABLED`/`WEB_PUSH_ENABLED` default `false` in `config.ts`), wired backend-only env vars into `api-gateway` in `docker-compose.prod.yml` (never exposed to `web`), verified `.env` is ignored by `.gitignore:4` and untracked, and passed `tsc --noEmit -p apps/api-gateway/tsconfig.json` (exit `0`).
  - [x] Monorepo root `.env` loading fix (`apps/api-gateway/src/config.ts`, `BUG-012`): replaced bare `import 'dotenv/config'` with explicit path resolution (`../../../.env` from `config.ts` with `process.cwd()/.env` fallback), cleared `615` stale `mock` rows from PostgreSQL `matches`, and confirmed `createDataProvider().name === 'api-football'` from `apps/api-gateway` cwd (no secrets printed).

---

## Phase 2: Database Schema, Migrations & Seeding
- **Status:** Complete
- **File Manifest (Load ONLY these files for Phase 2):**
  - `packages/db/package.json`
  - `packages/db/tsconfig.json`
  - `packages/db/src/connection.ts`
  - `packages/db/src/index.ts`
  - `packages/db/src/migrate.ts`
  - `packages/db/src/seed.ts`
  - `packages/db/migrations/001_foundation.sql`
  - `packages/db/migrations/002_ml_schema.sql`
  - `packages/db/migrations/003_fotmob_features.sql`
- **Checklist:**
  - [x] PostgreSQL 16 schema with TimescaleDB compatibility (`001_foundation.sql`): custom enums (`match_status`, `event_type`, `competition_tier`, `news_category`, `player_position`).
  - [x] Relational tables: `countries`, `competitions`, `seasons`, `venues`, `teams`, `players`, `matches`, `match_events`, `standings`, `news_articles`, `competition_teams`, `entity_aliases`.
  - [x] Time-series tables: `match_probability_ticks`, `match_momentum_ticks`, `team_elo_history`, `team_xg_rolling`.
  - [x] Trigram fuzzy search extension (`pg_trgm`) and indexing on competitions, teams, and players.
  - [x] ML Schema Migration 002 (`002_ml_schema.sql`): extended `match_momentum_ticks` (`momentum_home`, `momentum_away`, `pressure_home`, `pressure_away`, `dominant_team`), added `UNIQUE(match_id, time)` constraints for idempotent ticks upsert, created `team_season_ratings` table.
  - [x] Seed dataset (`seed.ts`) covering 9 competitions (Premier League, La Liga, Serie A, Bundesliga, Ligue 1, Champions League, FIFA World Cup, UEFA Nations League, International Friendlies) and 6 national teams (ARG, FRA, ESP, ENG, BRA, GER) with matching codes and Elo ratings.
  - [x] Start Docker daemon and launch containers (`docker-compose up -d`).
  - [x] Execute initial database migration (`pnpm db:migrate`) and seed (`pnpm db:seed`).

---

## Phase 3: Data Ingestion & Background Workers
- **Status:** Complete (API-Football & Goal API v1 Live Verified — `BUG-011` Resolved)
- **File Manifest (Load ONLY these files for Phase 3):**
  - `apps/api-gateway/src/ingestion/api-football.provider.ts`
  - `apps/api-gateway/src/ingestion/api-football.provider.test.ts`
  - `apps/api-gateway/src/ingestion/consumers.ts`
  - `apps/api-gateway/src/ingestion/fixture-sync.worker.ts`
  - `apps/api-gateway/src/ingestion/goal-api.provider.ts`
  - `apps/api-gateway/src/ingestion/goal-api.provider.test.ts`
  - `apps/api-gateway/src/ingestion/index.ts`
  - `apps/api-gateway/src/ingestion/live-poller.worker.ts`
  - `apps/api-gateway/src/ingestion/mock.provider.ts`
  - `apps/api-gateway/src/ingestion/news-poll.worker.ts`
  - `apps/api-gateway/src/ingestion/provider.factory.ts`
  - `apps/api-gateway/src/ingestion/provider.interface.ts`
  - `apps/api-gateway/src/ingestion/standings-sync.worker.ts`
  - `apps/api-gateway/src/ingestion/state-diff.ts`
- **Checklist:**
  - [x] Data provider interface (`provider.interface.ts`) and Mock Data Provider (`mock.provider.ts`) with full match simulation, event generator, dynamic xG, formations, stats, and International Football competitions (`WC`, `UNL`, `INT`) + fixtures across Yesterday (`FT`), Today (`LIVE`), and Tomorrow (`NS`).
  - [x] State Diffing Engine (`state-diff.ts`) using FNV-1a 32-bit state hashing to detect delta changes without redundant downstream processing.
  - [x] Kafka Consumer Group (`consumers.ts`) for match state deltas, individual match events, and league standings upserting.
  - [x] BullMQ Periodic Workers: `live-poller.worker.ts` (5s), `fixture-sync.worker.ts` (5m), `standings-sync.worker.ts` (5m), `news-poll.worker.ts` (2m).
  - [x] Pipeline Orchestrator (`ingestion/index.ts`) wiring data providers, consumers, workers, and ML inference consumer on startup.
  - [x] External sports data API adapter (`api-football.provider.ts`, `provider.factory.ts`) implementing `DataProvider` with sliding-window + daily rate limiting, two-tier fresh/stale fallback caching, circuit-breaker `FallbackDataProvider`, and offline unit tests (`api-football.provider.test.ts` — 13/13 passing).
  - [x] Opt-in secondary Goal API adapter (`goal-api.provider.ts`, `provider.factory.ts`, `ingestion/index.ts`) implementing `DataProvider` with strict `GOAL_API_ENABLED=true` + non-empty `GOAL_API_KEY` env-var gating (`isGoalApiEnabled`, `DATA_PROVIDER=goal-api`), blank/trailing-slash base URL & auth header normalization, clamped timeout/retry bounds (`1..30000ms` timeout, `0..5` retries, `0..5000ms` base delay, `15000ms` max backoff cap), defensive non-negative score/minute/addedTime normalization, preserved `api-football`/`mock` defaults, and offline unit tests (`goal-api.provider.test.ts` — 25/25 passing; combined provider suites 38/38 passing).
  - [x] Live-provider readiness & guardrail audit (`api-football.provider.ts`, `goal-api.provider.ts`, `provider.factory.ts`): hardened blank/slash-only base URL normalization, rate-limit header fallthrough (`x-ratelimit-requests-remaining` ↔ `x-ratelimit-remaining` ignoring empty/non-numeric values), JSON object & `Array.isArray` guards, `15000ms` exponential retry backoff cap, non-negative `minute` clamping, shared `isGoalApiEnabled(env)` gating & env trimming, and total-failure `fetchFixtures()` rethrow so `FallbackDataProvider` falls back cleanly on missing keys, HTTP 429, or timeouts while preserving partial-league isolation. Verified `38/38` offline unit tests, `api-gateway` `tsc --noEmit` exit `0`, and inline guardrail contract check (`GUARDRAILS_OK`); live-key env blocker logged above (`API_FOOTBALL_KEY`, `GOAL_API_ENABLED`, `GOAL_API_KEY` all unset).
  - [x] Quota-safe live API smoke verification (`config.ts`, `api-football.provider.ts`, `goal-api.provider.ts`, `provider.factory.ts` — no secrets logged, ≤ 3 requests/provider):
    - **Secret Hygiene:** `API_FOOTBALL_KEY` (len `32`) and `GOAL_API_KEY` (len `69`) confirmed loaded from root `.env` via `config.ts` and non-placeholder (`DATA_PROVIDER=api-football`, `GOAL_API_ENABLED=true`, `GOAL_API_BASE_URL=https://api.goal-api.com/v1`). No key values or auth headers were printed or written.
    - **API-Football (`2/3` reqs) — PASS:** `GET /fixtures?live=all` → HTTP `200`, `x-apisports-key` auth header, `x-ratelimit-requests-remaining: 99` (limit `100`), `x-ratelimit-remaining: 9` (limit `10`), `11/11` live matches passed normalized field validation (e.g., `providerId=1600856`, `status=1H`, `minute=36`, `score=1-0`, `eventsCount=1`); `GET /status` → HTTP `200`, `isHealthy=true`, `rateLimitRemaining=100` (`requests.current=0`, `limit_day=100`, `x-ratelimit-remaining: 8/10`).
    - **Goal API (`2/3` reqs) — FAIL (Route/Envelope Mismatch, `BUG-011`):** `GET https://api.goal-api.com/v1/matches/live` → HTTP `404` (`Route not found`), `GET https://api.goal-api.com/v1/health` → HTTP `404` (`Route not found`, `isHealthy=false`, local `rateLimitRemaining=98`). No `X-RateLimit-Remaining` header returned; upstream JSON envelope `{ success, message, code, category, details, correlationId, timestamp }`. Remaining budget: `1` request unused.
    - **Factory & Fallback (`FALLBACK_AND_FACTORY_OK`):** Verified `DATA_PROVIDER=api-football` and `DATA_PROVIDER=goal-api` selection (direct & wrapped), `GOAL_API_ENABLED=false` safe fallback to `mock`, stale-cache degradation on timeout for both providers, and `FallbackDataProvider` degradation to `MockDataProvider` on cold-cache timeout and missing key.
    - **Offline Suite & Typecheck:** `api-football.provider.test.ts` + `goal-api.provider.test.ts` `38/38` passing (exit `0`); `tsc --noEmit -p apps/api-gateway/tsconfig.json` exit `0`.
  - [x] `BUG-011` mitigation & API-Football `healthCheck()` rate-limit guard (`goal-api.provider.ts`, `goal-api.provider.test.ts`, `api-football.provider.ts`):
    - Aligned `DEFAULT_GOAL_API_BASE_URL` to `https://api.goal-api.com/v1` (matching `config.ts`); kept `goal-api.provider.ts` gated behind `GOAL_API_ENABLED=true` and did not modify unconfirmed route paths.
    - Added `GoalApiErrorEnvelope`, `formatErrorDetails`, `extractGoalApiEnvelopeError`, and `tryReadErrorEnvelope` supporting `{ success, message, code, category, details, correlationId, timestamp }` on both non-2xx and HTTP 200 `{ success: false }` responses alongside legacy `{ data, error, meta }` / `{ errors }` handling (non-JSON bodies ignored cleanly; quota messages mark limiter exhausted; errors do not poison fresh cache).
    - Hardened `SlidingWindowRateLimiter` (`recordUpstreamRemaining(..., { allowIncrease })`, `getUpstreamRemaining()`, UTC day-rollover hygiene in `markExhausted()`) and `ApiFootballProvider.healthCheck()` (`dailyHeaderOnly: true`, `allowUpstreamRemainingIncrease: false`) so `/status` never overwrites a lower same-day metered daily remaining count upward or lets per-minute `x-ratelimit-remaining` clobber daily status counts.
    - **Verification:** `api-football.provider.test.ts` + `goal-api.provider.test.ts` **`42/42` passing** (exit `0`), inline `ApiFootballProvider.healthCheck()` rate-limit guard contract **`HEALTHCHECK_GUARD_OK`**, `tsc --noEmit -p apps/api-gateway/tsconfig.json` exit `0`.
  - [x] `BUG-011` resolved — official Goal API v1 routes, Bearer auth default, IETF rate-limit header parsing & live `/fixtures/live` verification (`goal-api.provider.ts`, `goal-api.provider.test.ts`):
    - Replaced guessed routes with exported `GOAL_API_ROUTES` (`/fixtures/live`, `/fixtures/date/:date`, `/fixtures/:id/events`, `/fixtures/:id/lineups`, `/fixtures/:id/predictions`, `/leagues`, `/standings/:leagueId`, `/teams`, `/players`, `/news`), replaced `/health` check with `/leagues`, and added typed subresource/catalog helpers (`fetchFixtureEvents`, `fetchFixtureLineups`, `fetchFixturePredictions`, `fetchLeagues`, `fetchTeams`, `fetchPlayers`, `fetchNews`).
    - Added v1 flat fixture field mapping (`matchStatus`, `matchPeriod`, `matchElapsed`/`matchMinute`, `matchExtra`, `kickoffUtc`, `homeTeamName`/`awayTeamName`, `homeTeamScore`/`awayTeamScore`, `leagueId`/`leagueCode`/`leagueName`), disruption-status precedence, `expandDateRange` (capped at `14` days), `matchesConfiguredCompetition`, and `mapGoalApiEvents`.
    - Switched `DEFAULT_GOAL_API_AUTH_SCHEME` to `'bearer'` (`Authorization: Bearer`, still honoring explicit `GOAL_API_AUTH_SCHEME=header`) and added standard IETF `ratelimit-remaining` to `parseGoalApiRateLimitRemainingHeader`.
    - **Offline Verification:** `api-football.provider.test.ts` + `goal-api.provider.test.ts` **`44/44` passing** (exit `0`); `tsc --noEmit -p apps/api-gateway/tsconfig.json` exit `0`.
    - **Live Smoke Check (`2/2` requests, zero secrets printed):**
      - Req #1 (`x-api-key`): `GET https://api.goal-api.com/v1/fixtures/live` → HTTP `401` `MISSING_AUTHENTICATION` (confirming route exists & requires Bearer auth; IETF `ratelimit-remaining: 8999/9000` returned).
      - Req #2 (`Authorization: Bearer`): `GET https://api.goal-api.com/v1/fixtures/live` → HTTP **`200`**, `10/10` live matches normalized cleanly (sample: `providerId=cmu75jqoj4bs2km08z5i77lk2`, `status=1H`, `minute=11`, `Feirense 1-1 Tondela`, `Segunda Liga`, `kickoffAt=2026-12-30T18:00:00.000Z`), rate-limit headers `x-ratelimit-remaining: 999/1000` (`DAILY`, reset `1798675200`) and `ratelimit-remaining: 179999/180000` (`180000;w=900`).
  - [x] Redis-backed idempotent alert deduplication & env-gated VAPID Web Push hooks (`apps/api-gateway/src/infra/redis.ts`, `apps/api-gateway/src/ingestion/consumers.ts`): atomic `SET NX EX` `claimIdempotencyKey` (24h TTL, bounded 10k in-memory fallback) + fail-open `publishAlertEvent`, deterministic dedupe keys for `GOAL`, `RED_CARD`, `LINEUP`, and `FT` alerts wired strictly after DB persistence without altering Kafka consumer groups/offsets, and env-gated RFC 8292 ES256 VAPID sender + pluggable `setWebPushSender`/`setAlertSubscriptionLoader` hooks (inline contract verification `CONTRACT_OK`).
  - [x] Stage 2 auto-provisioning & quota-safe adaptive polling (`provider.interface.ts`, `config.ts`, `provider.factory.ts`, `goal-api.provider.ts`, `api-football.provider.ts`, `consumers.ts`, `live-poller.worker.ts`, `fixture-sync.worker.ts`, `ingestion/index.ts`, `goal-api.provider.test.ts`, `.env.example`):
    - Added `findOrCreateCompetition`, `findOrCreateSeason`, `findOrCreateTeam` (advisory-locked, `entity_aliases` O(1) fast-path, normalized/stripped-affix & trigram match, auto-INSERT fallback) and `upsertLiveMatchDetailed`.
    - Added structured `fetchedCount`/`persistedCount`/`skippedCount` (with skip reasons) logs in `live-poller.worker.ts`, `fixture-sync.worker.ts`, and `consumers.ts`.
    - Gated `GoalApiProvider` competition filtering behind `GOAL_API_FILTER_COMPETITIONS` (default `false`).
    - Added provider-aware adaptive live polling (`LIVE_POLL_INTERVAL_MS` defaults: `mock=5000ms`, `goal-api=90000ms`, `api-football=600000ms`; `LIVE_POLL_IDLE_INTERVAL_MS=300000ms` backoff when 0 live matches and no kickoff within 15m).
    - Updated `fixture-sync.worker.ts` to sync UTC Yesterday/Today/Tomorrow immediately on startup with status/score fields on `RawFixture` and configurable `FIXTURE_SYNC_INTERVAL_MS`.
    - **Verification:** `48/48` provider unit tests passing, `tsc --noEmit -p apps/api-gateway/tsconfig.json` exit `0`.

---

## Phase 4: ML Inference & Probability Engine
- **Status:** Code Complete & Integrated
- **File Manifest (Load ONLY these files for Phase 4):**
  - `apps/api-gateway/src/ml/index.ts`
  - `apps/api-gateway/src/ml/inference.consumer.ts`
  - `apps/api-gateway/src/ml/live-probability.ts`
  - `apps/api-gateway/src/ml/momentum.ts`
  - `apps/api-gateway/src/ml/poisson.ts`
- **Checklist:**
  - [x] Poisson / Dixon-Coles Predictive Model (`poisson.ts`): pre-match expected goals ($\lambda_{\text{home}}$, $\lambda_{\text{away}}$) from ELO/attack/defence + home advantage ($\times 1.15$), $9\times 9$ scoreline matrix with Dixon-Coles correction ($\rho = -0.13$), Home/Draw/Away %, Over/Under 2.5, BTTS, most likely scoreline, red card penalty adjustments ($-18\%$ $\lambda$ per card).
  - [x] In-game Live Win Probability Engine (`live-probability.ts`): triggered on state-altering Kafka events, time-decay remaining $\lambda_{\text{remaining}} = \lambda_{\text{full}} \times (1 - \text{minute}/90)$, score convolution, cumulative live xG, near-FT uncertainty compression.
  - [x] Live Momentum & Pressure Indexing (`momentum.ts`): exponential decay weighting over 20-minute window ($k = 0.08$), weighted event impacts (Goal $+25$, Red Card $-20$, Penalty $+12$, VAR $\pm 20$), territorial pressure index, composite dominance score (60% momentum + 40% pressure) producing `dominantTeam`.
  - [x] ML Inference Consumer Daemon (`inference.consumer.ts`): Kafka consumer group `footstats-ml-inference` subscribed to `ml.inference.trigger`, writes to `match_probability_ticks` & `match_momentum_ticks`, updates `matches.predictions` JSONB, publishes to Redis `channel:match:<id>:predictions`.
  - [x] Dynamic calibration of league-specific Dixon-Coles parameters from historical match database (`calibrateLeagueParameters` in `poisson.ts` with in-memory TTL caching and 30-match fallback).
  - [x] Automated `team_season_ratings` recompute on `FT`/`AET`/`AP` match completion (`recomputeTeamSeasonRatings` in `inference.consumer.ts` with K-factor + goal-margin Elo updates, rolling attack/defence strengths, `team_elo_history` append, and duplicate-update guards).

---

## Phase 5: REST API Gateway & Verification
- **Status:** Complete
- **File Manifest (Load ONLY these files for Phase 5):**
  - `apps/api-gateway/src/server.ts`
  - `apps/api-gateway/src/routes/competitions.ts`
  - `apps/api-gateway/src/routes/matches.ts`
  - `apps/api-gateway/src/routes/news.ts`
  - `apps/api-gateway/src/routes/players.ts`
  - `apps/api-gateway/src/routes/predictions.ts`
  - `apps/api-gateway/src/routes/search.ts`
  - `apps/api-gateway/src/routes/teams.ts`
  - `scripts/smoke-test.ts`
- **Checklist:**
  - [x] Fastify server setup (`server.ts`).
  - [x] Matches endpoints (`/api/v1/matches/live`, `/api/v1/matches/by-date`, `/api/v1/matches/:id`).
  - [x] Competitions endpoints (`/api/v1/competitions`, `/api/v1/competitions/:id/standings`, `/api/v1/competitions/:id/matches`).
  - [x] Teams & Players endpoints (`/api/v1/teams/:id`, `/api/v1/players/:id`, squads and form).
  - [x] News & Search endpoints (`/api/v1/news` filtered by competition/team/category, `/api/v1/search` with similarity ranking).
  - [x] Prediction endpoints (`predictions.ts`): `GET /api/v1/predictions/pre-match/:id`, `GET /api/v1/predictions/live/:id`, `GET /api/v1/predictions/probability-ticks/:id`, `GET /api/v1/predictions/momentum/:id`.
  - [x] FotMob-style player & search endpoints (`players.ts`, `search.ts`, `003_fotmob_features.sql`): `GET /api/players/:id`, `GET /api/players/:id/compare`, `GET /api/search` (wired in `server.ts`), plus `user_favorites`, `notification_subscriptions`, `broadcast_rights`, and `pg_trgm` indexes.
  - [x] Run end-to-end smoke test (`scripts/smoke-test.ts`) verifying REST endpoints and real-time WebSocket tick delivery.

---

## Phase 6: Next.js Web Frontend & Real-Time UI (`apps/web`)
- **Status:** Complete
- **File Manifest (Load ONLY these files for Phase 6):**
  - `apps/web/package.json`
  - `apps/web/next-env.d.ts`
  - `apps/web/next.config.ts`
  - `apps/web/tsconfig.json`
  - `apps/web/postcss.config.mjs`
  - `apps/web/tailwind.config.ts`
  - `apps/web/src/app/globals.css`
  - `apps/web/src/app/layout.tsx`
  - `apps/web/src/app/page.tsx`
  - `apps/web/src/app/match/[id]/page.tsx`
  - `apps/web/src/app/competition/[id]/page.tsx`
  - `apps/web/src/app/team/[id]/page.tsx`
  - `apps/web/src/app/player/[id]/page.tsx`
  - `apps/web/src/app/news/page.tsx`
  - `apps/web/src/app/search/page.tsx`
  - `apps/web/src/components/providers/Providers.tsx`
  - `apps/web/src/components/layout/BroadcastHeader.tsx`
  - `apps/web/src/components/ui/RollingNumber.tsx`
  - `apps/web/src/components/ui/SpotlightMatchCard.tsx`
  - `apps/web/src/components/ui/TacticalPitchSVG.tsx`
  - `apps/web/src/components/ui/ProbabilityMomentumChart.tsx`
  - `apps/web/src/lib/api.ts`
  - `apps/web/src/lib/demo-telemetry.ts`
  - `apps/web/src/lib/socket.ts`
  - `apps/web/src/lib/utils.ts`
  - `apps/web/src/hooks/useSocket.ts`
  - `apps/web/src/store/useLiveStore.ts`
- **Checklist:**
  - [x] Scaffold `apps/web` with Next.js 15 App Router, React 19, Tailwind CSS, Framer Motion, Lucide, Recharts, TanStack Query, Zustand, and Socket.io client (`package.json`, `next.config.ts`, `tsconfig.json`, `postcss.config.mjs`, `tailwind.config.ts`).
  - [x] Implement typed REST client & backend snake_case/camelCase API response normalizer (`src/lib/api.ts`), formatting utilities (`src/lib/utils.ts`), and offline per-club demo telemetry fallback (`src/lib/demo-telemetry.ts`) consuming `@footstats/shared-types`.
  - [x] Implement Socket.io client (`src/lib/socket.ts`) and `useSocket` hooks (`src/hooks/useSocket.ts`) subscribing to `room:dashboard`, `room:match:<id>`, and `room:competition:<id>`.
  - [x] Implement Zustand live store (`src/store/useLiveStore.ts`) for real-time score updates, Goal Flash border/banner triggers, null-safe event normalization, and probability/momentum ticks.
  - [x] Build crisp `#0D1117` / `#161B22` broadcast theme (`src/app/globals.css`), root layout (`src/app/layout.tsx`), `BroadcastHeader` + live score strip, `RollingNumber`, and `SpotlightMatchCard` with real live xG, minute badge, latest event snippet, club accent crests, and win-probability split bar (removed AI hero/KPI filler and glow effects).
  - [x] Build Matchday Scoreboard (`src/app/page.tsx`) with horizontal `Yesterday | Today | Tomorrow` date selector synced to `All | Live | Finished | Upcoming`, `International` league filter pill (matching `WC`, `UNL`, `INT`, `INTL`, `FWC`, `NL`, `Friendlies`), and collapsible competition headers.
  - [x] Stadium Night & Mobile UI Review Fixes (`globals.css`, `BroadcastHeader.tsx`, `SpotlightMatchCard.tsx`, `match/[id]/page.tsx`): removed redundant `LIVE WS` pill (keeping single `• N Live` badge), replaced stock-ticker `SCORES` marquee with sleek matchday quick-nav + floodlight hairline, added `#08100D`/`#0E1713`/`#1E2F27` stadium floodlight surfaces (`stadium-floodlight`, `stadium-surface`, `no-scrollbar`), enlarged team crests (`h-9 w-9`) and added `LIVE 68'`/`HT`/`FT`/kickoff status ribbons, replaced scrolling mobile nav with non-clipping 5-column mobile nav grid for `393px` viewports, and stacked Match Center club crests above full team names on `< sm` viewports.
  - [x] Build 5-tab Match Center (`src/app/match/[id]/page.tsx`): **Summary & Timeline**, **Lineups & Pitch** (clickable players opening `/player/[id]`), **Stats & xG** (side-by-side comparison bars), **ML Odds & Momentum** (Recharts curves), and **Table** (live competition standings).
  - [x] Build Competition Hub & interactive standings (`src/app/competition/[id]/page.tsx`) with clickable club links, `W D L W W` form badges, and league fixtures.
  - [x] Build Team Hub (`src/app/team/[id]/page.tsx`) with `GK`/`DEF`/`MID`/`FWD` grouped squad roster, recent form, and ELO trend chart.
  - [x] Build Cricbuzz/FotMob-style Player Profile & Stats Page (`src/app/player/[id]/page.tsx`) with bio, season telemetry cards, per-90 breakdown, and match log.
  - [x] Build Intel Feed (`src/app/news/page.tsx`) and live Scout Search (`src/app/search/page.tsx`).
  - [x] Match Center Visuals & Navigation Polish (`TacticalPitchSVG.tsx`, `ProbabilityMomentumChart.tsx`, `match/[id]/page.tsx`, `BroadcastHeader.tsx`, `useLiveStore.ts`, `globals.css`): added xG-sized shot-map coordinate markers with outcome colors, color-coded 0–10 live player rating pills + `★ POTM` badge, cumulative xG step comparison (`stepAfter` Recharts `LineChart`), `Ctrl+K` command-search modal trigger, and `localStorage`-persisted `spoilerMode` score blur/reveal guard (`useSocket.ts` untouched).
  - [x] Stage 3 strict opt-in demo mode, unified live counts & broadcast empty state (`.env.example`, `apps/web/src/lib/api.ts`, `apps/web/src/store/useLiveStore.ts`, and all 9 `demo-telemetry.ts` callers):
    - Exported `DEMO_MODE = process.env.NEXT_PUBLIC_DEMO_MODE === 'true'` (`false` default) from `src/lib/api.ts` and defaulted `useLiveStore.dataSource` to `'live'` when `!DEMO_MODE`.
    - Removed silent mock fallbacks and gated every `demo-telemetry.ts` reference strictly behind `DEMO_MODE` across all 9 files: `src/app/page.tsx`, `src/components/layout/BroadcastHeader.tsx`, `src/components/ui/SpotlightMatchCard.tsx`, `src/app/match/[id]/page.tsx`, `src/app/competition/[id]/page.tsx`, `src/app/team/[id]/page.tsx`, `src/app/player/[id]/page.tsx`, `src/app/news/page.tsx`, `src/app/search/page.tsx`.
    - Unified `BroadcastHeader.tsx` and `page.tsx` live counts using shared query key `['matches', 'live']` + `computeUnifiedLiveCount(liveGroups, matchOverrides)`.
    - Added non-intrusive `"Live feed unavailable — check API Gateway"` error banners with Retry actions on API failures (empty `[]` stays empty) and stadium-styled empty state on `page.tsx` with quick `All`/`Yesterday`/`Today`/`Tomorrow`/`Reset Filters` buttons.
    - **Verification:** `tsc --noEmit -p apps/web/tsconfig.json` exit `0`; `pnpm --filter @footstats/web build` exit `0` (Next.js `15.5.29`, all static & dynamic routes compiled cleanly).

---

## Phase 7: Production Hardening, CI/CD & Load Testing
- **Status:** Complete
- **File Manifest (Load ONLY these files for Phase 7):**
  - `.dockerignore`
  - `apps/api-gateway/Dockerfile`
  - `apps/web/Dockerfile`
  - `docker-compose.prod.yml`
  - `.github/workflows/ci.yml`
  - `scripts/load-test.js`
- **Checklist:**
  - [x] Multi-stage production `node:22-alpine` Dockerfiles with `turbo prune --docker` + `pnpm prune --prod --ignore-scripts`, non-root users, and container healthchecks (`apps/api-gateway/Dockerfile`, `apps/web/Dockerfile`, `.dockerignore`).
  - [x] Production Compose stack (`docker-compose.prod.yml`) wiring `api-gateway`, `web`, PostgreSQL 16, Redis 7, Redpanda, and Meilisearch on `footstats-net` with healthchecks, `service_healthy` dependencies, and persistent named volumes.
  - [x] GitHub Actions CI workflow (`.github/workflows/ci.yml`) on push/PR to `main`: ✅ green run [`#52732755083`](https://github.com/tijilgupta09/FootStats/actions/runs/52732755083) on `65853de` (`2026-12-30T10:39:47Z`, resolving `#51999802721` / `TS6305`) — pnpm cache, frozen install, clean-checkout composite `tsc -b --force` + `api-gateway` & `web` typechecks (zero `TS6305`), both provider unit test suites (`api-football.provider.test.ts` + `goal-api.provider.test.ts`, 38/38 passing), and Turborepo builds for `api-gateway` and `web`.
  - [x] k6 load test script (`scripts/load-test.js`) ramping VUs against `GET /api/v1/matches/live`, `GET /api/v1/competitions`, and Socket.io v4/WebSocket (`room:dashboard`) with `p(95) < 250ms` latency thresholds.
  - [x] Production Compose runtime health verification (`docker compose -f docker-compose.prod.yml up -d --build --wait --wait-timeout 180` + `docker compose -f docker-compose.prod.yml exec -T api-gateway node --import /app/esm-register.mjs /app/packages/db/dist/seed.js`):
    - **Container Health (`6/6 healthy`):** `footstats-postgres-prod` (`healthy`), `footstats-redis-prod` (`healthy`), `footstats-redpanda-prod` (`healthy`), `footstats-meilisearch-prod` (`healthy`), `footstats-api-gateway-prod` (`healthy`, `0.0.0.0:4000->4000`), `footstats-web-prod` (`healthy`, `0.0.0.0:3000->3000`).
    - **Seeded DB & Sanity Checks:** `9` countries, `9` competitions, `9` seasons, `44` teams seeded; `GET /api/v1/matches/live` → `200` (`4360` B), `GET /api/v1/competitions` → `200` (`3391` B), `GET /` (`web`) → `200` (`56948` B).
    - **Note:** `docker-compose.prod.yml` shares Compose project name `footstats` with dev, so bringing up prod recreated dev infra containers into `footstats-*-prod` using distinct `*_prod_data` volumes (`footstats-redpanda-console` flagged as orphan).
  - [x] k6 Load Test Execution (`docker run --rm --network footstats_footstats-net -v "c:\Users\tijil\FootStats\scripts:/scripts:ro" -e BASE_URL=http://api-gateway:4000 grafana/k6:latest run /scripts/load-test.js`, exit code `0`, `125` max VUs, `2m22.9s`):
    - **Checks:** `18858 / 18858` (**`100.00%`** passed, `0` failed) — `GET /api/v1/matches/live`, `GET /api/v1/competitions`, WS upgrade `101`, Socket.IO `room:dashboard`.
    - **`http_req_duration`:** `avg=2.43ms`, `med=2.29ms`, `p(90)=3.42ms`, **`p(95)=4.09ms`**, `max=25.01ms` (`<250ms` ✅).
    - **`live_matches_duration`:** `avg=2.54ms`, `med=2.39ms`, `p(90)=3.55ms`, **`p(95)=4.3ms`**, `max=25.01ms` (`<250ms` ✅).
    - **`competitions_duration`:** `avg=2.33ms`, `med=2.22ms`, `p(90)=3.27ms`, **`p(95)=3.87ms`**, `max=18.48ms` (`<250ms` ✅).
    - **`ws_connect_duration`:** `avg=4.68ms`, `med=3.5ms`, `p(90)=8ms`, **`p(95)=13ms`**, `max=38ms` (`<250ms` ✅).
    - **Errors & Throughput:** `http_req_failed=0.00%` (`0/9102`, `<1%` ✅), `http_error_rate=0.00%` (`0/9102`, `<1%` ✅), `ws_error_rate=0.00%` (`0/327`, `<5%` ✅), `http_reqs=9102` (`63.69/s`), `ws_events_received=5464` (`38.23/s`), `ws_sessions=342` (`15s` avg), `data_received=43 MB` (`299 kB/s`).

---

## ✅ Resolved Bugs
| Bug ID | Phase | File(s) | Resolution |
| :--- | :--- | :--- | :--- |
| RES-001 | Phase 1 | `packages/shared-types/src/api.ts`, `packages/shared-types/src/websocket.ts` | Eliminated duplicate type definitions across `api.ts` and `websocket.ts`. |
| RES-002 | Phase 2 | `packages/db/migrations/002_ml_schema.sql` | Added `momentum_home`, `momentum_away`, `pressure_home`, `pressure_away`, and `dominant_team` columns to `match_momentum_ticks` with idempotent checks. |
| RES-003 | Phase 2 | `packages/db/migrations/002_ml_schema.sql` | Added `UNIQUE(match_id, time)` constraint on `match_probability_ticks` and `match_momentum_ticks` for safe `ON CONFLICT` deduplication during Kafka bursts. |
| RES-004 | Phase 3 | `apps/api-gateway/src/ingestion/news-poll.worker.ts` | Mapped `image_url` -> `thumbnail_url`, `related_team_ids` -> `tagged_team_ids`, `related_player_ids` -> `tagged_player_ids`, and formatted PostgreSQL array literals (`'{uuid1,uuid2}'`). |
| RES-005 | Phase 3 | `apps/api-gateway/src/ingestion/consumers.ts` | Updated standings upsert queries to include `group_name` default `''` matching `UNIQUE(competition_id, season_id, COALESCE(group_name, ''), team_id)` and removed manual insertion of generated column `goal_difference`. |
| RES-006 | Phase 3 | `apps/api-gateway/src/ingestion/fixture-sync.worker.ts` | Enforced non-null `season_id` checks before upserting fixtures. |
| RES-007 | Phase 3 | `apps/api-gateway/src/ingestion/mock.provider.ts`, `packages/db/src/seed.ts` | Aligned Ligue 1 and Bundesliga team IDs/codes with seed records (`OM`, `ASM`, `LYO`, `NIC`, `STU`). |
| RES-008 | Phase 4 | `apps/api-gateway/src/ml/*` | Implemented all Poisson, Dixon-Coles, live probability convolution, and momentum calculations natively in TypeScript (no external Python service required). |
| RES-009 | Phase 4 | `apps/api-gateway/src/ml/poisson.ts` | Re-normalized scoreline matrix after Dixon-Coles low-scoring adjustments to maintain exact unit probability distribution ($\sum P = 1.0$). |
| RES-010 | Phase 4 | `apps/api-gateway/src/ml/live-probability.ts` | Handled near-FT edge cases ($\text{elapsed minutes} \ge 90$) so $\lambda_{\text{remaining}} \to 0$ cleanly reflects the final score without probability distortion. |
| RES-011 | Phase 3 | `apps/api-gateway/src/ingestion/live-poller.worker.ts`, `apps/api-gateway/src/ingestion/consumers.ts` | Propagated `providerName` through Kafka `MATCH_STATE_DELTA` and `MATCH_EVENTS` payloads and replaced hardcoded `provider_ids->>'mock'` and `id = $1` with `id::text = $1 OR provider_ids->>$2 = $1` so external providers do not trigger UUID cast errors. |
| RES-012 | Phase 3 | `apps/api-gateway/src/ingestion/fixture-sync.worker.ts`, `apps/api-gateway/src/ingestion/standings-sync.worker.ts` | Replaced SQL string interpolation (`provider_ids->>'${providerName}'`) with parameterized query `provider_ids->>$1 = $2` and added case-insensitive team/competition name fallback when `entity_aliases` is absent. |
| RES-013 | Phase 2 | `packages/db/migrations/001_foundation.sql` | Replaced invalid table-level `UNIQUE(competition_id, season_id, COALESCE(group_name, ''), team_id)` expression constraint (SQLSTATE 42601, pos 12685) with `CREATE UNIQUE INDEX idx_standings_unique` and changed `idx_matches_date` expression to `((kickoff_at AT TIME ZONE 'UTC')::date)` for PostgreSQL 16 `IMMUTABLE` index compliance. |
| RES-014 | Phase 5 | `apps/api-gateway/src/server.ts` | Replaced invalid `createServer(app.server)` wrapper (which caused HTTP requests to hang) by attaching Socket.io directly to Fastify's `app.server` and binding via `await app.listen(...)`. |
| RES-015 | Phase 5 | `apps/api-gateway/src/routes/matches.ts` | Registered `GET /api/v1/matches/by-date` alongside `/date/:date` (before `/:id`) and aligned SQL date predicate to `(m.kickoff_at AT TIME ZONE 'UTC')::date = $1`. |
| RES-016 | Phase 5 | `scripts/smoke-test.ts` | Resolved monorepo dependencies via `createRequire`, updated seeded team threshold to `38`, added native Socket.io v4 WebSocket fallback, fixed Kafka roundtrip offset race (`fromBeginning: true`), fixed competition-grouped `matchId` extraction with DB fallback, and added checks for `/predictions/probability-ticks/:id` and `/predictions/momentum/:id`. |
| BUG-001 | Phase 3 | `apps/api-gateway/src/ingestion/consumers.ts` | Added `resolveTeamId`, `resolveCompetitionId`, and `resolveSeasonId` (via UUID check, `entity_aliases`, and `teams`/`competitions` fallback on `code`, `metadata->'provider_ids'`, `name`, `short_name`) in `handleStandingsUpdate` so team/competition codes resolve to valid UUIDs before upserting `standings`. |
| BUG-002 | Phase 3 | `apps/api-gateway/src/ingestion/consumers.ts`, `apps/api-gateway/src/ingestion/live-poller.worker.ts`, `apps/api-gateway/src/ingestion/mock.provider.ts` | Added `upsertLiveMatch` with advisory-locked `UPDATE` -> `INSERT` fallback for unseen live matches, invoked it on initial delta in `live-poller.worker.ts` before `MATCH_EVENTS`/`ML_INFERENCE_TRIGGER` publishing, added event deduplication in `handleMatchEvent`, and delayed `MockDataProvider` `FT` cleanup by one tick so `FT` transitions persist to PostgreSQL. |
| BUG-003 | Phase 4 | `apps/api-gateway/src/ml/inference.consumer.ts` | Replaced `WHERE m.id = $1 OR m.provider_ids->>'mock' = $1` with `m.id::text = $1` plus parameterized `$2::text` `providerName` lookup (`m.provider_ids->>$2 = $1` or `jsonb_each_text(m.provider_ids)` fallback when `providerName` is omitted), eliminating SQLSTATE `42883` (`operator does not exist: text = uuid`). |
| BUG-004 | Phase 4 | `apps/api-gateway/src/ml/poisson.ts` | Replaced absolute `ELO_REF = 1500` / `ELO_SCALE = 400` factors in `calculateExpectedGoals` with symmetric relative Elo adjustment (`eloDiff = home.elo - away.elo`, `ELO_GOAL_SCALE = 1200`), preventing high-Elo matchups from saturating both lambdas at the `5.0` upper clamp. |
| BUG-005 | Phase 6 | `apps/web/src/lib/api.ts`, `apps/web/src/components/ui/SpotlightMatchCard.tsx`, `apps/web/src/app/match/[id]/page.tsx` | Added comprehensive snake_case/camelCase API response normalizer in `src/lib/api.ts` (unwrapping `matches/:id` joined columns, `predictions/*/ticks`, `competitions/:id/fixtures`, `teams/:id`, `players/:id`, `news`, and `search`), replaced static `38%/28%/34%` & `45%/25%/30%` fallbacks with real ML / dynamic Poisson probabilities, and added null-safe event type normalization (`ev.eventType ?? ev.event_type ?? 'EVENT'`) to fix `TypeError: Cannot read properties of undefined (reading 'replace')`. |
| BUG-006 | Phase 6 | `apps/web/src/app/match/[id]/page.tsx`, `apps/web/src/lib/api.ts`, `apps/web/src/lib/demo-telemetry.ts`, `apps/web/src/components/ui/TacticalPitchSVG.tsx` | Added `reconcileMatchLineupsWithSquads` and parallel team profile fetching in `MatchCenterPage` plus per-club `DEMO_SQUADS` so `TacticalPitchSVG` and `LINEUPS & XI` display actual players matching home/away `team_id`s with clickable player links. |
| BUG-007 | Phase 6 | `apps/web/src/app/competition/[id]/page.tsx`, `apps/web/src/app/team/[id]/page.tsx`, `apps/web/src/app/player/[id]/page.tsx`, `apps/web/src/app/news/page.tsx`, `apps/web/src/app/search/page.tsx` | Implemented all missing Phase 6 routes (Competition Hub, Team Hub, Cricbuzz/FotMob-style Player Profile, News Intel Feed, and Scout Search) to eliminate 404s. |
| BUG-008 | Phase 7 | `apps/api-gateway/Dockerfile`, `apps/web/Dockerfile` | Replaced `turbo run build --filter=...` in pruned builder stages with `pnpm exec tsc -b packages/shared-types [packages/db] --force && pnpm --filter @footstats/<app> build`, resolving clean-checkout `TS6305` errors. |
| BUG-009 | Phase 7 | `apps/api-gateway/Dockerfile` | Added native Node 22 ESM resolver hook (`/app/esm-loader.mjs` + `/app/esm-register.mjs`) mapping `@footstats/shared-types` and `@footstats/db` to `dist/index.js` and resolving extensionless relative imports (`.js` / `/index.js`), fixing `ERR_MODULE_NOT_FOUND` crash-loop under `node dist/server.js`. |
| BUG-010 | Phase 7 | `docker-compose.prod.yml` | Mounted `./packages/db/migrations:/docker-entrypoint-initdb.d:ro` for fresh prod Postgres initialization and added `DATABASE_HOST`, `DATABASE_PORT`, `DATABASE_NAME`, `DATABASE_USER`, `DATABASE_PASSWORD`, `REDIS_HOST`, and `REDIS_PORT` matching `config.js`/`connection.js`, fixing `ECONNREFUSED 127.0.0.1:5432` / Redis errors and REST 500s. |
| BUG-011 | Phase 3 | `apps/api-gateway/src/ingestion/goal-api.provider.ts`, `apps/api-gateway/src/ingestion/goal-api.provider.test.ts` | Replaced guessed endpoints with verified GOAL API v1 routes (`GOAL_API_ROUTES`: `/fixtures/live`, `/fixtures/date/:date`, `/fixtures/:id/events`, `/fixtures/:id/lineups`, `/fixtures/:id/predictions`, `/leagues`, `/standings/:leagueId`, `/teams`, `/players`, `/news`), replaced `/health` check with `/leagues`, added v1 flat fixture field mapping, switched `DEFAULT_GOAL_API_AUTH_SCHEME` to `'bearer'` (`Authorization: Bearer`), and added IETF `ratelimit-remaining` parsing. Verified `44/44` offline tests, `tsc --noEmit` exit `0`, and live `GET https://api.goal-api.com/v1/fixtures/live` HTTP `200` (`10/10` live matches normalized, `x-ratelimit-remaining: 999/1000` daily, `ratelimit-remaining: 179999/180000` per-15m). |
| BUG-012 | Phase 1 | `apps/api-gateway/src/config.ts` | Replaced bare `import 'dotenv/config'` (which only checked `apps/api-gateway/.env`) with explicit monorepo root `.env` resolution via `dirname(fileURLToPath(import.meta.url))` → `../../../.env` with `process.cwd()/.env` fallback, stopping silent fallback to `MockDataProvider`. Cleared `615` stale `mock` rows from PostgreSQL `matches` and verified `createDataProvider().name === 'api-football'` from `apps/api-gateway` cwd. |
| BUG-013 | Phase 3 | `apps/api-gateway/src/config.ts`, `apps/api-gateway/src/ingestion/provider.factory.ts`, `apps/api-gateway/src/ingestion/goal-api.provider.ts`, `apps/api-gateway/src/ingestion/api-football.provider.ts`, `apps/api-gateway/src/ingestion/standings-sync.worker.ts`, `apps/api-gateway/src/ingestion/index.ts`, `apps/api-gateway/src/ingestion/goal-api.provider.test.ts`, `apps/api-gateway/src/ingestion/api-football.provider.test.ts` | Changed `DATA_PROVIDER_FALLBACK_MOCK` default to `false` for non-mock providers (`describeProviderSelection` logged at startup), isolated `FallbackDataProvider` circuit breakers per operation key (`live`/`fixtures`/`standings`/`news`/`events`), excluded non-429 4xx errors via `isCircuitBreakerFailure` + `NonRetryableProviderError.statusCode`, added 24h-cached `/v1/leagues` resolver in `GoalApiProvider.resolveLeagueId` with graceful `[]` return on unmapped/404 standings, propagated `providerName` in `standings-sync.worker.ts` Kafka payload, and hardened `matchPeriod` precedence over legacy `match_live`. Verified `47/47` provider unit tests passing and `tsc --noEmit -p apps/api-gateway/tsconfig.json` exit `0`. |

---

## Reference: End-to-End Architecture

### End-to-End System Architecture & Data Flow
```
                     ┌───────────────────────────────────────┐
                     │ Data Provider (Mock / External APIs)  │
                     └───────────────────┬───────────────────┘
                                         │
                         Live Poll (5s)  │ Fixture/Standings/News
                                         ▼
                     ┌───────────────────────────────────────┐
                     │     BullMQ Ingestion Workers          │
                     │  - live-poller.worker (5s)            │
                     │  - fixture-sync.worker (5m)           │
                     │  - standings-sync.worker (5m)         │
                     │  - news-poll.worker (2m)              │
                     │  - state-diff (FNV-1a hash engine)    │
                     └───────────────────┬───────────────────┘
                                         │
                  Kafka Event Bus (Topics: raw, state.delta, events, ml.trigger)
                                         │
        ┌────────────────────────────────┴───────────────────────────────┐
        ▼                                                                ▼
┌─────────────────────────────────┐                    ┌─────────────────────────────────┐
│     Kafka Database Consumers    │                    │   ML Inference Engine Consumer  │
│  - Match state delta to DB      │                    │  - Poisson / Dixon-Coles        │
│  - Match events persistence     │                    │  - In-game Live Win Prob        │
│  - Standings table upsert       │                    │  - Momentum & Pressure Index    │
└────────────────┬────────────────┘                    └────────────────┬────────────────┘
                 │                                                      │
                 ▼                                                      ▼
     PostgreSQL 16 Database                                PostgreSQL Time-Series Ticks
     (Relational + JSONB stats)                             - match_probability_ticks
                 │                                          - match_momentum_ticks
                 ▼                                                      │
     Redis Hot Cache & Pub/Sub Channels ◄───────────────────────────────┘
     (channel:dashboard, channel:match:<id>, channel:match:<id>:predictions)
                 │
                 ▼
     Socket.io Real-Time Gateway & Fastify REST API
     (Rooms: room:dashboard, room:match:<id>, room:competition:<id>)
                 │                                                      ▲
                 │ WebSocket Events (scores, flash banners, ticks)      │ REST API (/api/v1/*)
                 ▼                                                      │
┌────────────────────────────────────────────────────────────────────────┴──────┐
│                   apps/web (Next.js 15 / React 19 Frontend)                   │
│  - TanStack Query + Typed REST Client (src/lib/api.ts)                        │
│  - Socket.io Client & useSocket Hook + Zustand useLiveStore                   │
│  - Views: Dashboard (/), Match Center (/match/[id]), Competition Hub,         │
│           Team Profile (/team/[id]), News (/news), Search (/search)           │
└───────────────────────────────────────────────────────────────────────────────┘
```
