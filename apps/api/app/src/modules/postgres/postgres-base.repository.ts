import { Injectable } from '@nestjs/common';
import { currentOrgId, GLOBAL_ORG } from '../../common/context/org-context.js';
import { DOC_TYPE, GLOBAL_DOC_TYPES, type DocType } from '../storage/doc-types.js';
import { PostgresService } from './postgres.service.js';

export interface QueryOptions {
  /** ORDER BY expression over the view's columns, e.g. `doc->>'createdAt' DESC`. */
  orderBy?: string;
  /**
   * Append `OFFSET / LIMIT`. Both are optional; a LIMIT is applied either way —
   * see {@link DEFAULT_PAGE_SIZE}.
   */
  offset?: number;
  limit?: number;
}

/**
 * The row ceiling applied to every listing, whether or not the caller asked for
 * one.
 *
 * Before tenancy, `queryDocs` only emitted a LIMIT when the caller passed
 * `opts.limit`, which left ~14 listings (every `listAll`-shaped query) unbounded:
 * they were fine at seed-data scale and become an OOM the first time one tenant
 * has a large roster or a busy event log. Bounding them here fixes all of them
 * at once, in the one place that can't be forgotten.
 *
 * 1000 is chosen to sit at — not below — the largest limit any current caller
 * asks for (the notifications unread sweep), so the ceiling bounds the unbounded
 * queries without silently truncating a listing that works today. Anything that
 * genuinely needs more rows must paginate (`offset`) rather than raise this.
 */
export const DEFAULT_PAGE_SIZE = 1000;

/**
 * Split a writer's transient `searchText` off the object that gets stored.
 *
 * The property is a wire between a save site and the `search_tsv` sidecar,
 * never data: a transcript chunk hands its decrypted turns here while `doc`
 * keeps only the ciphertext, so persisting the property would put the
 * plaintext back beside the encryption it just paid for.
 */
export function splitSearchText<T extends { id: string }>(
  domain: T,
): { doc: T; searchText: string | null } {
  const { searchText, ...rest } = domain as T & { searchText?: unknown };
  return {
    doc: rest as unknown as T,
    searchText: typeof searchText === 'string' && searchText ? searchText : null,
  };
}

/** One search hit as the table returns it — the caller runs the doors. */
export interface SearchDocHit<T> {
  type: string;
  pk: string;
  id: string;
  doc: T;
  rank: number;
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
 *
 * ── TENANCY ────────────────────────────────────────────────────────────────
 * This class is the enforcement point for multi-tenancy. Every statement it
 * builds constrains `org_id`, and the value comes from the ambient
 * AsyncLocalStorage scope (see common/context/org-context.ts) — never from a
 * caller-supplied argument, because an argument can be forgotten or forged from
 * request data, whereas a missing scope throws.
 *
 * Isolation therefore does not depend on ~98 call sites remembering to filter:
 * a repository that never mentions orgs is still tenant-scoped, and a code path
 * that forgot to establish a scope fails closed instead of reading everything.
 */
@Injectable()
export class PostgresBaseRepository {
  constructor(private readonly pg: PostgresService) {}

  /**
   * Which partition a document of `docType` belongs to: the global one for the
   * handful of types that are genuinely not tenant-scoped, otherwise whatever
   * tenant the caller is currently acting inside — and an exception if they are
   * not inside one.
   */
  private orgIdFor(docType: DocType): string {
    return GLOBAL_DOC_TYPES.has(docType) ? GLOBAL_ORG : currentOrgId();
  }

  /**
   * Same decision for the write paths, plus one extra guard: a tenant-scoped
   * document must not be written while the caller is deliberately unscoped.
   *
   * `runUnscoped()` resolves `currentOrgId()` to GLOBAL_ORG, so without this
   * check an upsert of, say, a TASK inside an unscoped block would quietly land
   * in the global partition — a row no tenant can ever read again, and one that
   * a future cross-org query would hand to the wrong org. There is no legitimate
   * case for it: the escape hatch exists for pre-auth work on global types, so
   * we refuse loudly rather than create an orphan.
   */
  private orgIdForWrite(docType: DocType): string {
    const orgId = this.orgIdFor(docType);
    if (orgId === GLOBAL_ORG && !GLOBAL_DOC_TYPES.has(docType)) {
      throw new Error(
        `Refusing to write a tenant-scoped document (type="${docType}") outside a tenant: ` +
          'the active scope is GLOBAL_ORG (runUnscoped). Wrap the write in runInOrg(), or add ' +
          'this type to GLOBAL_DOC_TYPES if it is genuinely not tenant-scoped.',
      );
    }
    return orgId;
  }

  /**
   * Partition for the `whereSql`-style methods, which take no `docType`
   * argument — they follow the long-standing convention that the caller's clause
   * binds `type = $1`, so `params[0]` *is* the doc type. Reading it here is what
   * lets every existing call site become org-scoped without being edited.
   *
   * If `params[0]` is not a recognised global type — including when a caller
   * breaks the convention — we fall through to `currentOrgId()`, i.e. to the
   * tenant-scoped, throw-if-unscoped path. The failure mode of a mistake is
   * "sees nothing / crashes", never "sees everything".
   */
  private orgIdForParams(params: unknown[]): string {
    const first = params[0];
    if (typeof first === 'string' && GLOBAL_DOC_TYPES.has(first as DocType)) return GLOBAL_ORG;
    return currentOrgId();
  }

  /** Point-read using (id, pk), scoped to `type`. Returns null on miss OR type mismatch. */
  async pointRead<T>(docType: DocType, id: string, pk: string): Promise<T | null> {
    const res = await this.pg.query<{ doc: T }>(
      `SELECT doc FROM ${this.pg.liveView()} WHERE org_id = $1 AND type = $2 AND id = $3 AND pk = $4`,
      [this.orgIdFor(docType), docType, id, pk],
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
      `SELECT doc, version FROM ${this.pg.liveView()}
       WHERE org_id = $1 AND type = $2 AND id = $3 AND pk = $4`,
      [this.orgIdFor(docType), docType, id, pk],
    );
    const row = res.rows[0];
    return row ? { doc: row.doc, version: row.version } : null;
  }

  /**
   * Upsert a domain object at `(org_id, pk, id)`.
   *
   * TTL: when `opts.ttlSeconds` is given, `expires_at = now() + interval`. When
   * it is omitted, an INSERT leaves `expires_at` NULL (never expires) and an
   * UPDATE *preserves* the existing `expires_at` — so a plain re-save (e.g.
   * incrementing OTP attempts) does not extend or clear the original expiry.
   *
   * Type-collision guard: a document is identified by `(pk, id)`, NOT by
   * `type` — exactly as in Cosmos. If a row already exists at `(pk, id)` with a
   * different `type`, we refuse rather than silently overwrite it, so the bug
   * surfaces at the write site instead of as mysterious data loss. The probe is
   * itself org-scoped: two tenants may legitimately hold different documents at
   * the same `(pk, id)` — org B's write must not be blocked by, or compared
   * against, org A's row.
   */
  async upsert<T extends { id: string }>(
    docType: DocType,
    pk: string,
    domain: T,
    opts?: { ttlSeconds?: number },
  ): Promise<T> {
    const table = this.pg.table();
    const orgId = this.orgIdForWrite(docType);

    const ttl = opts?.ttlSeconds;
    // manager_id is mirrored into a REAL column so reporting-line reads can be
    // indexed. It cannot be an index over doc->>'managerId': that would put doc
    // in the HOT-blocking set and every write in this store would stop being a
    // HOT update. Kept in sync here so no save path can forget it.
    const managerId =
      docType === DOC_TYPE.USER
        ? ((domain as { managerId?: string | null }).managerId ?? null)
        : null;
    // project_key follows the same pattern for transcript rows — channel and
    // sidebar reads ask "recent transcripts for project X" across members.
    const projectKey =
      typeof (domain as { projectKey?: unknown }).projectKey === 'string'
        ? ((domain as { projectKey?: string }).projectKey ?? null)
        : null;
    // search_tsv is the third sidecar: a writer hands searchable text in
    // transiently and it is STRIPPED from the stored doc. What the writer
    // hands over is its own promise to keep — transcript chunks pass per-org
    // KEYED tokens, never raw words, because a tsvector keeps positions and
    // raw lexemes would read back as the conversation beside its ciphertext.
    const { doc, searchText } = splitSearchText(domain);
    const params: unknown[] = [
      orgId,
      docType,
      pk,
      domain.id,
      JSON.stringify(doc),
      managerId,
      projectKey,
      searchText,
    ];
    if (ttl != null) params.push(ttl);
    const ttlParam = ttl != null ? '$9' : null;
    const insertExpiresSql = ttlParam ? `now() + make_interval(secs => ${ttlParam})` : 'NULL';
    const updateExpiresSql = ttlParam ? 'EXCLUDED.expires_at' : `${table}.expires_at`;
    const tsvSql = `CASE WHEN $8::text IS NULL THEN NULL ELSE to_tsvector('simple', left($8::text, 100000)) END`;

    const res = await this.pg.query<{ doc: T }>(
      `INSERT INTO ${table} (org_id, type, pk, id, doc, manager_id, project_key, search_tsv, expires_at, version, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, ${tsvSql}, ${insertExpiresSql}, 1, now(), now())
       ON CONFLICT (org_id, pk, id) DO UPDATE SET
         doc         = EXCLUDED.doc,
         type        = EXCLUDED.type,
         manager_id  = EXCLUDED.manager_id,
         project_key = EXCLUDED.project_key,
         search_tsv  = EXCLUDED.search_tsv,
         expires_at = ${updateExpiresSql},
         version    = ${table}.version + 1,
         updated_at = now()
       WHERE ${table}.type = EXCLUDED.type
       RETURNING doc`,
      params,
    );
    // The type guard is the WHERE above rather than a preceding SELECT: every
    // write in this store used to pay a probe round trip to catch a collision
    // that should never happen, doubling the cost of the entire write path.
    // A refused UPDATE returns no row, so the rare case is detectable without
    // charging the common one for it — and only then do we read the offending
    // row, to name it in the error.
    const written = res.rows[0]?.doc;
    if (written) return written;

    const existing = await this.pg.query<{ type: string }>(
      `SELECT type FROM ${table} WHERE org_id = $1 AND pk = $2 AND id = $3`,
      [orgId, pk, domain.id],
    );
    const existingType = existing.rows[0]?.type;
    throw new Error(
      `Postgres upsert refused — a row with type="${existingType ?? 'unknown'}" already exists at ` +
        `(org=${orgId}, pk=${pk}, id=${domain.id}); writing type="${docType}" would silently ` +
        'overwrite it. Choose a non-colliding id.',
    );
  }

  /**
   * Optimistic-concurrency replace. Pass the `version` from
   * {@link pointReadWithVersion}. On a stale version no row matches and we throw
   * with `code === 412`, mirroring the Cosmos SDK's If-Match failure so callers
   * can translate it into a domain-specific conflict error.
   *
   * A row in another tenant is indistinguishable from a stale version here: both
   * match nothing, both raise 412. That is the correct conflation — a caller
   * outside the owning org has no business learning that the row exists.
   */
  async replace<T extends { id: string }>(
    docType: DocType,
    pk: string,
    domain: T,
    version: number,
  ): Promise<T> {
    const res = await this.pg.query<{ doc: T }>(
      `UPDATE ${this.pg.table()} SET doc = $1::jsonb, version = version + 1, updated_at = now()
       WHERE org_id = $2 AND pk = $3 AND id = $4 AND type = $5 AND version = $6
       RETURNING doc`,
      [JSON.stringify(domain), this.orgIdForWrite(docType), pk, domain.id, docType, version],
    );
    if (!res.rows[0]) {
      const err = new Error('Postgres replace failed — stale version (concurrent update)');
      (err as { code?: number }).code = 412;
      throw err;
    }
    return res.rows[0].doc;
  }

  /**
   * Point-delete using (id, pk). Returns true if a row was removed.
   *
   * `docType` is required only to resolve the partition — it is deliberately NOT
   * added to the WHERE clause, so the delete stays type-agnostic exactly as it
   * was before tenancy (a row written under an older type at the same key is
   * still removable). Every other method already takes the type first; this one
   * had to grow the parameter because a delete that cannot name its doc type
   * cannot know which tenant it is aimed at, and guessing is how you delete
   * somebody else's row.
   */
  async pointDelete(docType: DocType, id: string, pk: string): Promise<boolean> {
    const res = await this.pg.query(
      `DELETE FROM ${this.pg.table()} WHERE org_id = $1 AND id = $2 AND pk = $3`,
      [this.orgIdFor(docType), id, pk],
    );
    return (res.rowCount ?? 0) > 0;
  }

  /**
   * Run a JSONB query and return the domain docs. `whereSql` is the caller's
   * WHERE clause (which MUST bind `type = $1` — pass the doc type as the first
   * param); `$2…` are the caller's own params.
   *
   * Tenancy without touching call sites: the caller owns the `$1..$n` numbering
   * inside `whereSql`, and several callers build that SQL dynamically off
   * `params.length` (see the notifications repository). Renumbering to put the
   * org first would mean rewriting — and re-verifying — every one of those
   * clauses, with a silent off-by-one as the failure mode. So the org param is
   * APPENDED (it becomes `$${p.length}`) and the caller's clause is parenthesised
   * and AND-ed underneath it. Existing SQL is byte-identical, the placeholders it
   * refers to keep their numbers, and every listing in the codebase became
   * org-scoped without a single edit at the call site.
   *
   * The parentheses matter: `whereSql` frequently contains a top-level `OR`
   * (`fromId = $2 OR toId = $2`), and `org_id = $n AND a OR b` would bind as
   * `(org_id AND a) OR b` — an `OR` that escapes the tenant filter entirely.
   */
  /**
   * Full-text hits over the `search_tsv` sidecar, best first. Org-scoped like
   * every read; rows come back as pointers-plus-doc and EVERY hit must still
   * pass its own door at the caller — a match is not a grant.
   */
  async searchDocs<T>(
    types: string[],
    query: string,
    opts: { limit?: number; offset?: number; pkIn?: string[] } = {},
  ): Promise<SearchDocHit<T>[]> {
    const q = query.trim();
    if (!q) return [];
    const capped = Math.min(Math.max(1, Number(opts.limit ?? 100) || 1), DEFAULT_PAGE_SIZE);
    const offset = Math.max(0, Number(opts.offset ?? 0) || 0);
    // pkIn narrows the CANDIDATE set to partitions the caller may open —
    // without it, a ranked LIMIT fills with rows the caller's doors then
    // discard, starving accessible hits behind inaccessible ones.
    const params: unknown[] = [currentOrgId(), q, types];
    let pkSql = '';
    if (opts.pkIn) {
      params.push(opts.pkIn);
      pkSql = ` AND pk = ANY($${params.length}::text[])`;
    }
    const res = await this.pg.query<SearchDocHit<T>>(
      `SELECT type, pk, id, doc, ts_rank(search_tsv, q)::float8 AS rank
         FROM ${this.pg.liveView()}, plainto_tsquery('simple', $2) q
        WHERE org_id = $1 AND type = ANY($3::text[]) AND search_tsv @@ q${pkSql}
        ORDER BY rank DESC, updated_at DESC
        OFFSET ${offset} LIMIT ${capped}`,
      params,
    );
    return res.rows;
  }

  async queryDocs<T>(whereSql: string, params: unknown[], opts: QueryOptions = {}): Promise<T[]> {
    const p = [...params, this.orgIdForParams(params)];
    let sql = `SELECT doc FROM ${this.pg.liveView()} WHERE org_id = $${p.length} AND (${whereSql})`;
    if (opts.orderBy) sql += ` ORDER BY ${opts.orderBy}`;
    // Always bounded — see DEFAULT_PAGE_SIZE. `Number()` (not a raw
    // interpolation) keeps these provably numeric, since they are inlined rather
    // than bound.
    const offset = Number(opts.offset ?? 0);
    const limit = Math.min(Number(opts.limit ?? DEFAULT_PAGE_SIZE), DEFAULT_PAGE_SIZE);
    sql += ` OFFSET ${offset} LIMIT ${limit}`;
    const res = await this.pg.query<{ doc: T }>(sql, p);
    return res.rows.map((r) => r.doc);
  }

  /**
   * Every matching row, paged to completion.
   *
   * `queryDocs` applies {@link DEFAULT_PAGE_SIZE} whether or not a caller asks
   * for a limit, so a reader that means "all of X" and calls it directly gets
   * the first 1000 rows and NO indication that more exist. That failure is
   * silent and it is worse than slow: the caller computes a confident answer
   * over a partial set. Every "list everything" reader belongs here instead.
   *
   * Deliberately not the default for queryDocs: an unbounded query is exactly
   * what the row ceiling exists to prevent, and the choice to walk a whole type
   * should be visible at the call site.
   */
  async queryAllDocs<T>(
    whereSql: string,
    params: unknown[],
    opts: Omit<QueryOptions, 'offset' | 'limit'> = {},
  ): Promise<T[]> {
    const out: T[] = [];
    for (let offset = 0; ; offset += DEFAULT_PAGE_SIZE) {
      const page = await this.queryDocs<T>(whereSql, params, {
        // A stable order is required for paging to be correct at all — without
        // it Postgres may return overlapping or missing rows across pages.
        orderBy: opts.orderBy ?? 'id',
        offset,
        limit: DEFAULT_PAGE_SIZE,
      });
      out.push(...page);
      if (page.length < DEFAULT_PAGE_SIZE) break;
    }
    return out;
  }

  /**
   * The one deliberate hole in the boundary: a read that spans every tenant.
   *
   * Two lookups genuinely need it — "which orgs does this person belong to?" and
   * "which org does this invite token belong to?" — because both run *before* an
   * org is known and both target tenant-scoped rows, which no amount of scoping
   * can reach (`runUnscoped` means the GLOBAL_ORG partition, not all of them).
   *
   * It is a method rather than a context flag on purpose: a flag would disable
   * the tenant filter for everything an async subtree happens to call, while this
   * affects exactly one statement. `reason` is required, unused at runtime, and
   * exists so `queryDocsAcrossOrgs(` greps to the complete list of cross-tenant
   * reads in the codebase — today, two. Any addition to that list is a security
   * review, not a refactor.
   */
  async queryDocsAcrossOrgs<T>(
    reason: string,
    whereSql: string,
    params: unknown[],
    opts: QueryOptions = {},
  ): Promise<T[]> {
    if (!reason.trim()) {
      throw new Error('queryDocsAcrossOrgs requires a non-empty reason — it documents the hole');
    }
    let sql = `SELECT doc FROM ${this.pg.liveView()} WHERE ${whereSql}`;
    if (opts.orderBy) sql += ` ORDER BY ${opts.orderBy}`;
    const offset = Number(opts.offset ?? 0);
    const limit = Math.min(Number(opts.limit ?? DEFAULT_PAGE_SIZE), DEFAULT_PAGE_SIZE);
    sql += ` OFFSET ${offset} LIMIT ${limit}`;
    const res = await this.pg.query<{ doc: T }>(sql, params);
    return res.rows.map((r) => r.doc);
  }

  /**
   * `SELECT COUNT(*)` over the live view. `whereSql` follows the same rules as
   * {@link queryDocs}, including the appended org param and the parentheses.
   */
  async count(whereSql: string, params: unknown[]): Promise<number> {
    const p = [...params, this.orgIdForParams(params)];
    const res = await this.pg.query<{ n: number }>(
      `SELECT COUNT(*)::int AS n FROM ${this.pg.liveView()}
       WHERE org_id = $${p.length} AND (${whereSql})`,
      p,
    );
    return res.rows[0]?.n ?? 0;
  }

  /**
   * `SELECT DISTINCT <selectExpr>` over the live view — for projections like
   * "every distinct userId". `selectExpr` is a JSON accessor
   * (e.g. `doc->>'userId'`); `whereSql` binds `type = $1` and is org-scoped the
   * same way as {@link queryDocs}.
   */
  async distinctValues(selectExpr: string, whereSql: string, params: unknown[]): Promise<string[]> {
    const p = [...params, this.orgIdForParams(params)];
    const res = await this.pg.query<{ v: string | null }>(
      `SELECT DISTINCT ${selectExpr} AS v FROM ${this.pg.liveView()}
       WHERE org_id = $${p.length} AND (${whereSql})`,
      p,
    );
    return res.rows.map((r) => r.v).filter((v): v is string => v != null);
  }
}
