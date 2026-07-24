import { Injectable } from '@nestjs/common';
import { DOC_TYPE } from '../storage/doc-types.js';
import { PostgresBaseRepository } from '../postgres/postgres-base.repository.js';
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

  override async listForAdmin(): Promise<User[]> {
    // Everything except the transient `pending` auth state.
    return this.base.queryDocs<User>(`type = $1 AND doc->>'status' <> 'pending'`, [DOC_TYPE.USER], {
      orderBy: `doc->>'email'`,
    });
  }

  override async listDirectReports(managerId: string): Promise<User[]> {
    return this.base.queryDocs<User>(
      `type = $1 AND doc->>'managerId' = $2`,
      [DOC_TYPE.USER, managerId],
      { orderBy: `doc->>'email'` },
    );
  }
}
