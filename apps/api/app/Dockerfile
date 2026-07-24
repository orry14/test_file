# syntax=docker/dockerfile:1

##
# Ropeteam API — production container image.
#
# Build context is this directory (`app/`), NOT the repository root: the
# lockfile, the manifest and `src/` all live here, and Railway's service is
# configured with Root Directory = `app` for the same reason.
#
# Four stages. The ordering is deliberate — the inputs that change least often
# are copied first, so editing a controller re-runs `pnpm build` (seconds) and
# reuses the installed dependency graph (minutes). Copying `src/` before
# installing would throw that cache away on every commit.
#
# Why `deps` and `prod-deps` are separate installs of the same lockfile rather
# than one install that gets pruned: the build needs the Nest CLI + TypeScript,
# the runtime must not ship them. Two `--frozen-lockfile` installs are
# reproducible and run in parallel under BuildKit; unpicking devDependencies out
# of an already-linked pnpm store afterwards is neither.
##

ARG NODE_VERSION=22-slim

# ── base ─────────────────────────────────────────────────────────────────────
# Shared toolchain layer: Node + a pinned pnpm. Both dependency stages and the
# build stage descend from here so they can never disagree about pnpm's version.
FROM node:${NODE_VERSION} AS base

# package.json carries no "packageManager" field, so corepack has nothing to
# infer from and we pin the version here instead. Keep this in step with the
# pnpm that produced pnpm-lock.yaml (lockfileVersion 9.0 — pnpm 9/10): a
# mismatched major makes `--frozen-lockfile` fail the build loudly, which is
# exactly what we want over silently resolving a different dependency graph.
ENV PNPM_VERSION=10.15.1 \
    COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable && corepack prepare pnpm@${PNPM_VERSION} --activate

WORKDIR /app

# ── deps ─────────────────────────────────────────────────────────────────────
# Full dependency graph (prod + dev) — only the build stage uses it.
FROM base AS deps

# pnpm-workspace.yaml belongs in this layer even though there are no workspace
# packages: pnpm 10 reads its install settings from that file rather than
# .npmrc (`allowBuilds`, `minimumReleaseAge`, `verifyDepsBeforeRun`), and
# leaving it out changes install behaviour — most visibly, the AWS SES SDK's
# very recently published packages get rejected by the release-age policy.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile

# ── prod-deps ────────────────────────────────────────────────────────────────
# Runtime-only dependency graph. Same pinned lockfile, minus devDependencies.
FROM base AS prod-deps

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile --prod

# ── build ────────────────────────────────────────────────────────────────────
FROM deps AS build

COPY tsconfig.json tsconfig.build.json nest-cli.json ./
COPY src ./src

# `nest build` is tsc plus nest-cli's asset step, which copies src/config/*.json
# into build/config/. `src/config/coder*.json` is excluded by .dockerignore on
# purpose: it is the local secrets file, and an image that baked it in would
# hand every registry reader a set of live credentials.
RUN pnpm build

# ── runtime ──────────────────────────────────────────────────────────────────
# Nothing from the build toolchain survives into this stage — no pnpm, no
# TypeScript, no source, no lockfile. Just Node, the production modules, and
# the emitted JavaScript.
FROM node:${NODE_VERSION} AS runtime

LABEL org.opencontainers.image.title="ropeteam-api" \
      org.opencontainers.image.description="Ropeteam API — NestJS backend (email + OTP auth)" \
      org.opencontainers.image.licenses="UNLICENSED"

# TCENV is baked because this image only ever exists to be a production
# deployment, and the config loader defaults to 'coder' — which would look for
# the local-dev coder.json that we deliberately never copy in, and fail boot
# with a confusing "file not found" instead of an honest config error. Railway
# sets TCENV explicitly anyway; this only decides how a bare `docker run`
# behaves. PORT is a default, not a decision: Railway injects its own and
# config.service.ts reads process.env.PORT ahead of the config value.
ENV NODE_ENV=production \
    TCENV=production \
    PORT=3000

WORKDIR /app

# node:*-slim already ships an unprivileged `node` user (uid 1000) — use it
# rather than minting one. Everything is owned by that user and nothing in the
# image needs to be written at runtime, so a compromised request handler has no
# writable code to modify.
COPY --from=prod-deps --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/build ./build
# Carried for its "type": "module" field, and only for that: without it Node
# parses build/*.js as CommonJS and main.js dies on its first line with
# "SyntaxError: Cannot use import statement outside a module".
COPY --chown=node:node package.json ./

USER node

EXPOSE 3000

# Railway probes over HTTP using `healthcheckPath` in railway.json and ignores
# this directive entirely; it exists so `docker run` and compose report honest
# container health locally. Node's global fetch keeps the image free of curl.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "const p=process.env.PORT||3000;fetch('http://127.0.0.1:'+p+'/health/liveness').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]

# The literal command behind `pnpm start:prod`, invoked directly. Going through
# pnpm (or a shell) would put a wrapper process at PID 1, and Railway's SIGTERM
# on redeploy would kill that wrapper instead of Node — Nest's shutdown hooks
# (Postgres pool drain, TTL reaper timers) would never run and in-flight
# requests would be cut. Exec form, so Node itself is PID 1 and receives the
# signal. The heap cap keeps V8 collecting rather than letting the platform
# OOM-kill the container; --expose-gc matches start:prod so the container and a
# local production run behave identically.
CMD ["node", "--max-old-space-size=512", "--expose-gc", "build/main.js"]
