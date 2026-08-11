# Deploy cutover — old repos → monorepo

The monorepo is live at github.com/abhitouchcast/ropeteam. Production still
deploys from the three old repos until each step below is flipped. Until the
last step, work lands here and gets mirrored only if something urgent must ship
from the old repos. Cutover is ~30 minutes of dashboard work.

Since the shared packages landed (`@ropeteam/contracts`, `@ropeteam/core`,
`@ropeteam/ui`), each app's `prebuild` builds them first — a plain
`npm run build` in any app dir works locally, on Vercel and in Docker.

## 1. Vercel (web)

- Vercel project → Settings → Git → disconnect `ropeteam-ui`, connect
  `abhitouchcast/ropeteam`
- Settings → General → Root Directory: `apps/web/app`
- Vercel detects the pnpm workspace from the repo root automatically and
  installs there; the app's `prebuild` compiles the workspace packages
- Skipping unrelated builds is handled in the repo: `apps/web/app/vercel.json`
  carries an `ignoreCommand`, so no dashboard setting is needed
- Deploy once manually, verify app.ropeteam.ai

## 1b. Vercel (landing page)

The marketing site is a separate Vercel project (static, no build) — same
reconnect, different root:

- Landing project → Settings → Git → disconnect `ropeteam-ui`, connect
  `abhitouchcast/ropeteam`
- Settings → General → Root Directory: `apps/web/home`
- Framework preset "Other", no build/install commands needed
- Skipping unrelated builds is handled in the repo: `apps/web/home/vercel.json`
  carries an `ignoreCommand`, so no dashboard setting is needed
- Redeploy once, verify the landing domain

## 2. Railway (api)

The api image now builds from the REPO ROOT (it needs `packages/contracts`);
`railway.json` lives at the repo root with
`dockerfilePath: apps/api/app/Dockerfile`.

- api service → Settings → Source → switch repo to `abhitouchcast/ropeteam`,
  branch `main`
- Root Directory: `/` (repo root — NOT apps/api/app anymore)
- Watch Paths: `apps/api/**`, `packages/**`, `pnpm-lock.yaml`, `package.json`,
  `railway.json`
- Trigger a deploy, verify `https://api.ropeteam.ai/health/liveness`
- The first build validates the reworked workspace Dockerfile — there is no
  local Docker on the dev machine, so watch this build's logs
- Manual path: `railway up --service api` from the REPO ROOT now

## 3. Desktop (DMG)

- `pnpm install` at the monorepo root once, then build from `apps/desktop/app`
  as before (`prebuild` compiles the shared packages)
- Update any release script paths that assumed the old repo root

## 4. Retire the old repos

Only after 1–3 are verified in production:

- GitHub → each old repo → Settings → Archive (read-only; history and links
  survive; original SHAs stay reachable there — the monorepo's rewritten
  history has new SHAs by design)
- Update local clones/bookmarks to the monorepo

## Notes

- One lockfile: root `pnpm-lock.yaml`. Direct deps are pinned via root
  `pnpm.overrides` to the exact versions production ran at migration time —
  remove those pins in one deliberate dependency-refresh commit once cutover
  has soaked. 42 transitive patch-level bumps were accepted (documented in the
  migration session).
- pnpm 10 blocks postinstall scripts except the approved list in root
  `package.json` (`electron`, `electron-winstaller`, `esbuild`).
