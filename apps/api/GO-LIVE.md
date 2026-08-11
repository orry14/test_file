# Ropeteam — go-live steps

Everything is built, tested and committed. What's left is accounts, DNS and env vars — the
things only you can do. Do these in order; email verification is the slowest, so it goes first.

State of the repos (all clean, all committed):

| Repo | Latest commit |
|---|---|
| ropeteam-api | `a1bdaf6 feat: return orgId from device enroll` |
| ropeteam-ui | `02b7f62 feat: two-stage org auth, create org, invite accept, org switcher` |
| ropeteam-app | `f57f1fa chore: initial commit` |

Push all three to GitHub before starting (Railway and Vercel deploy from GitHub).

---

## 1. Resend (do first — DNS verification is the long pole)

1. Create the account at resend.com → **upgrade to Pro immediately**. The free tier is 100
   emails/day; OTP is your only login mechanism, so hitting that cap is an authentication
   outage until midnight.
2. Domains → Add Domain → `auth.ropeteam.ai` (subdomain on purpose — isolates OTP
   deliverability from any future corporate mail on the apex). Note the **region** it shows.
3. It gives you 3 records (MX + 2 TXT). Add them in GoDaddy — exact entries in section 3.
4. API Keys → Create → permission **Sending access** only. Copy it immediately — it is shown
   once. This becomes `RESEND_API_KEY` on Railway.
5. After DNS is in, click Verify. Usually minutes; marked failed only after 72h.
6. Webhooks (before real users — the API side is already built): Resend dashboard →
   **Webhooks → Add Webhook** → Endpoint URL `https://api.ropeteam.ai/api/webhooks/resend` →
   subscribe to `email.bounced`, `email.complained`, `email.suppressed` → after creating,
   open the webhook and copy its **Signing Secret** (`whsec_…`) → set it on Railway as
   `RESEND_WEBHOOK_SECRET`. Until that variable is set the endpoint answers 404, so create
   the webhook and the variable together. Once live, a suppressed address gets a clear
   "this address can't receive email — contact support" at sign-in instead of "I never get
   the code" with successful sends in your logs.
7. After ~Aug 18: move DMARC to `p=quarantine` once rua reports are clean (see the `_dmarc`
   record in section 3).

## 2. Railway (the API + Postgres)

1. New Project → **Deploy from GitHub repo** → `ropeteam-api`.
2. Service → Settings:
   - **Root Directory: `app`** (the Dockerfile is found there automatically)
   - **Config file path: `/app/railway.json`** — set this explicitly; it does NOT follow Root
     Directory, and without it your healthcheck config is silently ignored.
3. In the project: **New → Database → PostgreSQL**.
4. Service → Variables — set exactly these:

   ```
   TCENV=production
   DB_DRIVER=postgres
   DATABASE_URL=${{Postgres.DATABASE_URL}}
   AUTH_JWT_SECRET=<run: openssl rand -base64 48>
   AUTH_ALLOWED_EMAIL_DOMAINS=napster.com,touchcast.com
   AUTH_BOOTSTRAP_ADMIN_EMAILS=edo@napster.com
   AUTH_OPEN_SIGNUP=false
   SERVER_CORS_ORIGINS=https://app.ropeteam.ai,https://ropeteam.ai
   MAIL_PROVIDER=resend
   MAIL_FROM_ADDRESS=login@auth.ropeteam.ai
   MAIL_FROM_NAME=Ropeteam
   RESEND_API_KEY=<from step 1.4>
   ROPETEAM_NAPSTER_API_KEY=<your Ropeteam-owned Napster key>
   ROPETEAM_NAPSTER_COMPANION_ID=<from the Napster dashboard>
   ROPETEAM_TOOL_KEY=<run: openssl rand -hex 32>
   ROPETEAM_TOOL_BASE_URL=https://api.ropeteam.ai
   ```

   Notes:
   - Use the `${{Postgres.DATABASE_URL}}` **reference**, not a pasted string — it is the free
     private-network URL and survives credential rotation.
   - Do **not** set `PORT` (Railway injects it; setting it manually breaks the healthcheck).
   - `AUTH_OPEN_SIGNUP=false` + the domain list = only napster.com/touchcast.com emails can
     sign in. Flip to `true` later for public self-serve signup.
   - The API refuses to boot if the JWT secret is under 32 chars, CORS is empty, or mail is
     still `console` — that's deliberate; fix the variable rather than the guard.
5. Deploy. Watch the build; then open the service's `*.up.railway.app` URL:
   - `/health/liveness` → 200
   - `/health/readiness` → must show `"database": {"status": "up"}`. If it says
     `driver: memory` → 503, `DATABASE_URL` didn't resolve; every write would vanish on
     restart. Fix before continuing.
6. Settings → Networking → Custom Domain → `api.ropeteam.ai`. Railway shows a **CNAME and a
   TXT — both are required**. Add them in GoDaddy (section 3). Cert issues within ~1 hour.
7. Settings: leave **Serverless OFF** (a sleeping API breaks live check-in calls) and
   replicas at **1** (rate limiting and tool sessions are in-process for now).
8. **Bootstrap org #1** — after the DB is green, from the service shell (or
   `railway run` with the CLI):

   ```
   pnpm org:bootstrap -- --name "Napster" --slug napster --owner edo@napster.com --domains napster.com,touchcast.com --csv /path/to/roster.csv
   ```

   CSV columns: `email,name,role,manager` (role is `admin` or `member`; manager is the
   manager's email). Excel: Save As → CSV UTF-8. The import emails nobody — people just sign
   in with their email and land in the org. Re-running after adding rows is safe.
9. Database → Backups → enable a daily backup. The `documents` table is the whole product.

## 3. GoDaddy (all DNS in one sitting)

Domain Portfolio → `ropeteam.ai` → Domain Settings → **DNS**. Columns are Type / Name /
Value / TTL. Name is the **prefix only** — GoDaddy appends the domain.

**First:** if a Forwarding rule exists on the domain, delete it (it locks the `@` A record).
Delete the parked `@` A record and the default `www → @` CNAME.

| # | Type | Name | Value | Priority | Notes |
|---|---|---|---|---|---|
| 1 | A | `@` | *apex IP from Vercel → Project → Settings → Domains* | | per-project now — read it off the dashboard, never a blog |
| 2 | CNAME | `app` | *target Vercel shows (e.g. `xxxx.vercel-dns-017.com`)* | | paste without the trailing dot |
| 3 | CNAME | `www` | *same as #2* | | add `www.ropeteam.ai` in Vercel too, redirecting to the apex |
| 4 | CNAME | `api` | *target Railway shows (e.g. `xxxx.up.railway.app`)* | | |
| 5 | TXT | *name Railway shows, minus `.ropeteam.ai`* | *value Railway shows* | | required — the CNAME alone never verifies |
| 6 | MX | `send.auth` | `feedback-smtp.<region>.amazonses.com` | 10 | region must match your Resend domain's region |
| 7 | TXT | `send.auth` | `v=spf1 include:amazonses.com ~all` | | |
| 8 | TXT | `resend._domainkey.auth` | *DKIM `p=...` value — use Resend's copy button* | | corrupted DKIM is Resend's #1 verification failure |
| 9 | TXT | `_dmarc` | `v=DMARC1; p=none; rua=mailto:dmarc@ropeteam.ai;` | | stay at `p=none` for the first weeks |

TTL: Custom → 600 during setup (the "1/2 Hour" preset is 1800, not 600); raise to 1 Hour once
everything is stable. If the MX value shows up with `.ropeteam.ai` appended, re-enter it with
a trailing period. DNSSEC isn't available for `.ai` at GoDaddy — skip it.

## 4. Vercel (the web UI)

1. Add New Project → import `ropeteam-ui` from GitHub.
2. **Root Directory: `app`** (also what makes `app/vercel.json`'s SPA rewrite apply —
   without it every deep link 404s on refresh).
3. Framework preset: Vite (auto-detected, as is pnpm). Build `pnpm build`, output `dist`.
4. Environment Variables — for **Production and Preview**:
   ```
   VITE_API_BASE_URL=https://api.ropeteam.ai
   ```
   Vite inlines this at **build** time — changing it later requires a redeploy, not a restart.
5. Deploy, sanity-check the `*.vercel.app` URL renders the login page.
6. Settings → Domains → add `ropeteam.ai`, `app.ropeteam.ai`, `www.ropeteam.ai` (www →
   redirect to apex). **This screen shows the exact A-record IP and CNAME target** for
   GoDaddy rows 1–3.

## 5. End-to-end check (10 minutes, in order)

1. `https://api.ropeteam.ai/health/readiness` → database up.
2. `https://app.ropeteam.ai` → login page loads (no CORS errors in the console).
3. Sign in as `edo@napster.com` → OTP arrives from `login@auth.ropeteam.ai` (check spam the
   first time) → lands in the Napster org.
4. Roster shows everyone from your CSV, reporting lines included.
5. Teams → invite someone by email → they get the link → `/invite/<token>` → accept → OTP →
   they're in.
6. Desktop app: point it at `https://api.ropeteam.ai` (Settings), sign in with email + OTP —
   it self-enrolls. No admin action per person.

## 6. Everything else on your plate (not code, not DNS)

- **Napster commercial conversation — still the biggest risk.** 5 concurrent WebRTC calls
  per organization is the platform cap, shared across all your future customers; no
  self-serve raise exists. Also ask for: delete/list endpoints commitment, the HTTP webhook
  payload contract, whether `providerConfig` on connections is honored, custom Azure OpenAI
  deployment terms, retention/deletion policy, SLA.
- **Apple Developer Program** enrollment (desktop signing + notarization) — weeks of lead
  time, needed before any public desktop download. The DMG you build today is fine for the
  Napster team (right-click → Open).
- **Re-enroll note for existing desktop users:** the sync protocol changed (v2, org-bound
  signatures). Anyone enrolled against the old Napster-era server signs in again once — the
  app tells them.
- **DMARC**: after 2–3 weeks of clean reports (~Aug 18), move `p=none` → `p=quarantine`.
- **Resend webhooks** (bounces/suppressions) before opening signup beyond Napster — the
  endpoint is built; do step 1.6 and set `RESEND_WEBHOOK_SECRET`.
- **When you're ready for public signup:** set `AUTH_OPEN_SIGNUP=true` (and widen or empty
  `AUTH_ALLOWED_EMAIL_DOMAINS`), and set `TURNSTILE_SECRET_KEY` (Cloudflare Turnstile) before
  announcing anything — with both set, signup requires a captcha; the UI passes the token as
  `captchaToken`.
