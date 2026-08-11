# ropeteam

Monorepo for the Ropeteam product — merged from three repos on 11 Aug 2026 with
full history rewritten into place (`git filter-repo`), previously
`ropeteam-app`, `ropeteam-ui`, `ropeteam-api`. Per-file log and blame work
across the merge as if everything always lived here.

## Map

| Path | What | Was | Deploys via |
|---|---|---|---|
| `apps/desktop/app` | Electron desktop app (`ropeteam`) | ropeteam-app | DMG release |
| `apps/web/app` | Web app (`ropeteam-ui`) | ropeteam-ui | Vercel, root `apps/web/app` |
| `apps/api/app` | NestJS API (`ropeteam-api`) | ropeteam-api | Railway, root `apps/api/app` |
| `apps/web/home` | Marketing landing page | ropeteam-ui | with web |
| `packages/` | Shared code (contracts, core, ui) — lands in C2–C4 | — | — |

Each app keeps its original internal layout (including its own docs and
`CLAUDE.md`).

## Commands

```
pnpm install          # once, at the root — one lockfile for everything
pnpm dev:web          # vite dev server
pnpm dev:api          # nest start --watch
pnpm dev:desktop      # electron dev
pnpm build            # build everything
pnpm build:web        # or one app at a time
pnpm test:api
```

## Consolidation plan

The wider plan (shared contracts/core packages, desktop → TSX, shared UI with
one token sheet) lives in the plan document, §11 — C0 through C4c.
