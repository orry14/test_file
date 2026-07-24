import { Injectable } from '@nestjs/common';
import type { DocType } from '../cosmos/cosmos.types.js';
import { PostgresService } from './postgres.service.js';

export interface QueryOptions {
  /** ORDER BY expression over the view's columns, e.g. `doc->>'createdAt' DESC`. */
  orderBy?: string;
  /** Append `OFFSET / LIMIT`. Matches the Cosmos base: when either is set the other defaults (offset 0, limit 50). */
  offset?: number;
  limit?: number;
}

/**
 * Postgres counterpart to CosmosBaseRepository — point reads, upserts, deletes,
 * and JSONB queries against the single `documents` table, mirrored method-for-
 * method so the `*.repository.postgres.ts` files read like their Cosmos twins.
 *
 * Reads go through the `<table>_live` view (TTL-expired rows hidden); writes go
 * to the base table. The domain object is stored verbatim in the `doc` column,
 * with `type` / `pk` / `id` / `expires_at` / `version` as sidecar columns — so
 * a read returns `doc` directly, no metadata stripping needed.
 *
 * Domain repositories inject this and call into it from their `override`
 * methods (composition, same rationale as the Cosmos base — each domain repo
 * already extends its in-memory contract class for the test pattern).
 */
@Injectable()
export class PostgresBaseRepository {
  constructor(private readonly pg: PostgresService) {}

  /** Point-read using (id, pk), scoped to `type`. Returns null on miss OR type mismatch. */
  async pointRead<T>(docType: DocType, id: string, pk: string): Promise<T | null> {
    const res = await this.pg.query<{ doc: T }>(
      `SELECT doc FROM ${this.pg.liveView()} WHERE type = $1 AND id = $2 AND pk = $3`,
      [docType, id, pk],
    );
    return res.rows[0]?.doc ?? null;
  }

  /**
   * Point-read that also returns the row's `version` (the Postgres analogue of
   * Cosmos's `_etag`). Pass `version` back to {@link replace} for an
   * optimistic-concurrency update.
   */
  async pointReadWithVersion<T>(
    docType: DocType,
    id: string,
    pk: string,
  ): Promise<{ doc: T; version: number } | null> {
    const res = await this.pg.query<{ doc: T; version: number }>(
      `SELECT doc, version FROM ${this.pg.liveView()} WHERE type = $1 AND id = $2 AND pk = $3`,
      [docType, id, pk],
    );
    const row = res.rows[0];
    return row ? { doc: row.doc, version: row.version } : null;
  }

  /**
   * Upsert a domain object at `(pk, id)`.
   *
   * TTL: when `opts.ttlSeconds` is given, `expires_at = now() + interval`. When
   * it is omitted, an INSERT leaves `expires_at` NULL (never expires) and an
   * UPDATE *preserves* the existing `expires_at` — so a plain re-save (e.g.
   * incrementing OTP attempts) does not extend or clear the original expiry.
   *
   * Type-collision guard: a document is identified by `(pk, id)`, NOT by
   * `type` — exactly as in Cosmos. If a row already exists at `(pk, id)` with a
   * different `type`, we refuse rather than silently overwrite it, so the bug
   * surfaces at the write site instead of as mysterious data loss.
   */
  async upsert<T extends { id: string }>(
    docType: DocType,
    pk: string,
    domain: T,
    opts?: { ttlSeconds?: number },
  ): Promise<T> {
    const table = this.pg.table();

    const existing = await this.pg.query<{ type: string }>(
      `SELECT type FROM ${table} WHERE pk = $1 AND id = $2`,
      [pk, domain.id],
    );
    const existingType = existing.rows[0]?.type;
    if (existingType && existingType !== docType) {
      throw new Error(
        `Postgres upsert refused — a row with type="${existingType}" already exists at ` +
          `(pk=${pk}, id=${domain.id}); writing type="${docType}" would silently ` +
          'overwrite it. Choose a non-colliding id.',
      );
    }

    const ttl = opts?.ttlSeconds;
    const insertExpires = ttl != null ? 'now() + make_interval(secs => $5)' : 'NULL';
    const updateExpires = ttl != null ? 'EXCLUDED.expires_at' : `${table}.expires_at`;
    const params: unknown[] = [docType, pk, domain.id, JSON.stringify(domain)];
    if (ttl != null) params.push(ttl);

    const res = await this.pg.query<{ doc: T }>(
      `INSERT INTO ${table} (type, pk, id, doc, expires_at, version, created_at, updated_at)
       VALUES ($1, $2, $3, $4::jsonb, ${insertExpires}, 1, now(), now())
       ON CONFLICT (pk, id) DO UPDATE SET
         doc        = EXCLUDED.doc,
         type       = EXCLUDED.type,
         expires_at = ${updateExpires},
         version    = ${table}.version + 1,
         updated_at = now()
       RETURNING doc`,
      params,
    );
    return res.rows[0].doc;
  }

  /**
   * Optimistic-concurrency replace. Pass the `version` from
   * {@link pointReadWithVersion}. On a stale version no row matches and we throw
   * with `code === 412`, mirroring the Cosmos SDK's If-Match failure so callers
   * can translate it into a domain-specific conflict error.
   */
  async replace<T extends { id: string }>(
    docType: DocType,
    pk: string,
    domain: T,
    version: number,
  ): Promise<T> {
    const res = await this.pg.query<{ doc: T }>(
      `UPDATE ${this.pg.table()} SET doc = $1::jsonb, version = version + 1, updated_at = now()
       WHERE pk = $2 AND id = $3 AND type = $4 AND version = $5
       RETURNING doc`,
      [JSON.stringify(domain), pk, domain.id, docType, version],
    );
    if (!res.rows[0]) {
      const err = new Error('Postgres replace failed — stale version (concurrent update)');
      (err as { code?: number }).code = 412;
      throw err;
    }
    return res.rows[0].doc;
  }

  /** Point-delete using (id, pk). Returns true if a row was removed. */
  async pointDelete(id: string, pk: string): Promise<boolean> {
    const res = await this.pg.query(`DELETE FROM ${this.pg.table()} WHERE id = $1 AND pk = $2`, [
      id,
      pk,
    ]);
    return (res.rowCount ?? 0) > 0;
  }

  /**
   * Run a JSONB query and return the domain docs. `whereSql` is the caller's
   * WHERE clause (which MUST bind `type = $1` — pass the doc type as the first
   * param); `$2…` are the caller's own params. Pagination appends `OFFSET /
   * LIMIT`, matching the Cosmos base's semantics.
   */
  async queryDocs<T>(whereSql: string, params: unknown[], opts: QueryOptions = {}): Promise<T[]> {
    let sql = `SELECT doc FROM ${this.pg.liveView()} WHERE ${whereSql}`;
    if (opts.orderBy) sql += ` ORDER BY ${opts.orderBy}`;
    if (opts.offset !== undefined || opts.limit !== undefined) {
      const offset = Number(opts.offset ?? 0);
      const limit = Number(opts.limit ?? 50);
      sql += ` OFFSET ${offset} LIMIT ${limit}`;
    }
    const res = await this.pg.query<{ doc: T }>(sql, params);
    return res.rows.map((r) => r.doc);
  }

  /** `SELECT COUNT(*)` over the live view. `whereSql` follows the same rules as {@link queryDocs}. */
  async count(whereSql: string, params: unknown[]): Promise<number> {
    const res = await this.pg.query<{ n: number }>(
      `SELECT COUNT(*)::int AS n FROM ${this.pg.liveView()} WHERE ${whereSql}`,
      params,
    );
    return res.rows[0]?.n ?? 0;
  }

  /**
   * `SELECT DISTINCT <selectExpr>` over the live view — for projections like
   * "every distinct userId". `selectExpr` is a JSON accessor
   * (e.g. `doc->>'userId'`); `whereSql` binds `type = $1`.
   */
  async distinctValues(selectExpr: string, whereSql: string, params: unknown[]): Promise<string[]> {
    const res = await this.pg.query<{ v: string | null }>(
      `SELECT DISTINCT ${selectExpr} AS v FROM ${this.pg.liveView()} WHERE ${whereSql}`,
      params,
    );
    return res.rows.map((r) => r.v).filter((v): v is string => v != null);
  }
}
