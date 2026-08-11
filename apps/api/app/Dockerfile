# syntax=docker/dockerfile:1

##
# Ropeteam API — production container image.
#
# Build context is the MONOREPO ROOT, not this directory: the api depends on
# the @ropeteam/contracts workspace package (it exports runtime constants, not
# just types), so the lockfile, workspace manifest and packages/ must be in
# context. Railway's service points at the repo root with
# dockerfilePath = apps/api/app/Dockerfile (see railway.json at the root).
#
# Stage ordering is deliberate — the inputs that change least often are copied
# first, so editing a controller re-runs `pnpm build` (seconds) and reuses the
# installed dependency graph (minutes). The install stages copy every workspace
# package.json because the root lockfile's importers cover all of them —
# a missing one fails --frozen-lockfile loudly, which beats silently resolving
# a different graph.
##

ARG NODE_VERSION=22-slim

# ── base ─────────────────────────────────────────────────────────────────────
# Shared toolchain layer: Node + a pinned pnpm. Both dependency stages and the
# build stage descend from here so they can never disagree about pnpm's version.
FROM node:${NODE_VERSION} AS base

ENV PNPM_VERSION=10.15.1 \
    COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable && corepack prepare pnpm@${PNPM_VERSION} --activate

WORKDIR /app

# Workspace manifests — one COPY layer shared by both install stages.
FROM base AS manifests
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/contracts/package.json packages/contracts/
COPY packages/core/package.json packages/core/
COPY packages/ui/package.json packages/ui/
COPY apps/api/app/package.json apps/api/app/
COPY apps/web/app/package.json apps/web/app/
COPY apps/desktop/app/package.json apps/desktop/app/

# ── deps ─────────────────────────────────────────────────────────────────────
# Full graph (prod + dev) for the api and its workspace deps — build stage only.
FROM manifests AS deps
RUN pnpm install --frozen-lockfile --filter ropeteam-api...

# ── prod-deps ────────────────────────────────────────────────────────────────
# Runtime-only graph. Same pinned lockfile, minus devDependencies.
FROM manifests AS prod-deps
RUN pnpm install --frozen-lockfile --prod --filter ropeteam-api...

# ── build ────────────────────────────────────────────────────────────────────
FROM deps AS build

COPY packages/contracts/tsconfig.json packages/contracts/
COPY packages/contracts/src packages/contracts/src
RUN pnpm --filter @ropeteam/contracts build

COPY apps/api/app/tsconfig.json apps/api/app/tsconfig.build.json apps/api/app/nest-cli.json apps/api/app/
COPY apps/api/app/src apps/api/app/src

# `nest build` is tsc plus nest-cli's asset step, which copies src/config/*.json
# into build/config/. `src/config/coder*.json` is excluded by .dockerignore at
# the repo root on purpose: it is the local secrets file.
RUN pnpm --filter ropeteam-api build

# ── runtime ──────────────────────────────────────────────────────────────────
# Nothing from the build toolchain survives into this stage — no pnpm, no
# TypeScript, no source, no lockfile. Just Node, the production modules, the
# built contracts package, and the emitted JavaScript.
FROM node:${NODE_VERSION} AS runtime

LABEL org.opencontainers.image.title="ropeteam-api" \
      org.opencontainers.image.description="Ropeteam API — NestJS backend (email + OTP auth)" \
      org.opencontainers.image.licenses="UNLICENSED"

ENV NODE_ENV=production \
    TCENV=production \
    PORT=3000

WORKDIR /app

# The pnpm layout must survive intact: apps/api/app/node_modules holds symlinks
# into /app/node_modules/.pnpm and into /app/packages/contracts, so all three
# trees are copied at their original paths. @ropeteam/contracts ships its
# package.json + dist only — its source stayed in the build stage.
COPY --from=prod-deps --chown=node:node /app/node_modules ./node_modules
COPY --from=prod-deps --chown=node:node /app/apps/api/app/node_modules ./apps/api/app/node_modules
COPY --from=prod-deps --chown=node:node /app/packages/contracts/package.json ./packages/contracts/package.json
COPY --from=build --chown=node:node /app/packages/contracts/dist ./packages/contracts/dist
COPY --from=build --chown=node:node /app/apps/api/app/build ./apps/api/app/build
# Carried for its "type": "module" field, and only for that.
COPY --chown=node:node apps/api/app/package.json ./apps/api/app/

USER node

WORKDIR /app/apps/api/app

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "const p=process.env.PORT||3000;fetch('http://127.0.0.1:'+p+'/health/liveness').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]

# Exec form so Node is PID 1 and receives Railway's SIGTERM — Nest's shutdown
# hooks (Postgres pool drain, TTL reaper timers) must run on redeploy.
CMD ["node", "--max-old-space-size=512", "--expose-gc", "build/main.js"]
