# Collab staging deployment plan — three-machine beta

**Goal:** stand up a reachable **staging** stack running the *current Collab branch* so three real people on three machines with three Anthropic accounts can test `/projects → People → Collaborators → Invite` and the MCP context flow. **Nothing here is deployed yet.**

---

## 0. BLOCKER — commit & push first (the code isn't shippable as-is)

Your branch **`ropeteam_branched_A` is not pushed**, and the newest work is **uncommitted**:

- HEAD (`1f891a8` "Workbench") **does** contain the earlier Collab (invite/grant/revoke, discovery, changes, attribution, MCP routes — 6 access-route refs).
- HEAD **does NOT** contain: founder authorization (`createdBy` = 0 in `assertReadable`), the **self-admission security fix**, `project-admin.service.ts`, the discoverable admin UI, or the reviewed-doc protection — all working-tree only.

**Deploying HEAD as-is would ship the self-admission-VULNERABLE Collab with no founder concept and no project-admin surface.** So step 0 is:

```bash
git add -A
git commit -m "collab: founder authz, self-admission fix, project-admin, discoverable UI, review policy"
git push -u origin ropeteam_branched_A          # or merge into a `staging` branch your pipelines build
```

Then point the staging build pipelines (Railway service + Vercel project) at that branch. Re-run the gates on the committed state (already green this session: API 1224 tests, typecheck, lint 0 errors, build).

---

## 1. What must be deployed (four things)

| Component | Where it runs | Deploy artifact |
|---|---|---|
| **API** (`apps/api/app`) | Railway (same as prod: `Dockerfile` + `railway.json`) | Docker image → `node build/main.js` |
| **Postgres** | a **separate** staging database | fresh empty DB (schema auto-creates on boot) |
| **Web** (`apps/web/app`) | Vercel (framework vite) | static build with `VITE_API_BASE_URL` → staging API |
| **Desktop DMG** | employees' Macs | a **rebuilt** DMG pointed at the staging endpoint (the current one points at prod) |

**MCP/desktop config:** nothing separate. The MCP stdio bridge and its context tools read the *same* store/identity/endpoint as the app, so once the DMG points at staging, MCP follows automatically. Auto-registration (`claude mcp add --scope user`) still runs at enrollment.

---

## 2. Database — no migration step needed

The API runs `ensureSchema()` on boot (`postgres.service.ts`): idempotent `CREATE TABLE IF NOT EXISTS` + `ALTER TABLE ADD COLUMN IF NOT EXISTS`. **Collab adds no new migration** — grants store as `ROPE_PROJECT_ACCESS` docs, and `discoverable`/`createdBy` live inside the document JSON; the only column grants use (`project_key`) is already in the base migration.

**Action:** provision a **fresh, separate** staging Postgres (Railway can add one). Set `DATABASE_URL` to it. On first boot the schema is created. **Do not point staging at the production DB.**

---

## 3. API on Railway (staging service)

- **Build:** `DOCKERFILE` builder (already configured). Dockerfile does `pnpm install --frozen-lockfile --filter ropeteam-api...`, builds contracts, `nest build`.
- **Start:** `CMD ["node","--max-old-space-size=512","--expose-gc","build/main.js"]`, `EXPOSE 3000`.
- **Health check:** `/health/liveness` (already in `railway.json`; health routes are excluded from the `/api` global prefix).

### Required environment variables (Railway → staging service)

| Var | Value | Why |
|---|---|---|
| `DATABASE_URL` | staging Postgres URL | the data store |
| `DB_DRIVER` | `postgres` | (auto-selected when `DATABASE_URL` is set, but set it explicitly) |
| `PG_SSL` | `true` | Railway managed Postgres needs SSL |
| `AUTH_JWT_SECRET` | fresh random ≥32 chars (`openssl rand -base64 48`) | **boot rejects the placeholder secret**; without a strong one, sessions are forgeable |
| `MAIL_PROVIDER` | `resend` | so the 3 employees actually **receive OTP sign-in emails** |
| `RESEND_API_KEY` | your Resend key | required by the mail provider |
| `MAIL_FROM_ADDRESS` / `MAIL_FROM_NAME` | e.g. `noreply@…` / `Ropeteam` | sender identity |
| `AUTH_ALLOWED_EMAIL_DOMAINS` | the employees' email domain(s), comma-sep | otherwise signup returns 403 |
| `AUTH_BOOTSTRAP_ADMIN_EMAILS` | **your** email | makes you org **owner/admin** so you can Invite on any project and use Project-admin |
| `SERVER_CORS_ORIGINS` | the staging **web** origin (e.g. `https://ropeteam-staging.vercel.app`) | the browser web app is CORS-checked (the DMG is not — it uses signed envelopes) |
| `PORT` | injected by Railway | — |

Optional (leave unset unless needed):
- `AUTH_OPEN_SIGNUP` — keep `false`; the allowed-domains list admits the employees.
- `ROPETEAM_STORY_API_KEY` — only for the *server-side* doc-generation fallback; docs also generate on each member's own machine, so not required.
- `ROPETEAM_TRANSCRIPT_MASTER_KEY` — only if you enable transcript sync (not needed for the core Collab test).
- `TURNSTILE_SECRET_KEY` — captcha; unset = disabled.

---

## 4. Web on Vercel (staging project/preview)

- **Build:** vite (framework already `vite`; SPA rewrites already in `vercel.json`).
- **Env (build-time):**
  - `VITE_API_BASE_URL=https://<staging-api-host>` — the web resolves the API origin **only** from this (no hostname magic except the localhost fallback). Without it, a non-localhost deploy points at a `.invalid` host and every call fails.
  - `VITE_TCENV=staging` — environment label.
- Make sure `SERVER_CORS_ORIGINS` on the API includes this web origin.

---

## 5. Desktop DMG → staging (the current DMG will NOT work)

`SYNC_ENVIRONMENTS` has only `local` and `production`. The Settings UI lets a user pick an *environment key*, not type a raw URL, and a packaged build force-switches **localhost** endpoints to production — but a staging **https** endpoint is honored. So the clean, no-employee-config path is to **rebuild the DMG with a bundled staging endpoint**:

1. Create `apps/desktop/app/electron/companion.config.cjs` (gitignored; copy of the `.example`) with:
   ```js
   module.exports = { sync: { endpoint: 'https://<staging-api-host>/api/ropeteam', enabled: true } };
   ```
   This bakes the staging endpoint in; employees don't configure anything. (It is extractable from the DMG — only put a URL here, never a secret; it's blank today, so no secret ships.)
2. Rebuild exactly as before:
   ```bash
   cd apps/desktop/app && npm run build
   CSC_IDENTITY_AUTO_DISCOVERY=false npx electron-builder --mac --universal \
     -c.mac.identity=null -c.mac.notarize=false
   ```
3. Ship the **new** `release/Ropeteam-1.10.6-universal.dmg`.

(Alternative if you prefer no rebuild: add a `staging` key to `SYNC_ENVIRONMENTS` in `store.cjs` and have employees pick it in Settings — but that's a source change and still needs a rebuild, so the companion.config route is simpler.)

The DMG talks to the API with **device-signed envelopes, not browser requests**, so it is **not** subject to `SERVER_CORS_ORIGINS` — only the web is.

---

## 6. Verification — will `/projects → People → Collaborators → Invite` work?

After steps 0–4, yes, with these facts (traced in code):
- The web (branch) shows the **"People"** button on each `/projects` row **when `canonicalKey` is set** (from `GET my/project-sync` — a base route present everywhere).
- Clicking **People** opens **Collaborators** (`CollaboratorsPanel`), which reads `GET /project-access?projectKey=…`. On staging (branch) this route **exists**, so the panel renders (on prod it 404s and the panel self-hides — that's your current problem).
- The **Invite** control (dropdown → **Invite**) calls `POST /project-access/invite`, gated by `assertCanAdminister` = **founder or org staff**.
  - **So you must be either the project's founder or org staff.** Set `AUTH_BOOTSTRAP_ADMIN_EMAILS` to your email → you're staff → you can invite on any project. This is the reliable path for the beta.
- Founder authorization only exists if step 0 (commit the working tree) is done; otherwise `assertCanAdminister` falls back to the old roster check (the vulnerable one). Commit first.

**DMG → staging connectivity:** the rebuilt DMG (step 5) resolves its endpoint to the staging https URL (not forced to production, since the force only applies to localhost), enrolls each employee's device, and its MCP tools hit the staging device-routes — all present on the branch.

---

## 7. Risks & gotchas

1. **Un-committed security fix (highest).** Deploy HEAD without step 0 and staging runs the **self-admission-vulnerable** Collab, no founder authz, no project-admin. Commit + push the whole working tree first.
2. **Mail must work.** No `MAIL_PROVIDER=resend` (+ key) → OTPs only reach server logs → the three employees cannot sign in.
3. **JWT secret.** Placeholder is rejected at boot; use a fresh strong `AUTH_JWT_SECRET`.
4. **Separate DB.** Point staging at its **own** Postgres, never production's.
5. **Allowed domains.** `AUTH_ALLOWED_EMAIL_DOMAINS` must include the employees' domain(s), or signup 403s.
6. **Who can invite.** Be staff (bootstrap admin) or the founder; a plain member cannot invite (correct, by design).
7. **Current DMG points at prod.** It cannot reach staging — a rebuild with the staging endpoint is required.
8. **Gatekeeper.** The staging DMG is still ad-hoc/un-notarized → each employee does the one-time right-click → Open (or `xattr -cr`).
9. **Own Anthropic account.** Each employee runs `claude login` with **their own** account — the whole point of the three-machine test; the app strips shared keys.
10. **CORS for web only.** `SERVER_CORS_ORIGINS` must include the staging web origin; irrelevant to the DMG.
11. **Founders on a fresh DB.** New projects created on staging get `createdBy` stamped automatically (once the founder code is committed). No legacy backfill needed on an empty DB.

---

## 8. Order of operations (checklist)

1. Commit + push the full Collab working tree (§0).
2. Provision staging Postgres; create the Railway staging service from the branch; set env (§3).
3. Boot the API; confirm `GET https://<staging-api>/health/liveness` = 200 and `POST /api/ropeteam/project-access/invite` = 401 (route present, auth required).
4. Deploy the Vercel staging web with `VITE_API_BASE_URL` → staging API; add its origin to `SERVER_CORS_ORIGINS`.
5. Sign in yourself (bootstrap admin), create/sync a project, confirm `/projects → People → Collaborators → Invite` renders and invites.
6. Rebuild the DMG with the staging `companion.config.cjs` endpoint (§5); send it to the two employees.
7. Run the three-machine matrix: each signs in with their own account and `claude login`; test discover → request → you approve → context/changes/attribution/overlap → revoke; compare the three Anthropic consoles to confirm separate subscriptions.
