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
RUN pnpm exec tsc -b packages/shared-types packages/db --force && pnpm --filter @footstats/api-gateway build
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

RUN cat <<'EOF' > /app/esm-loader.mjs
import { existsSync, statSync } from 'node:fs';
import { dirname, resolve as pathResolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const WORKSPACE_DIST = {
  '@footstats/shared-types': '/app/packages/shared-types/dist/index.js',
  '@footstats/db': '/app/packages/db/dist/index.js',
};

export async function resolve(specifier, context, nextResolve) {
  if (WORKSPACE_DIST[specifier] && existsSync(WORKSPACE_DIST[specifier])) {
    return nextResolve(pathToFileURL(WORKSPACE_DIST[specifier]).href, context);
  }
  try {
    return await nextResolve(specifier, context);
  } catch (err) {
    if (
      (specifier.startsWith('./') || specifier.startsWith('../')) &&
      context.parentURL &&
      context.parentURL.startsWith('file://')
    ) {
      const baseDir = dirname(fileURLToPath(context.parentURL));
      const target = pathResolve(baseDir, specifier);
      if (existsSync(target + '.js')) {
        return nextResolve(pathToFileURL(target + '.js').href, context);
      }
      if (existsSync(target) && statSync(target).isDirectory() && existsSync(pathResolve(target, 'index.js'))) {
        return nextResolve(pathToFileURL(pathResolve(target, 'index.js')).href, context);
      }
    }
    throw err;
  }
}
EOF
RUN printf "import { register } from 'node:module';\nregister('/app/esm-loader.mjs', import.meta.url);\n" > /app/esm-register.mjs \
  && chown footstats:nodejs /app/esm-loader.mjs /app/esm-register.mjs

USER footstats
WORKDIR /app/apps/api-gateway

EXPOSE 4000

HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=5 \
  CMD node -e "const p=process.env.PORT||4000;fetch('http://127.0.0.1:'+p+'/health').then(r=>r.ok?process.exit(0):fetch('http://127.0.0.1:'+p+'/api/v1/competitions').then(r2=>process.exit(r2.ok?0:1))).catch(()=>process.exit(1))"

CMD ["node", "--import", "/app/esm-register.mjs", "dist/server.js"]
