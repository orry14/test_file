import type { OperationInput, SqlParameter } from '@azure/cosmos';
import { Injectable, Logger } from '@nestjs/common';
import { CosmosService } from './cosmos.service.js';
import { type DocType, stripCosmosMeta } from './cosmos.types.js';

export interface QueryOptions {
  /** Append `OFFSET @offset LIMIT @limit` to the query. */
  offset?: number;
  limit?: number;
}

/**
 * Shared Cosmos plumbing — point reads, upserts, deletes, SQL queries, and
 * transactional batches — always scoped to the configured single container.
 *
 * Domain repositories (UsersRepository, OtpStore, TasksRepository, …) inject
 * this and call into it from their `override` methods. This is composition
 * instead of inheritance because each domain repo already extends an
 * in-memory contract class (UsersRepository, OtpStore) for the test pattern,
 * and TypeScript doesn't allow multiple inheritance.
 */
@Injectable()
export class CosmosBaseRepository {
  private readonly logger = new Logger(CosmosBaseRepository.name);

  constructor(private readonly cosmos: CosmosService) {}

  /** Point-read using (id, pk). Returns null on 404 OR type mismatch. */
  async pointRead<T>(docType: DocType, id: string, pk: string): Promise<T | null> {
    const meta = await this.pointReadWithEtag<T>(docType, id, pk);
    return meta?.doc ?? null;
  }

  /**
   * Point-read that preserves the document's `_etag` alongside the stripped
   * domain shape. Use this when the caller needs to do an optimistic-
   * concurrency update — pass `etag` back to {@link replace}.
   */
  async pointReadWithEtag<T>(
    docType: DocType,
    id: string,
    pk: string,
  ): Promise<{ doc: T; etag: string } | null> {
    try {
      const { resource } = await this.cosmos.dataContainer().item(id, pk).read();
      if (!resource || resource.type !== docType) return null;
      const etag = (resource as { _etag?: string })._etag ?? '';
      const doc = stripCosmosMeta<T>(resource) as T;
      return { doc, etag };
    } catch (err) {
      const code = (err as { code?: number }).code;
      if (code === 404) return null;
      throw err;
    }
  }

  /**
   * Upsert a domain object. We stamp `pk`, `type`, and optionally `ttl`
   * before sending. Returns the stored shape with Cosmos meta stripped.
   *
   * Type-collision guard: Cosmos identifies a document by `(pk, id)`, NOT
   * by the application-level `type` field. If two repositories pick the
   * same `(pk, id)` for different `type`s (e.g. user + slack_connection +
   * automation_seed_marker — all keyed `(userId, userId)` in past versions
   * of this codebase), an upsert silently overwrites the other doc. By
   * the time `pointRead` filters on `type` it returns null, and the row
   * looks "deleted." We refuse the upsert in that case so the bug
   * surfaces loudly at the write site rather than as mysterious data loss.
   */
  async upsert<T extends { id: string }>(
    docType: DocType,
    pk: string,
    domain: T,
    opts?: { ttl?: number },
  ): Promise<T> {
    try {
      const { resource: existing } = await this.cosmos.dataContainer().item(domain.id, pk).read();
      const existingType = (existing as { type?: string } | undefined)?.type;
      if (existing && existingType && existingType !== docType) {
        throw new Error(
          `Cosmos upsert refused — a doc with type="${existingType}" already exists at ` +
            `(pk=${pk}, id=${domain.id}); writing type="${docType}" would silently ` +
            'overwrite it. Choose a non-colliding id.',
        );
      }
    } catch (err) {
      const code = (err as { code?: number }).code;
      // 404 = no doc there yet; safe to proceed. Anything else is a real error.
      if (code !== 404) throw err;
    }

    const doc = { ...domain, pk, type: docType, ...(opts?.ttl ? { ttl: opts.ttl } : {}) };
    const { resource } = await this.cosmos.dataContainer().items.upsert(doc);
    return stripCosmosMeta<T>(resource as unknown as Record<string, unknown>) as T;
  }

  /**
   * Optimistic-concurrency replace. Pass the `etag` returned from
   * `pointReadWithEtag` (or any other read carrying it). Cosmos sends it as
   * `If-Match`; on a stale etag the SDK throws with `code === 412`, which the
   * caller should translate into a domain-specific conflict error.
   */
  async replace<T extends { id: string }>(
    docType: DocType,
    pk: string,
    domain: T,
    etag: string,
  ): Promise<T> {
    const doc = { ...domain, pk, type: docType };
    const { resource } = await this.cosmos
      .dataContainer()
      .item(domain.id, pk)
      .replace(doc, { accessCondition: { type: 'IfMatch', condition: etag } });
    return stripCosmosMeta<T>(resource as unknown as Record<string, unknown>) as T;
  }

  /** Point-delete using (id, pk). Returns true if a doc was removed, false on 404. */
  async pointDelete(id: string, pk: string): Promise<boolean> {
    try {
      await this.cosmos.dataContainer().item(id, pk).delete();
      return true;
    } catch (err) {
      const code = (err as { code?: number }).code;
      if (code === 404) return false;
      throw err;
    }
  }

  /**
   * Run a parameterised SQL query. The caller's WHERE clause MUST include
   * `c.type = @docType` (we bind @docType automatically). Pagination via
   * QueryOptions appends `OFFSET / LIMIT` to the query.
   */
  async query<T>(
    docType: DocType,
    sql: string,
    parameters: SqlParameter[] = [],
    opts: QueryOptions = {},
  ): Promise<T[]> {
    const finalSql = this.withPagination(sql, opts);
    const { resources } = await this.cosmos
      .dataContainer()
      .items.query<Record<string, unknown>>({
        query: finalSql,
        parameters: [{ name: '@docType', value: docType }, ...parameters],
      })
      .fetchAll();
    return resources.map((r) => stripCosmosMeta<T>(r) as T);
  }

  /**
   * Run a `SELECT VALUE COUNT(1) FROM c WHERE …` query and return the count.
   * The caller supplies the WHERE clause (which MUST include `c.type =
   * @docType`); we automatically wrap with `SELECT VALUE COUNT(1)` so they
   * never have to remember the Cosmos-specific projection.
   */
  async queryCount(
    docType: DocType,
    whereClause: string,
    parameters: SqlParameter[] = [],
  ): Promise<number> {
    const sql = `SELECT VALUE COUNT(1) FROM c WHERE ${whereClause}`;
    const { resources } = await this.cosmos
      .dataContainer()
      .items.query<number>({
        query: sql,
        parameters: [{ name: '@docType', value: docType }, ...parameters],
      })
      .fetchAll();
    return resources[0] ?? 0;
  }

  /**
   * Execute a transactional batch of operations against a single partition.
   * All ops succeed atomically or none apply. Cosmos requires every operation
   * in the batch to share `pk` — passing different keys throws at the SDK
   * level. Use this for "create N related docs at once" where partial writes
   * would leave the system in an invalid state.
   */
  async batch(pk: string, operations: OperationInput[]): Promise<void> {
    if (operations.length === 0) return;
    const response = await this.cosmos.dataContainer().items.batch(operations, pk);
    const code = response.code ?? 0;
    if (!response.result || code >= 400) {
      throw new Error(`Cosmos transactional batch failed (code=${code}, ops=${operations.length})`);
    }
  }

  private withPagination(sql: string, opts: QueryOptions): string {
    if (opts.offset === undefined && opts.limit === undefined) return sql;
    const offset = opts.offset ?? 0;
    const limit = opts.limit ?? 50;
    return `${sql} OFFSET ${offset} LIMIT ${limit}`;
  }
}
