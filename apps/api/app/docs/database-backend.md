# Storage model: PostgreSQL

PostgreSQL is the product's database. Everything the API persists lives in **one
table** of JSONB documents, and every domain repository is a thin translation
layer over it.

A Cosmos DB driver used to sit beside this one, selectable with the same switch.
It has been removed — `dbDriver` now chooses between Postgres and an in-memory
implementation used by the tests.

## The switch

```json
{
  "dbDriver": "postgres", // "postgres" | "memory"
  "database": {
    "url": "postgresql://user:pass@host:5432/ropeteam",
    "tableName": "documents",
    "ssl": false // true where the server requires TLS
  }
}
```

The connection string is a secret — in real envs keep `database.url` empty in
JSON and pass `DATABASE_URL` via `.env` (local) or the hosted runtime.

**Precedence** (highest wins):

1. `DB_DRIVER` env var — quick runtime override (`DB_DRIVER=postgres`)
2. `dbDriver` field in config
3. Auto: Postgres if `database.url` / `DATABASE_URL` is set, else in-memory

`memory` is a local-dev and test convenience: a fresh checkout boots and can log
in before any database is wired. It persists nothing. In production the readiness
probe deliberately reports **down** when the memory driver is selected, because
reaching it there means `DATABASE_URL` is missing and every write would be lost
on the next restart.

## Run it locally

1. Have a Postgres running and a database created (`createdb ropeteam`).
2. Set the switch + URL (above), or just:
   ```bash
   DB_DRIVER=postgres DATABASE_URL=postgres://user:pass@localhost:5432/ropeteam pnpm start:dev
   ```
3. That's it. The table, indexes, and TTL view **auto-create on boot**.

If the DB user the API runs as can't create tables, a privileged user can
pre-create the schema once:

```bash
DATABASE_URL=... pnpm postgres:setup          # add DATA_MODE=demo for the demo table
```

Check it's live: `GET /health/readiness` → `{"postgres":{"status":"up"}}`.

## The documents table

One table, one row per domain object:

| column       | purpose                                                      |
| ------------ | ------------------------------------------------------------ |
| `org_id`     | the tenant — see [Multi-tenancy](#multi-tenancy)             |
| `pk`         | partition key — the natural grouping (ownerId, recipientId…) |
| `id`         | the object's own id; `PRIMARY KEY (org_id, pk, id)`          |
| `type`       | discriminator — one of `DOC_TYPE` (see below)                |
| `doc`        | the domain object itself, verbatim, as JSONB                 |
| `version`    | optimistic-concurrency counter for compare-and-swap writes   |
| `expires_at` | per-document TTL; `NULL` means "never expires"               |

`pk` is chosen so the common read is a single-partition query — tasks partition
by `ownerId` so "my tasks" is one lookup, chat messages by thread key so a whole
conversation sits together, notifications by `recipientId`.

Indexes: `(org_id, type, pk)`, `(org_id, type, id)`, and a partial index on
`expires_at`. Every read the base repository issues leads with `org_id`, so an
index that doesn't start with it can't be used for a seek — which is also why the
old standalone `(type)` index is gone (redundant) along with the
`gin (doc jsonb_path_ops)` index: `jsonb_path_ops` only answers `@>` against the
indexed expression itself, and nothing queries containment on `doc`. (The one
`@>` in the codebase is `doc->'members' @> …` in the teams repository — a
different expression the index never served.)

## Multi-tenancy

One person (one email) can belong to many organizations, with a per-org role and
profile. Isolation is enforced in **one place**: `PostgresBaseRepository`.

- **The scope is ambient.** `src/common/context/org-context.ts` holds an
  `AsyncLocalStorage<OrgContext>`. Entry points call `runInOrg({ orgId, userId,
role }, …)`; everything underneath — including anything it awaits — inherits it.
- **Every statement constrains `org_id`,** and the value comes from that scope,
  never from an argument a caller could forget or a request could forge.
  `currentOrgId()` **throws** when there is no scope, so an unscoped code path
  fails closed instead of reading across tenants.
- **Call sites didn't change.** Repositories pass their own `whereSql` with their
  own `$1..$n`; the base repository _appends_ the org param and wraps the clause:
  `WHERE org_id = $n AND (<caller's clause>)`. The parentheses are load-bearing —
  several clauses contain a top-level `OR`.
- **Global documents.** A short list of types is genuinely not tenant-scoped and
  lives under the all-zero sentinel org: `USER` (identity is shared across the
  orgs a person belongs to; per-org state lives on `ORG_MEMBER`), `ORG` (the
  tenant record can't live inside its own scope), and `OTP` + the three OAuth
  state types (issued before we know the org). The list is `GLOBAL_DOC_TYPES` in
  `doc-types.ts`; **adding a `DOC_TYPE` means deciding which side of that line it
  falls on**, and the default is tenant-scoped.
- **Two deliberate holes,** both reads, both greppable as
  `queryDocsAcrossOrgs(`: "which orgs does this user belong to?" (the org
  switcher) and "which org does this invite token belong to?" (redemption). Both
  run before an org is known; both are keyed to a single user or a single random
  token. `runUnscoped(reason, …)` is _not_ one of these — it means "the global
  partition", not "every partition".
- **Listings are always bounded** by `DEFAULT_PAGE_SIZE`, whether or not the
  caller asked for a limit.

Greenfield: there is no migration or backfill. A database created before
multi-tenancy keeps its old, org-less table (`CREATE TABLE IF NOT EXISTS` is a
no-op against it) and must be dropped and recreated rather than patched.

The `<table>_live` view is `security_invoker = true` so that a future RLS policy
on the base table can't be bypassed by reading through the view.

### `DOC_TYPE` — the discriminator

`src/modules/storage/doc-types.ts` holds the enum. **Its values are persisted.**
Every stored row is already tagged with one, so changing a value doesn't migrate
those rows, it orphans them. Add members freely; never edit or reuse a value.

## TTL: the live view + the reaper

Postgres has no native per-row TTL, so expiry is two mechanisms that together
behave like one:

- **`<table>_live` view** — selects only rows where `expires_at IS NULL OR
expires_at > now()`. Reads go through the view, so an expired row becomes
  invisible the instant it lapses, with no cleanup required first.
- **The reaper** — a periodic `DELETE … WHERE expires_at <= now()` in
  `PostgresService`, reclaiming the space the view is merely hiding.

Correctness comes from the view; the reaper is only housekeeping. That split is
why a slow or skipped reaper run can never expose an expired OTP.

Users of TTL: OTPs, the three OAuth state stores, notifications (~90 days), and
rope sync events.

> The reaper currently runs on every replica, so N instances issue N identical
> DELETEs. Harmless at one instance; move it to a dedicated worker or a
> Postgres-side scheduled job before scaling out.

## The repository-contract pattern

Each domain has **one contract class** and **one Postgres subclass**:

```
tasks.repository.ts            ← the contract, and a working in-memory implementation
tasks.repository.postgres.ts   ← `PostgresTasksRepository extends TasksRepository`
```

The contract class is not abstract — it is a complete in-memory implementation
backed by a `Map`. Its methods are `async` even though nothing awaits, so the
Postgres subclass drops in without a single caller branching on storage type.

Each module's provider factory picks one:

```ts
{
  provide: TasksRepository,
  useFactory: (cfg: AppConfigService, pg: PostgresBaseRepository) => {
    if (cfg.dbDriver() === 'postgres') return new PostgresTasksRepository(pg);
    return new TasksRepository();
  },
  inject: [AppConfigService, PostgresBaseRepository],
}
```

`PostgresBaseRepository` carries the shared SQL — point reads, upserts,
compare-and-swap replaces, deletes, and `queryDocs` for predicate queries — so
each domain repository is mostly a set of `type`/`pk` choices and WHERE clauses.

### The memory driver is a test dependency

The whole test suite runs on the contract classes: no database, no container, no
fixtures to reset between specs. That is why they stay real implementations
rather than throwing stubs — deleting or hollowing one breaks every spec that
exercises the domain above it.

## Demo mode

`DATA_MODE=demo` repoints every sink that outlives the process: the documents
table (`documents` → `documents_demo`), the blob container, and mail (forced to
the `console` transport, logged and never delivered). Real is the default so a
forgotten flag lands on real data rather than silently demoing an empty set. See
`src/config/data-mode.ts`.
