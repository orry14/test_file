# Deploy cutover — old repos → monorepo

The monorepo is live at github.com/abhitouchcast/ropeteam. Production still
deploys from the three old repos until each step below is flipped. Until the
last step, treat the monorepo as read-only — work stays in the old repos and
gets re-merged, or wait for cutover. Cutover is ~30 minutes of dashboard work.

## 1. Vercel (web)

- Vercel project → Settings → Git → disconnect `ropeteam-ui`, connect
  `abhitouchcast/ropeteam`
- Settings → General → Root Directory: `apps/web/app`
- Settings → Git → Ignored Build Step:
  `git diff --quiet HEAD^ HEAD -- ../../web` — from the root directory, i.e.
  only build when `apps/web/` changed (Vercel runs it inside the root dir;
  simplest working form: `git diff --quiet HEAD^ HEAD -- .` after setting root)
- Deploy once manually, verify app.ropeteam.ai

## 2. Railway (api)

- api service → Settings → Source → switch repo to `abhitouchcast/ropeteam`,
  branch `main`
- Root Directory: `apps/api/app` (the Dockerfile lives there; `railway.json`
  rides along)
- Watch Paths: `apps/api/**`
- Trigger a deploy, verify `https://api.ropeteam.ai/health/liveness`
- `railway up` from `apps/api/app` keeps working as the manual path

## 3. Desktop (DMG)

- Nothing server-side: build from `apps/desktop/app` exactly as before
  (`pnpm install` at monorepo root first; electron binary fetched via the
  approved build scripts)
- Update any release script paths that assumed the old repo root

## 4. Retire the old repos

Only after 1–3 are verified in production:

- GitHub → each old repo → Settings → Archive (read-only; history, issues and
  links survive; original SHAs stay reachable there — the monorepo's rewritten
  history has new SHAs by design)
- Update local clones/bookmarks to the monorepo

## Notes

- One lockfile now: `pnpm-lock.yaml` at the root. Per-app lockfiles were
  superseded; if a per-app `pnpm-lock.yaml`/`package-lock.json` causes tooling
  confusion, delete them in a follow-up commit.
- pnpm 10 blocks postinstall scripts except the approved list in root
  `package.json` (`electron`, `electron-winstaller`, `esbuild`).
