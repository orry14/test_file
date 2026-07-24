# ropeteam-api

Backend for **Ropeteam** — the AI team-management OS. NestJS (ESM) + PostgreSQL, with
passwordless **email + OTP** authentication.

## Stack

- NestJS 11, TypeScript (NodeNext ESM), Node 20+
- **PostgreSQL** — single JSONB `documents` table, documents discriminated by a `type` field
  (a Cosmos DB driver also exists and is selectable; see [docs/database-backend.md](docs/database-backend.md))
- JWT (HS256) access tokens, global `JwtAuthGuard` (routes opt out with `@Public()`)
- Config from **environment variables** in hosted envs, `src/config/coder.json` locally

## Run locally

```bash
cd app
pnpm install
cp src/config/coder.json.example src/config/coder.json   # then edit it
pnpm start:dev        # http://localhost:3000  ·  Swagger at /api/docs
```

`coder.json` is gitignored. Fill in:

- `auth.jwtSecret` — 32+ random characters (`openssl rand -base64 48`).
- `auth.allowedEmailDomains` — domains allowed to sign up (e.g. `["example.com"]`).
- `auth.bootstrapAdminEmails` — emails that get the `admin` role. Everyone else is a `member`.
- `database.url` — your Postgres (or set `DATABASE_URL` in `.env`, which wins).

With `mail.provider: "console"` the OTP is printed to the server log, so login works
without any mail account.

### Database

The `documents` table, its indexes and the TTL view **auto-create on boot** — a fresh
Postgres needs no migration step. If the API's DB user can't create tables, pre-create the
schema once with a privileged user:

```bash
DATABASE_URL=... pnpm postgres:setup
```

Check it's live: `GET /health/readiness` → `{"database":{"status":"up"}}`.

Leave `DATABASE_URL` unset locally and the repositories fall back to **in-memory** stores so
the app still runs (data resets on restart). In `TCENV=production` that fallback is treated
as a broken deploy and readiness reports **down** — see [DEPLOYMENT.md](DEPLOYMENT.md).

## Configuration

Config resolves in this order (later wins):

1. `APP_CONFIG_JSON` — a full JSON blob of the config shape
2. `src/config/coder.json` — **local development only**; never read when `TCENV` is a hosted env
3. Individual `UPPER_SNAKE` environment variables, deep-merged on top

So a single env var always beats the blob it overlays. Every variable is documented in
[.env.example](.env.example). In production the schema **refuses to boot** on four
unrecoverable misconfigurations: a `console` mail provider, empty CORS origins, a JWT secret
under 32 characters (or the example placeholder), and an empty email-domain allowlist.

## Deployment

See **[DEPLOYMENT.md](DEPLOYMENT.md)** for the Railway runbook — service setup, Postgres,
the full environment-variable list, custom domains, and troubleshooting.

## Demo vs real data

The API serves either the **real** dataset (default) or a **demo** dataset of dummy people,
chosen at boot by `DATA_MODE`, with no code change. Only the table differs, so the two are
physically isolated and can never mix:

| `DATA_MODE`    | Postgres table   | Data         |
| -------------- | ---------------- | ------------ |
| unset / `real` | `documents`      | real team    |
| `demo`         | `documents_demo` | dummy people |

**Real is the default** — forget the flag and you get real data, never an empty demo by
surprise. Confirm which dataset an instance is serving at `GET /` or in the startup log.
Demo mode also forces the mail transport to `console`, so a demo can never send real email.

```bash
pnpm start:dev     # real data (default)
pnpm start:demo    # demo data  (DATA_MODE=demo)
pnpm seed:demo     # seed dummy users + check-ins
```

## Auth flow

| Step                     | Endpoint                     | Body             | Returns                                         |
| ------------------------ | ---------------------------- | ---------------- | ----------------------------------------------- |
| 1. Sign up / start login | `POST /api/auth/signup`      | `{ email }`      | `{ message, expiresInSeconds }` (emails an OTP) |
| 2. Resend                | `POST /api/auth/request-otp` | `{ email }`      | same                                            |
| 3. Verify                | `POST /api/auth/verify-otp`  | `{ email, otp }` | `{ accessToken, tokenType, user }`              |
| Current user             | `GET /api/me` (Bearer)       | —                | the user                                        |

Only whitelisted email domains may sign up; deactivated users are refused.

> **Single-tenant today.** `allowedEmailDomains` and `bootstrapAdminEmails` are global
> config, and there is no organization entity — the first org is configured at deploy time.
> Multi-tenant self-serve signup is planned; see the spin-out plan.

## Roster import

Bring a whole team on in one step: `GET /api/users/import/template` downloads a CSV,
`POST /api/users/import` uploads it back (admin only). Columns: `email` (required), `name`,
`role` (`admin`|`member`), `manager` (optional). Excel exports work — the parser handles
comma and semicolon delimiters, BOMs, CRLF, and `first name`/`last name` columns. Importing
creates people as `invited`; it does **not** email them (they sign in with OTP).

Roster files are customer data — never commit one.

## Verify

```bash
pnpm verify     # format + lint + typecheck + test + build
```
