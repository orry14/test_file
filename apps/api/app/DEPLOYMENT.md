# Deploying the Ropeteam API to Railway

Operator runbook. Assumes you have never opened this repository before — every
value you need to set is listed, with what happens if you get it wrong.

Follow the steps in order. The whole thing takes about 30 minutes, most of it
waiting for DNS.

---

## 1. What you are deploying

| Piece               | Where it runs                  | Notes                                                             |
| ------------------- | ------------------------------ | ----------------------------------------------------------------- |
| **API** (this repo) | Railway, from `app/Dockerfile` | NestJS 11, ESM, Node 22. Serves `https://api.ropeteam.ai`.        |
| **Database**        | Railway Postgres plugin        | Single `documents` table, created automatically on first boot.    |
| **Web UI**          | Vercel (separate repo)         | Calls this API from the browser — hence the CORS list below.      |
| **Email**           | Resend                         | Delivers the login one-time codes. Without it nobody can sign in. |

Single tenant: the only organisation is Napster itself. There is no tenant
selection anywhere in the config.

**Repository layout matters.** The application lives in the `app/` subdirectory
of the repo, not at the root. Railway must be told this (step 3) or the build
will fail with "no Dockerfile found".

---

## 2. Prerequisites

- A Railway account with access to the Ropeteam project, on a paid plan. Leave
  **App Sleeping** off for this service (Settings → Deploy): a sleeping API adds
  a cold start to the login request, which is the one request users notice.
- The GitHub repository connected to that Railway account.
- Access to DNS for `ropeteam.ai` (Cloudflare, Route 53, wherever it is hosted).
- A Resend account with `ropeteam.ai` verified as a sending domain.
- Optional but recommended, the Railway CLI:

  ```bash
  npm i -g @railway/cli   # or: brew install railway
  railway login
  ```

You do **not** need Docker, Node, or pnpm locally — Railway builds the image.

---

## 3. Create the service

Dashboard → **New Project** → **Deploy from GitHub repo** → pick the
`ropeteam-api` repository.

Then, before the first build finishes, open **Settings** on the new service and
set:

| Setting            | Value      | Why                                                                                                                                            |
| ------------------ | ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| **Root Directory** | `app`      | The Dockerfile, `package.json`, and `railway.json` all live in `app/`. Without this Railway looks at the repo root and finds nothing to build. |
| **Builder**        | Dockerfile | Already set by `app/railway.json`; confirm it did not fall back to Nixpacks/Railpack.                                                          |

Everything else about the build and the deploy comes from `app/railway.json`,
which is checked in:

```json
{
  "build": { "builder": "DOCKERFILE", "dockerfilePath": "Dockerfile" },
  "deploy": {
    "numReplicas": 1,
    "healthcheckPath": "/health/liveness",
    "healthcheckTimeout": 120,
    "restartPolicyType": "ON_FAILURE",
    "restartPolicyMaxRetries": 10
  }
}
```

Two of those deserve an explanation:

- **`numReplicas: 1` is a correctness constraint, not a cost decision.** Rate
  limiting (120 req/min, 10/min on `/api/auth/*`) is held in each process's
  memory, and domain events are dispatched on an in-process bus. A second
  replica silently doubles the effective OTP rate limit and drops events that
  the other replica emitted. Do not scale out until those move to shared
  storage.
- **`healthcheckPath` is liveness, not readiness.** Readiness also probes the
  database, so a database blip _during a rollout_ would fail the deploy and roll
  you back for a reason that has nothing to do with the new code. Liveness gates
  the deploy; you check readiness yourself (step 7).

The first build will fail or boot unhealthy until the variables in step 5 exist.
That is expected — carry on.

---

## 4. Attach Postgres

In the same project: **New** → **Database** → **Add PostgreSQL**.

Railway creates a `Postgres` service and generates its credentials. You never
copy the connection string by hand; you reference it (step 5) so that credential
rotation does not break the API.

Two URLs exist and they are not interchangeable:

| Variable              | Host                 | Use for                                                            |
| --------------------- | -------------------- | ------------------------------------------------------------------ |
| `DATABASE_URL`        | `*.railway.internal` | The API service. Private network, no egress charge, no TLS needed. |
| `DATABASE_PUBLIC_URL` | `*.proxy.rlwy.net`   | Your laptop — `psql`, one-off scripts. Requires TLS.               |

**No migration step exists or is needed.** On first boot the API issues
`CREATE TABLE IF NOT EXISTS` for the `documents` table, its indexes, and the
`documents_live` TTL view. Against an existing database every statement is a
no-op. If the database user cannot create tables, a privileged user can
pre-create the schema once with `DATABASE_URL=... pnpm postgres:setup` from a
local checkout.

---

## 5. Set the environment variables

Service → **Variables** → **Raw Editor** is the fastest way to paste the whole
block. The authoritative reference with per-variable commentary is
[`.env.example`](./.env.example); this table is the production subset.

### Required — the API is broken without these

| Variable                      | Value                                                  | What breaks if it is missing                                                 |
| ----------------------------- | ------------------------------------------------------ | ---------------------------------------------------------------------------- |
| `TCENV`                       | `production`                                           | Defaults to `coder` and looks for a local-dev file that is not in the image. |
| `AUTH_JWT_SECRET`             | 48+ random chars — `openssl rand -base64 48`           | **Boot fails.** Zod rejects anything under 16 characters.                    |
| `AUTH_ALLOWED_EMAIL_DOMAINS`  | `napster.com,touchcast.com`                            | Signup returns 403 for everyone. The allowlist is closed by default.         |
| `AUTH_BOOTSTRAP_ADMIN_EMAILS` | the leader's address, e.g. `edo@napster.com`           | Everyone is a plain `member`; nobody can administer the team.                |
| `DB_DRIVER`                   | `postgres`                                             | Auto-selection falls back to in-memory — see troubleshooting.                |
| `DATABASE_URL`                | `${{Postgres.DATABASE_URL}}` (type it literally)       | Same as above: silent in-memory storage.                                     |
| `SERVER_CORS_ORIGINS`         | `https://app.ropeteam.ai,https://<project>.vercel.app` | Browser calls from the UI are blocked.                                       |
| `MAIL_PROVIDER`               | `resend`                                               | Login codes are printed to the log instead of emailed.                       |
| `MAIL_FROM_ADDRESS`           | `no-reply@ropeteam.ai`                                 | Resend rejects the send.                                                     |
| `RESEND_API_KEY`              | `re_…` from https://resend.com/api-keys                | Every OTP send fails.                                                        |

`${{Postgres.DATABASE_URL}}` is Railway's reference syntax — paste it verbatim,
including the braces. Railway resolves it at deploy time against the `Postgres`
service; if you renamed that service, use its name instead.

### Recommended

| Variable                 | Value                                      | Why                                                                                                                                                       |
| ------------------------ | ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `MAIL_FROM_NAME`         | `Ropeteam`                                 | Inbox display name. This is the default, set it to be explicit.                                                                                           |
| `PG_SSL`                 | leave unset                                | Only needed if you point at a Postgres over the public internet.                                                                                          |
| `ROPETEAM_TOOL_BASE_URL` | `https://api.ropeteam.ai`                  | Public origin registered with the Napster platform.                                                                                                       |
| `ROPETEAM_TOOL_KEY`      | `openssl rand -hex 32`                     | Shared secret the desktop tool webhooks must present.                                                                                                     |
| `RESEND_WEBHOOK_SECRET`  | `whsec_…` from https://resend.com/webhooks | Enables `POST /api/webhooks/resend` (Svix-signed bounce/complaint/suppression events); suppressed addresses then get a clear 422 at sign-in. Unset = 404. |
| `TURNSTILE_SECRET_KEY`   | Cloudflare Turnstile secret key            | Only with `AUTH_OPEN_SIGNUP=true`: signup then requires a Cloudflare-verified `captchaToken`. Unset = no captcha, behaviour unchanged.                    |

### Do not set

- **`PORT`** — Railway injects it. Overriding it means the platform routes to
  one port while the process listens on another.
- **`DATA_MODE`** — `real` is the default and the only correct value in
  production. `demo` repoints the database table, the blob container, and forces
  mail to `console`.
- **`CONFIGURATION_SERVICE_SECRET` / `CONFIGURATION_SERVICE_SECRET_ID`** — the
  Azure App Configuration path has been removed. If an environment still carries
  them, delete them.

### CLI equivalent

```bash
railway link                       # pick the project + service
railway variables --set "TCENV=production" \
                  --set "AUTH_JWT_SECRET=$(openssl rand -base64 48)" \
                  --set "DB_DRIVER=postgres" \
                  --set 'DATABASE_URL=${{Postgres.DATABASE_URL}}'
railway variables                  # print what is actually set
```

Quote the `DATABASE_URL` value with **single** quotes — `${{…}}` is meaningful
to your shell otherwise.

---

## 6. Deploy

Pushing to the default branch deploys automatically. To deploy the working tree
without committing:

```bash
cd app && railway up
```

Watch the build: the first one takes 3–5 minutes (full `pnpm install`);
subsequent ones are around a minute because the dependency layer is cached
against `pnpm-lock.yaml` and only changes when dependencies do.

A successful deploy logs, roughly:

```
[Config]  Loaded config from environment (TCENV=production, postgres=on, dataMode=real, table=documents)
[PostgresService] PostgreSQL ready (table="documents", view="documents_live")
[Bootstrap] team-management-api listening on :8080 (env=production, dataMode=real, …)
```

Then Railway polls `/health/liveness` until it answers 200, and cuts traffic
over. If it never does, the deploy is marked failed and the previous version
keeps serving — a failed deploy never takes the site down.

---

## 7. Verify

Use the generated `*.up.railway.app` domain first (Settings → Networking →
**Generate Domain**), before touching DNS.

```bash
API=https://<your-service>.up.railway.app

curl -s $API/                    # identity + which dataset it booted with
curl -s $API/health/liveness     # process is up
curl -s $API/health/readiness    # process + database + heap
```

Note that the health routes sit **outside** the `/api` prefix — `/health`, not
`/api/health`.

A healthy readiness response (responses are wrapped in a `{success, data}`
envelope by a global interceptor):

```json
{
  "success": true,
  "data": {
    "status": "ok",
    "info": { "memory_heap": { "status": "up" }, "postgres": { "status": "up" } },
    "error": {},
    "details": { "memory_heap": { "status": "up" }, "postgres": { "status": "up" } }
  }
}
```

`"postgres": { "status": "up" }` is the line that matters — it means a real
`SELECT 1` reached the database. See the troubleshooting section if you get
`database: { driver: "memory" }` instead.

Then smoke-test the actual product path, which is the only way to prove mail
works:

```bash
curl -s -X POST $API/api/auth/signup \
     -H 'Content-Type: application/json' \
     -d '{"email":"you@napster.com"}'
# → {"success":true,"data":{"message":"OTP sent","expiresInSeconds":600}}
```

The code should arrive in your inbox within seconds. Then:

```bash
curl -s -X POST $API/api/auth/verify-otp \
     -H 'Content-Type: application/json' \
     -d '{"email":"you@napster.com","otp":"123456"}'
# → {"success":true,"data":{"accessToken":"eyJ…","tokenType":"Bearer","user":{…}}}
```

Check that `user.role` is `admin` for an address you put in
`AUTH_BOOTSTRAP_ADMIN_EMAILS`. There is no separate seeding step: the first
signup from an allowlisted domain creates the account, and the role is derived
from that variable at login.

Swagger is at `$API/api/docs` if you want to browse the rest of the surface.

---

## 8. Custom domain — `api.ropeteam.ai`

1. Railway → the API service → **Settings** → **Networking** → **Custom Domain**.
2. Enter `api.ropeteam.ai`. If Railway asks for a target port, give it the value
   of `PORT` from the service's variables (Railway's own injected value).
3. Railway shows a CNAME target that looks like `abc123xy.up.railway.app`. It is
   generated per service — **copy the one Railway shows you**, do not reuse a
   value from another service or from this document.
4. At your DNS provider create:

   | Type    | Name  | Value                     | TTL  | Proxy        |
   | ------- | ----- | ------------------------- | ---- | ------------ |
   | `CNAME` | `api` | `abc123xy.up.railway.app` | Auto | **DNS only** |

   On Cloudflare the orange cloud must be **off**. Proxying breaks Railway's
   certificate issuance, and you get a redirect loop or an untrusted cert.

5. Wait. Railway shows "Waiting for DNS" and then issues a Let's Encrypt
   certificate automatically — typically a couple of minutes, up to an hour if
   your provider has a long TTL. Check with `dig api.ropeteam.ai CNAME +short`.
6. Verify against the real domain: `curl -s https://api.ropeteam.ai/health/readiness`.

This works because `api` is a subdomain. An apex domain (`ropeteam.ai` itself)
cannot use a CNAME — that needs your provider's ALIAS/ANAME record type, or
Railway's A records.

### After the domain is live

- Add the UI's production origin to `SERVER_CORS_ORIGINS` if it is not already
  there, and redeploy (variable changes trigger a redeploy automatically).
- Point the web UI's API base URL at `https://api.ropeteam.ai` in Vercel's
  environment variables, and redeploy it.
- Set `ROPETEAM_TOOL_BASE_URL=https://api.ropeteam.ai` and re-run
  `pnpm napster:functions` if the desktop companion tool webhooks were
  registered against a temporary URL.

---

## 9. Day-2 operations

| Task                     | How                                                                                                                                                                                                                                                                                                                         |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tail logs                | `railway logs` (or the Deployments tab → the running deploy)                                                                                                                                                                                                                                                                |
| Roll back                | Deployments tab → an older successful deploy → **Redeploy**. Instant; no rebuild.                                                                                                                                                                                                                                           |
| Restart                  | Service → **⋮** → Restart. Config is re-read on boot, nothing is cached to disk.                                                                                                                                                                                                                                            |
| Change a secret          | Variables tab. Saving triggers a redeploy — expect ~60s of rollout.                                                                                                                                                                                                                                                         |
| Rotate `AUTH_JWT_SECRET` | Change it and redeploy. **Every issued token is invalidated**; everyone logs in again.                                                                                                                                                                                                                                      |
| Connect with psql        | Copy `DATABASE_PUBLIC_URL` from the **Postgres** service's Variables tab, then `psql "<that url>"`. The internal `DATABASE_URL` will not resolve from your laptop.                                                                                                                                                          |
| Run a one-off script     | From a local checkout of `app/`: `railway run pnpm seed:users` (the script compiles first, then runs). `railway run` injects the service's variables into your local process — so override `DATABASE_URL` with the value of `DATABASE_PUBLIC_URL`, because `*.railway.internal` does not resolve outside Railway's network. |

Backups: Railway's Postgres plugin has automated backups under the database
service's **Backups** tab. Confirm the schedule is on before the first real user
signs up — the `documents` table is the entire product state.

---

## 10. Troubleshooting

### The container exits immediately, log ends with a config error

```
[Config] Config validation failed (source: environment):
[Config]   auth.jwtSecret: jwtSecret must be at least 16 chars
Fatal bootstrap error: Error: Invalid configuration — see logs above
```

`AUTH_JWT_SECRET` is missing, empty, or too short. Empty-string variables are
stripped at boot and treated as unset, so `AUTH_JWT_SECRET=` in the Raw Editor
is the same as not setting it at all — a common way to hit this while believing
the variable exists.

Fix: `railway variables --set "AUTH_JWT_SECRET=$(openssl rand -base64 48)"`.
Do not reuse the secret from another environment; a leaked staging secret mints
valid production tokens.

Related: a `TCENV` you forgot to set produces a _different_ failure — the loader
defaults to `coder`, looks for `src/config/coder.json`, and that file is
deliberately excluded from the image. Set `TCENV=production`.

### Readiness is red: `database` reports driver `memory`

```json
{ "details": { "database": { "status": "up", "driver": "memory" } } }
```

The process is healthy and storing everything in RAM. Users can sign up, log in,
create tasks — and lose all of it on the next deploy or restart. This is the
most dangerous failure in this runbook precisely because nothing looks broken.

Backend selection is: `DB_DRIVER` → the `dbDriver` config field → auto-select
(Postgres if a URL is present, else memory). Landing on `memory` means the API
never saw a connection string.

Check, in order:

1. Is `DB_DRIVER=postgres` set? With it set explicitly the app fails loudly
   instead of degrading quietly — that alone is worth doing.
2. Is `DATABASE_URL` set on the **API** service? It is easy to look at the
   Postgres service's variables and conclude it is configured. The API needs its
   own reference: `DATABASE_URL=${{Postgres.DATABASE_URL}}`.
3. Did the reference resolve? `railway variables` prints the resolved value. A
   literal `${{Postgres.DATABASE_URL}}` in the output means the service name did
   not match — check what the database service is actually called.
4. Did you set it and not redeploy? Variable changes redeploy automatically, but
   a deploy that was already in flight finishes with the old set.

If instead you get `"postgres": { "status": "down" }` with a connection message,
the URL is present but unusable: usually the public URL used from inside
Railway, or a managed Postgres that requires TLS — set `PG_SSL=true`.

### The UI shows network errors; the browser console says CORS

```
Access to fetch at 'https://api.ropeteam.ai/api/me' from origin
'https://ropeteam-ui.vercel.app' has been blocked by CORS policy
```

`SERVER_CORS_ORIGINS` does not contain the origin the browser is actually on.
Two things trip people up:

- **Vercel serves the UI from more than one origin.** The production alias
  (`app.ropeteam.ai`), the project URL (`<project>.vercel.app`), and a unique
  per-deployment preview URL are all different origins. Preview deployments will
  keep failing CORS unless you add their origin too — which, since it changes
  per deploy, generally means testing previews against a staging API instead.
- **The value is an origin, not a URL.** Scheme + host, no path, no trailing
  slash: `https://app.ropeteam.ai`, not `https://app.ropeteam.ai/`.

Set the full comma-separated list and redeploy:

```bash
railway variables --set "SERVER_CORS_ORIGINS=https://app.ropeteam.ai,https://ropeteam-ui.vercel.app"
```

Note that an _empty_ `SERVER_CORS_ORIGINS` does not fail closed — the API
reflects whatever origin asked. So "CORS works" is not evidence the variable is
set correctly; check the value.

### Signup returns 200 but no email arrives

Look in the logs for this line:

```
[MailService] [DEV MAIL] OTP for you@napster.com: 481920 (expires in 600s)
```

If it is there, `MAIL_PROVIDER` is still `console` — the default. The console
transport logs the code and delivers nothing, so the API reports success and the
user waits forever. Set `MAIL_PROVIDER=resend` plus `RESEND_API_KEY` and
`MAIL_FROM_ADDRESS`.

Also check `DATA_MODE`: demo mode _forces_ the transport to `console` no matter
what `MAIL_PROVIDER` says, on purpose — a demo run must not be able to email
real colleagues. If the startup log carries the `DATA_MODE=demo` warning banner,
remove that variable.

If the provider is right and the send is failing, the log will carry the Resend
error instead. The usual causes:

- `MAIL_FROM_ADDRESS` is on a domain not verified in Resend. Verify
  `ropeteam.ai` at https://resend.com/domains and publish the DKIM/SPF records
  it gives you. Until the domain shows _Verified_, every send is rejected.
- The API key was created read-only, or belongs to a different Resend team.
- The recipient's domain is not in `AUTH_ALLOWED_EMAIL_DOMAINS`, in which case
  signup returns **403** and no send is attempted at all — a different symptom,
  worth ruling out first.

### Deploy fails: "no Dockerfile found" / Nixpacks tries to build

Root Directory is not set to `app`. See step 3.

### Deploy builds but the health check never passes

- Check the deploy logs for a stack trace — an exception during bootstrap means
  the process died before it could answer, and the health check is a symptom,
  not the cause.
- If the log shows `listening on :<port>` and the check still times out, the
  port Railway routes to and the port the process bound do not match. Remove any
  manually-set `PORT` variable so Railway's injected value is the one used.
- If boot is genuinely slow, raise `healthcheckTimeout` in `railway.json`.

### `pnpm install --frozen-lockfile` fails during build

`package.json` and `pnpm-lock.yaml` disagree — someone edited dependencies
without running `pnpm install` and committing the updated lockfile. Fix it in
the repo; do not work around it by relaxing the flag, which would let the build
resolve a different dependency graph than the one that was tested.

---

## 11. Appendix — building the image locally

Useful for reproducing a build failure without pushing:

```bash
cd app
docker build -t ropeteam-api .
docker run --rm -p 3000:3000 \
  -e TCENV=production \
  -e AUTH_JWT_SECRET="$(openssl rand -base64 48)" \
  -e AUTH_ALLOWED_EMAIL_DOMAINS=napster.com \
  -e DB_DRIVER=postgres \
  -e DATABASE_URL='postgresql://…' \
  ropeteam-api

curl -s localhost:3000/health/readiness
```

The image runs as the unprivileged `node` user, contains no source, no pnpm and
no TypeScript, and never contains `src/config/coder.json` — `.dockerignore`
keeps that file out of the build context entirely, so a developer's local
secrets cannot be baked into a published image.
