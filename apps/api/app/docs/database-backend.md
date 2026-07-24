# Database backend: Cosmos DB ↔ PostgreSQL

The API can run on **either** Cosmos DB or PostgreSQL, chosen by a single switch.
Both backends are fully supported and coexist in the codebase — only the one you
select ever connects, so switching is safe and reversible (no data is touched on
the other side).

## The switch

Pick the backend with **one field** — `dbDriver` — in config, and give that
backend its connection details.

**`coder.json` (local) / Azure App Configuration (hosted):**

```json
{
  "dbDriver": "postgres", // "postgres" | "cosmos" | "memory"
  "database": {
    "url": "postgresql://user:pass@host:5432/team_management",
    "tableName": "documents",
    "ssl": false // true for Azure Database for PostgreSQL
  }
}
```

The connection string is a secret — in real envs keep `database.url` empty in
JSON and pass `DATABASE_URL` via `.env` (local) or the hosted runtime / Key Vault.

**Precedence** (highest wins):

1. `DB_DRIVER` env var — quick runtime override (`DB_DRIVER=postgres`)
2. `dbDriver` field in config
3. Auto: Postgres if `database.url` / `DATABASE_URL` is set, else Cosmos if
   `cosmosDb.*` is set, else in-memory

## Run it on Postgres (local)

1. Have a Postgres running and a database created (`createdb team_management`).
2. Set the switch + URL (above), or just:
   ```bash
   DB_DRIVER=postgres DATABASE_URL=postgres://user:pass@localhost:5432/team_management pnpm start:dev
   ```
3. That's it. The `documents` table, indexes, and TTL view **auto-create on boot**.
   Nothing else to run.

If the DB user the API runs as can't create tables, a privileged user can
pre-create the schema once:

```bash
DATABASE_URL=... pnpm postgres:setup          # add DATA_MODE=demo for the demo table
```

Check it's live: `GET /health/readiness` → `{"postgres":{"status":"up"}}`.

## What each value means

| Setting      | Cosmos                           | Postgres                        |
| ------------ | -------------------------------- | ------------------------------- |
| Switch       | `dbDriver: "cosmos"`             | `dbDriver: "postgres"`          |
| Details      | `cosmosDb.url` + `COSMOS_DB_KEY` | `database.url` / `DATABASE_URL` |
| Demo mode    | container `…-Demo`               | table `documents_demo`          |
| Health probe | reads the Cosmos DB resource     | `SELECT 1`                      |

## How it works (for reviewers)

- **Storage model:** the Cosmos single-container model is mirrored as a single
  JSONB `documents` table — `(pk, id, type, doc jsonb, version, expires_at)`.
  Every domain object is stored verbatim in `doc`, scoped by `type`.
- **Repositories:** each domain has three implementations behind one contract
  class — in-memory (tests), `*.repository.cosmos.ts`, `*.repository.postgres.ts`.
  Each module's factory binds the one the switch selects.
- **TTL** (OTPs, OAuth states, notifications, rope events): a `documents_live`
  view hides expired rows on read, and a background reaper deletes them — the
  Postgres equivalent of Cosmos per-doc TTL.
- **Nothing else changes:** controllers, services, and the web UI / desktop app
  are untouched — they talk to the same API.

## Important: no data is migrated automatically

Switching to Postgres starts from an **empty** database (seed with the existing
`pnpm seed:*` tools). It does **not** copy existing Cosmos data. If real Cosmos
data must be carried over, that's a separate one-shot copy step — ask before a
production cutover.

## Rollback

Set `dbDriver` back to `"cosmos"` (or `DB_DRIVER=cosmos`) and restart. The Cosmos
path is unchanged, so it's an instant revert.
