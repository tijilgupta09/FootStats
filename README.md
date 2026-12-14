# FootStats

Real-time football analytics, live match telemetry, and probabilistic prediction platform built as a Turborepo monorepo.

## Tech Stack

- **Monorepo & Tooling:** Turborepo, pnpm workspaces, TypeScript
- **Databases & Search:** PostgreSQL 16 (with TimescaleDB compatibility & `pg_trgm` fuzzy search), Redis (command caching & Pub/Sub), Meilisearch
- **Streaming & Queues:** Redpanda / Kafka event bus, BullMQ periodic workers
- **Backend & Real-Time Gateway:** Fastify REST API (`apps/api-gateway`), Socket.io WebSocket gateway
- **ML & Probability Engine:** Native TypeScript engine (Poisson / Dixon-Coles pre-match model, live win-probability convolution, exponential-decay momentum & pressure index)
- **Frontend (Planned — Phase 6):** Next.js 15 (App Router), React 19, Tailwind CSS, shadcn/ui, TanStack Query, Zustand, Socket.io client, Recharts

---

## End-to-End Architecture (Phases 1–6)

```
Data Provider (Mock / External APIs)
  │
  ▼
BullMQ Ingestion Workers (apps/api-gateway/src/ingestion/)
  ├── live-poller.worker (5s) & state-diff (FNV-1a hashing)
  ├── fixture-sync.worker (5m)
  ├── standings-sync.worker (5m)
  └── news-poll.worker (2m)
  │
  ▼
Kafka Event Bus (raw.telemetry, match.state.delta, match.events, ml.inference.trigger, standings.update, news.ingested)
  │
  ├──► Kafka DB Consumers ──► PostgreSQL 16 (Relational + JSONB)
  │                                  │
  └──► ML Inference Consumer         │
       (Poisson, Live Win Prob,      │
        Momentum & Pressure)         │
         │                           │
         ▼                           ▼
       PostgreSQL Time-Series ──► Redis Hot Cache & Pub/Sub
       (probability & momentum    (channel:dashboard, channel:match:<id>,
        ticks)                     channel:match:<id>:predictions)
                                     │
                                     ▼
       Fastify REST API & Socket.io Real-Time Gateway
       (Rooms: room:dashboard, room:match:<id>, room:competition:<id>)
                                     │
                                     ▼
       apps/web (Next.js 15 / React 19 Frontend — Phase 6)
```

### Phase Breakdown

1. **Phase 1 — Monorepo, Infrastructure & Shared Contracts:** Turborepo + pnpm workspace setup, Docker Compose services, `@footstats/shared-types`, Kafka topic orchestration, Redis dual-client cache/Pub/Sub, and Socket.io gateway.
2. **Phase 2 — Database Schema, Migrations & Seeding:** PostgreSQL 16 relational & time-series schema (`001_foundation.sql`, `002_ml_schema.sql`), `pg_trgm` indexing, and seed data for 6 major competitions (Premier League, La Liga, Serie A, Bundesliga, Ligue 1, Champions League).
3. **Phase 3 — Data Ingestion & Background Workers:** `DataProvider` interface, `MockDataProvider`, `ApiFootballProvider` with rate limiting & circuit-breaker `FallbackDataProvider`, FNV-1a state diffing, BullMQ workers, and Kafka consumers.
4. **Phase 4 — ML Inference & Probability Engine:** Native TypeScript Poisson / Dixon-Coles pre-match model, live win-probability convolution, momentum & territorial pressure indexing, and `footstats-ml-inference` Kafka consumer.
5. **Phase 5 — REST API Gateway & Verification:** Fastify endpoints (`/api/v1/matches/*`, `/api/v1/competitions/*`, `/api/v1/teams/:id`, `/api/v1/players/:id`, `/api/v1/news`, `/api/v1/search`, `/api/v1/predictions/*`) and end-to-end verification via `scripts/smoke-test.ts`.
6. **Phase 6 — Next.js Web Frontend & Real-Time UI (`apps/web`):** Next.js 15 App Router UI consuming `@footstats/shared-types`, Fastify REST APIs, and Socket.io rooms for live dashboard, match center, competition hub, team profile, news, and global search.

---

## Quick-Start Local Setup

1. **Install dependencies:**
   ```bash
   pnpm install
   ```

2. **Configure environment variables:**
   Copy `.env.example` to `.env` and adjust values as needed (see [Environment Variables](#environment-variables)).

3. **Start infrastructure services:**
   ```bash
   docker-compose up -d
   ```

4. **Run database migrations & seed initial data:**
   ```bash
   pnpm db:migrate
   pnpm db:seed
   ```

5. **Run the API Gateway & ingestion/ML workers:**
   Start `apps/api-gateway` using your workspace dev script (see `apps/api-gateway/package.json`).

6. **Typecheck & run end-to-end smoke test:**
   ```bash
   tsc --noEmit -p apps/api-gateway/tsconfig.json
   npx tsx scripts/smoke-test.ts
   ```

---

## Environment Variables

Refer to `.env.example` for the full list of infrastructure and service variables. Key data-provider settings:

| Variable | Description |
| :--- | :--- |
| `DATA_PROVIDER` | Provider selection mode (e.g., `auto` to use external API when configured with fallback, or mock mode when running offline). |
| `API_FOOTBALL_KEY` | API key for external sports data via `ApiFootballProvider` (`apps/api-gateway/src/ingestion/api-football.provider.ts`). When omitted, the ingestion pipeline falls back to `MockDataProvider`. |

---

## Project Status

| Phase | Scope | Status |
| :--- | :--- | :--- |
| **Phase 1** | Monorepo, Infrastructure & Shared Contracts | Complete |
| **Phase 2** | Database Schema, Migrations & Seeding | Complete |
| **Phase 3** | Data Ingestion & Background Workers | Complete (Unit Tested; Live API Key / Docker Env Verification Pending) |
| **Phase 4** | ML Inference & Probability Engine | Code Complete & Integrated (Dixon-Coles dynamic calibration & `team_season_ratings` worker pending) |
| **Phase 5** | REST API Gateway & Verification | Verified (Ready for full ML E2E re-run on `scripts/smoke-test.ts`) |
| **Phase 6** | Next.js Web Frontend & Real-Time UI (`apps/web`) | Not Started (Ready to Scaffold) |

See [PROGRESS.md](PROGRESS.md) for detailed checklists, file manifests, and active/resolved issue tracking.
