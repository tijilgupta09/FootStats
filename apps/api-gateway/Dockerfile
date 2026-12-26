# ═══════════════════════════════════════════════════════════════
# FootStats API Gateway — Multi-Stage Production Dockerfile
# Base: node:22-alpine + pnpm workspace pruning via Turborepo
# ═══════════════════════════════════════════════════════════════

FROM node:22-alpine AS base
RUN apk add --no-cache libc6-compat
ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"
RUN corepack enable && corepack prepare pnpm@9.15.0 --activate

# ─── Stage 1: Prune monorepo to @footstats/api-gateway graph ──
FROM base AS pruner
WORKDIR /app
RUN npm install -g turbo@2.3.0
COPY . .
RUN turbo prune @footstats/api-gateway --docker

# ─── Stage 2: Install deps, build workspace, prune devDeps ────
FROM base AS builder
WORKDIR /app
COPY --from=pruner /app/out/json/ .
COPY --from=pruner /app/out/pnpm-lock.yaml ./pnpm-lock.yaml
RUN pnpm install --frozen-lockfile

COPY --from=pruner /app/out/full/ .
COPY tsconfig.base.json ./tsconfig.base.json
RUN pnpm exec turbo run build --filter=@footstats/api-gateway...
RUN pnpm prune --prod --ignore-scripts

# ─── Stage 3: Minimal production runtime ──────────────────────
FROM node:22-alpine AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV PORT=4000
ENV HOST=0.0.0.0

RUN addgroup --system --gid 1001 nodejs && adduser --system --uid 1001 footstats

COPY --from=builder --chown=footstats:nodejs /app/package.json ./package.json
COPY --from=builder --chown=footstats:nodejs /app/pnpm-workspace.yaml ./pnpm-workspace.yaml
COPY --from=builder --chown=footstats:nodejs /app/node_modules ./node_modules
COPY --from=builder --chown=footstats:nodejs /app/packages/shared-types ./packages/shared-types
COPY --from=builder --chown=footstats:nodejs /app/packages/db ./packages/db
COPY --from=builder --chown=footstats:nodejs /app/apps/api-gateway/package.json ./apps/api-gateway/package.json
COPY --from=builder --chown=footstats:nodejs /app/apps/api-gateway/dist ./apps/api-gateway/dist
COPY --from=builder --chown=footstats:nodejs /app/apps/api-gateway/node_modules ./apps/api-gateway/node_modules

USER footstats
WORKDIR /app/apps/api-gateway

EXPOSE 4000

HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=5 \
  CMD node -e "const p=process.env.PORT||4000;fetch('http://127.0.0.1:'+p+'/health').then(r=>r.ok?process.exit(0):fetch('http://127.0.0.1:'+p+'/api/v1/competitions').then(r2=>process.exit(r2.ok?0:1))).catch(()=>process.exit(1))"

CMD ["node", "dist/server.js"]
