import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Pool, type PoolConfig, type QueryResult, type QueryResultRow } from 'pg';
import { AppConfigService } from '../config/config.service.js';
import { MIGRATION_LOCK_ID, MIGRATIONS, migrationsTableSql } from './migrations.js';

/**
 * PostgreSQL client wrapper — the relational counterpart to CosmosService.
 *
 * Single-table model (mirrors the Cosmos single-container model): every domain
 * object lives as one row in the configured `documents` table, distinguished by
 * a `type` column, keyed by `(pk, id)`, with the domain shape stored in a JSONB
 * `doc` column. A companion `<table>_live` view hides rows whose per-doc TTL
 * (`expires_at`) has passed, giving Cosmos-style auto-expiry semantics on reads.
 *
 *   - Non-secret config (`tableName`, `ssl`) lives in `coder.json` under
 *     `database`. The connection string is a secret — read from
 *     `process.env.DATABASE_URL` in dev, or supplied by the hosted runtime.
 *   - Schema is created idempotently on boot (`CREATE TABLE IF NOT EXISTS …`),
 *     so a fresh local Postgres needs no manual migration. Against an existing
 *     database every statement is a no-op.
 */
@Injectable()
export class PostgresService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PostgresService.name);
  private pool: Pool | null = null;
  private cleanupTimer: NodeJS.Timeout | null = null;

  /** How often to hard-delete expired rows. Reads already hide them via the view. */
  private static readonly CLEANUP_INTERVAL_MS = 15 * 60 * 1000;

  constructor(private readonly cfg: AppConfigService) {}

  async onModuleInit(): Promise<void> {
    if (!this.isConfigured()) return;
    try {
      await this.ensureSchema();
      this.logger.log(`PostgreSQL ready (table="${this.table()}", view="${this.liveView()}")`);
    } catch (err) {
      // Best-effort, like CosmosService's TTL check: a schema/permission problem
      // logs loudly but does not block boot (readiness will fail instead).
      this.logger.warn(
        `Could not ensure Postgres schema: ${err instanceof Error ? err.message : 'unknown'}`,
      );
    }
    // Periodic reaper for expired rows (OTPs, OAuth states, rope events, …).
    // Postgres has no native TTL; the live view hides them, this removes them.
    // NOTE: this runs on every replica, so N instances issue N identical DELETEs
    // — harmless today at one instance (the losers just delete zero rows), but
    // it becomes needless write contention on the same hot rows once we scale
    // out. Move it to a dedicated worker (or a Postgres-side scheduled job) at
    // the point we run more than one API instance.
    this.cleanupTimer = setInterval(() => {
      void this.cleanupExpired().catch((err) =>
        this.logger.warn(
          `Expired-row cleanup failed: ${err instanceof Error ? err.message : 'unknown'}`,
        ),
      );
    }, PostgresService.CLEANUP_INTERVAL_MS);
    // Don't keep the event loop alive just for the reaper.
    this.cleanupTimer.unref?.();
  }

  isConfigured(): boolean {
    return this.cfg.isPostgresConfigured();
  }

  /** The active documents table name (already demo-swapped at config load). */
  table(): string {
    return assertIdent(this.cfg.dataTable);
  }

  /** The TTL-filtering read view paired with {@link table}. */
  liveView(): string {
    return assertIdent(`${this.cfg.dataTable}_live`);
  }

  private ensurePool(): Pool {
    if (this.pool) return this.pool;
    if (!this.isConfigured()) {
      throw new Error(
        'PostgreSQL is not configured — set DATABASE_URL (or database.url in coder.json)',
      );
    }
    const connectionString = this.cfg.postgresUrl;
    const config: PoolConfig = {
      connectionString,
      // Railway's smallest Postgres plan allows ~100 connections; 20 per replica
      // leaves room for a second replica, migrations, and a psql session while
      // still absorbing a burst without queueing.
      max: Number(process.env.PG_POOL_MAX ?? 20),
      // Every one of these exists to convert a hang into a fast, visible error.
      // With no timeouts, a saturated pool or a wedged network path leaves the
      // request promise pending forever: the client sees a spinner, the socket
      // stays open, and the next request takes the last free slot until the
      // whole API is silently stuck. Bounded waits mean the caller gets a 5xx,
      // readiness fails, and the platform can act.
      connectionTimeoutMillis: 2_000, // waiting for a free pool client
      idleTimeoutMillis: 30_000, // return idle clients so the server can reclaim them
      statement_timeout: 5_000, // server-side cap: Postgres cancels the query
      query_timeout: 5_000, // client-side cap, in case the server never answers
    };
    // Railway (like Azure Database for PostgreSQL) requires TLS and terminates
    // it with a public CA chain that isn't always in the Node trust store, so we
    // accept it without pinning. Railway bakes `sslmode=require` into the
    // connection string it hands out rather than expecting a separate flag —
    // honouring that spares every deploy from also having to set PG_SSL=true,
    // and a missing flag would otherwise fail the connection outright.
    if (this.cfg.database.ssl || /[?&]sslmode=require\b/i.test(connectionString)) {
      config.ssl = { rejectUnauthorized: false };
    }
    this.pool = new Pool(config);
    this.pool.on('error', (err) => this.logger.error(`Idle Postgres client error: ${err.message}`));
    this.logger.log('PostgreSQL pool initialised');
    return this.pool;
  }

  /** Run a parameterised query. Thin passthrough so repositories share one pool. */
  async query<R extends QueryResultRow = QueryResultRow>(
    sql: string,
    params: unknown[] = [],
  ): Promise<QueryResult<R>> {
    return this.ensurePool().query<R>(sql, params as never[]);
  }

  /** Run `fn` inside a single transaction, rolling back on any throw. */
  async withTransaction<T>(fn: (client: import('pg').PoolClient) => Promise<T>): Promise<T> {
    const client = await this.ensurePool().connect();
    try {
      await client.query('BEGIN');
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Create the documents table, its indexes, and the TTL-filtering live view,
   * all `IF NOT EXISTS`. Idempotent and safe to run on every boot.
   */
  async ensureSchema(): Promise<void> {
    const table = this.table();
    const view = this.liveView();
    await this.query(buildSchemaSql(table, view));
    await this.runMigrations(table);
  }

  /**
   * Apply pending migrations once, in order, under an advisory lock.
   *
   * The baseline DDL above is idempotent and re-runs every boot. Anything that
   * CHANGES an existing table goes through here instead, so it executes once
   * and leaves a row saying so — schema history stops being "whatever the
   * current template string happens to say".
   */
  private async runMigrations(table: string): Promise<void> {
    await this.query(migrationsTableSql(table));
    const applied = await this.query<{ id: string }>(`SELECT id FROM ${table}_migrations`);
    const done = new Set(applied.rows.map((r) => r.id));
    const pending = MIGRATIONS.filter((m) => !done.has(m.id));
    if (!pending.length) return;

    // One writer at a time. With a single instance nothing races; the lock is
    // here so that stops being load-bearing the day a second one starts.
    await this.withTransaction(async (client) => {
      await client.query('SELECT pg_advisory_xact_lock($1)', [MIGRATION_LOCK_ID]);
      // Re-read inside the lock: another booting instance may have applied
      // these between our check above and acquiring it.
      const now = await client.query(`SELECT id FROM ${table}_migrations`);
      const stillDone = new Set((now.rows as { id: string }[]).map((r) => r.id));
      for (const m of MIGRATIONS) {
        if (stillDone.has(m.id)) continue;
        this.logger.log(`Applying migration ${m.id}`);
        await client.query(m.sql(table));
        await client.query(`INSERT INTO ${table}_migrations (id) VALUES ($1)`, [m.id]);
      }
    });
  }

  /** Hard-delete rows past their TTL. Returns the number removed. */
  async cleanupExpired(): Promise<number> {
    const res = await this.query(
      `DELETE FROM ${this.table()} WHERE expires_at IS NOT NULL AND expires_at <= now()`,
    );
    const removed = res.rowCount ?? 0;
    if (removed > 0) this.logger.debug(`Reaped ${removed} expired row(s)`);
    return removed;
  }

  async onModuleDestroy(): Promise<void> {
    if (this.cleanupTimer) clearInterval(this.cleanupTimer);
    this.cleanupTimer = null;
    await this.pool?.end();
    this.pool = null;
  }
}

/**
 * Guard every table/view identifier we interpolate into SQL. Names come from
 * config (`database.tableName`, demo-swapped), never from request data, but this
 * keeps the interpolation provably injection-free.
 */
export function assertIdent(name: string): string {
  if (!/^[a-z_][a-z0-9_]*$/.test(name)) {
    throw new Error(`Unsafe SQL identifier: "${name}"`);
  }
  return name;
}

/**
 * DDL for one documents table + its indexes + its live view. Exported for the
 * setup tool.
 *
 * Multi-tenancy: `org_id` is the leading column of the primary key and of every
 * lookup index, because it is the leading column of every query —
 * PostgresBaseRepository puts `org_id = $n` in front of the caller's predicate
 * on all reads, so an index that doesn't start with it can't be used for a seek.
 * Rows that are genuinely not tenant-scoped (see GLOBAL_DOC_TYPES) live under
 * the all-zero sentinel, which is also the column default: an existing row that
 * predates tenancy, or a row written by a tool that never sets the column, lands
 * in the global partition rather than inside somebody's tenant.
 *
 * The index set is deliberately small — every index is write amplification on a
 * table that takes a row per check-in, notification and sync event:
 *   - `(org_id, type, pk)` and `(org_id, type, id)` cover the two shapes every
 *     repository actually issues: "this partition's rows of this type" and
 *     "this row of this type by id".
 *   - the old standalone `(type)` index is gone: it is a strict prefix-redundant
 *     subset of the composite indexes above for any query that also filters
 *     `org_id`, which is now all of them.
 *   - the old `gin (doc jsonb_path_ops)` index is gone: `jsonb_path_ops` only
 *     answers `@>` applied to the indexed expression itself, and nothing in the
 *     codebase tests containment on `doc`. (The one `@>` we do use is
 *     `doc->'members' @> …` in the teams repository — a different expression the
 *     index could never serve.) It was pure write cost.
 *
 * `security_invoker = true` on the live view (PG 15+): without it a view runs
 * with the *owner's* privileges, so once we add an RLS policy on the base table
 * every read through `<table>_live` would bypass it — the view would become a
 * hole punched straight through row-level security. Setting it now means the
 * policy applies the day it is written, instead of depending on someone
 * remembering to change the view first.
 *
 * NO MIGRATION / BACKFILL: this is greenfield — Postgres starts empty, so there
 * is nothing to move and no `ALTER TABLE` here. The consequence is that a dev
 * database created *before* this change keeps its old, org-less table (CREATE
 * TABLE IF NOT EXISTS is a no-op against it) and will fail on the first query
 * referencing `org_id`. The fix there is to drop the table and let boot recreate
 * it, not to add a migration.
 */
export function buildSchemaSql(table: string, view: string): string {
  assertIdent(table);
  assertIdent(view);
  return `
    CREATE TABLE IF NOT EXISTS ${table} (
      org_id     text        NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000',
      pk         text        NOT NULL,
      id         text        NOT NULL,
      type       text        NOT NULL,
      doc        jsonb       NOT NULL,
      version    integer     NOT NULL DEFAULT 1,
      expires_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (org_id, pk, id)
    );
    CREATE INDEX IF NOT EXISTS ${table}_org_type_pk_idx ON ${table} (org_id, type, pk);
    CREATE INDEX IF NOT EXISTS ${table}_org_type_id_idx ON ${table} (org_id, type, id);
    CREATE INDEX IF NOT EXISTS ${table}_expires_idx ON ${table} (expires_at) WHERE expires_at IS NOT NULL;
    -- NO EXPRESSION INDEX OVER THE doc COLUMN. Such an index puts doc into
    -- the HOT-blocking attribute set, and because EVERY write in this store
    -- updates doc, it turns every update of every doc type into a non-HOT
    -- update — new entries in all indexes, more bloat, more vacuum. Measured
    -- on production: adding one such index took the table from 98.4% HOT
    -- (338,463 of 343,854 lifetime) to 0% (0 of 53 in a 90s sample), for a
    -- chat index serving 0 rows. A partial predicate does NOT save you; HOT
    -- ignores it.
    --
    -- Thread reads are already served by the org_type_pk index: chat rows
    -- key pk = threadKey, so (org_id, type, pk) resolves a thread directly and
    -- only the in-thread ORDER BY is left, which is trivial at thread size.
    -- When chat volume makes that ordering matter, promote createdAt to a REAL
    -- column written once at insert (never updated, so it cannot block HOT),
    -- or give chat its own table.
    CREATE OR REPLACE VIEW ${view} WITH (security_invoker = true) AS
      SELECT * FROM ${table} WHERE expires_at IS NULL OR expires_at > now();
  `;
}
