import { Injectable } from '@nestjs/common';
import { DOC_TYPE } from '../storage/doc-types.js';
import { DEFAULT_PAGE_SIZE, PostgresBaseRepository } from '../postgres/postgres-base.repository.js';
import { UsersRepository } from './users.repository.js';
import type { User } from './users.types.js';

/**
 * Postgres-backed users repository. Postgres twin of PostgresUsersRepository —
 * same key scheme (id = pk = userId), same query semantics, translated to the
 * single `documents` table (JSONB `doc`, scoped by `type = 'user'`).
 *
 * Emails are stored lowercased so a case-sensitive `=` on `doc->>'email'` matches.
 */
@Injectable()
export class PostgresUsersRepository extends UsersRepository {
  constructor(private readonly base: PostgresBaseRepository) {
    super();
  }

  override async findById(id: string): Promise<User | null> {
    // Fast path: user rows key pk = id, so a point read resolves them directly.
    const direct = await this.base.pointRead<User>(DOC_TYPE.USER, id, id);
    if (direct) return direct;
    // Fallback for legacy / externally-written rows whose pk is NOT the id —
    // rows a seed script or an earlier partition scheme wrote under a different
    // pk. They miss the point read above but are still reachable by id alone,
    // so match on the id column and ignore the partition.
    const rows = await this.base.queryDocs<User>(`type = $1 AND id = $2`, [DOC_TYPE.USER, id], {
      limit: 1,
    });
    return rows[0] ?? null;
  }

  override async findByEmail(email: string): Promise<User | null> {
    const rows = await this.base.queryDocs<User>(
      `type = $1 AND doc->>'email' = $2`,
      [DOC_TYPE.USER, email.toLowerCase()],
      { limit: 1 },
    );
    return rows[0] ?? null;
  }

  override async create(user: User): Promise<User> {
    const stored: User = { ...user, email: user.email.toLowerCase() };
    return this.base.upsert(DOC_TYPE.USER, stored.id, stored);
  }

  override async update(id: string, patch: Partial<User>): Promise<User | null> {
    const existing = await this.findById(id);
    if (!existing) return null;
    const merged: User = { ...existing, ...patch, id: existing.id };
    return this.base.upsert(DOC_TYPE.USER, id, merged);
  }

  override async delete(id: string): Promise<boolean> {
    return this.base.pointDelete(DOC_TYPE.USER, id, id);
  }

  override async listActive(): Promise<User[]> {
    return this.base.queryDocs<User>(
      `type = $1 AND doc->>'status' = $2`,
      [DOC_TYPE.USER, 'active'],
      { orderBy: `doc->>'email'` },
    );
  }

  override async listAssignable(): Promise<User[]> {
    return this.base.queryDocs<User>(
      `type = $1 AND (doc->>'status' = 'active' OR doc->>'status' = 'invited')`,
      [DOC_TYPE.USER],
      { orderBy: `doc->>'email'` },
    );
  }

  override async listHiddenFromPeerIds(): Promise<Set<string>> {
    // Filtered in SQL so the page cap can never truncate the answer.
    const rows = await this.base.queryDocs<User>(
      `type = $1 AND doc->>'status' <> 'pending' AND doc->>'hideFromPeers' = 'true'`,
      [DOC_TYPE.USER],
    );
    return new Set(rows.map((u) => u.id));
  }

  override async findByIds(ids: string[]): Promise<User[]> {
    if (!ids.length) return [];
    // One ANY() read replaces N point reads. It matches on id as well as pk for
    // the same reason findById keeps a fallback: a row written by a seed script
    // or an earlier partition scheme can carry pk <> id, and matching pk alone
    // would drop those people from the directory without a trace. (Measured 0
    // such rows in production today — this is insurance, not a live fix.)
    // The OR is safe here because queryDocs wraps whereSql in its own parens,
    // so the org filter cannot be escaped.
    //
    // Chunked, because queryDocs is hard-capped at DEFAULT_PAGE_SIZE: asking
    // for a 5,000-person org in one call would silently return the first 1,000
    // and drop the rest — the same truncation-that-looks-like-an-answer bug
    // this change exists to remove.
    const out: User[] = [];
    for (let i = 0; i < ids.length; i += DEFAULT_PAGE_SIZE) {
      const chunk = ids.slice(i, i + DEFAULT_PAGE_SIZE);
      const rows = await this.base.queryDocs<User>(
        `type = $1 AND (pk = ANY($2::text[]) OR id = ANY($2::text[]))`,
        [DOC_TYPE.USER, chunk],
        { limit: chunk.length },
      );
      out.push(...rows);
    }
    return out;
  }

  override async listForAdmin(): Promise<User[]> {
    // Everything except the transient `pending` auth state.
    return this.base.queryDocs<User>(`type = $1 AND doc->>'status' <> 'pending'`, [DOC_TYPE.USER], {
      orderBy: `doc->>'email'`,
    });
  }

  override async listDirectReports(managerId: string): Promise<User[]> {
    // Reads the REAL manager_id column, which is indexed. The equivalent
    // doc->>'managerId' predicate could never be indexed without disabling HOT
    // updates for the whole table — see postgres.service.ts.
    return this.base.queryDocs<User>(`type = $1 AND manager_id = $2`, [DOC_TYPE.USER, managerId], {
      orderBy: `doc->>'email'`,
    });
  }
}
