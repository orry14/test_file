import { Injectable } from '@nestjs/common';
import { CosmosBaseRepository } from '../cosmos/cosmos-base.repository.js';
import { DOC_TYPE } from '../cosmos/cosmos.types.js';
import { UsersRepository } from './users.repository.js';
import type { User } from './users.types.js';

/**
 * Cosmos-backed users repository.
 *
 *   id   = userId (uuid minted by UsersService.ensureUser)
 *   pk   = userId (self-partition — `findById` is a cheap point read)
 *   type = 'user'
 *
 * `findByEmail` and `listActive` are cross-partition queries scoped by `type`.
 * Emails are stored lowercased so Cosmos's case-sensitive `=` matches.
 */
@Injectable()
export class CosmosUsersRepository extends UsersRepository {
  constructor(private readonly base: CosmosBaseRepository) {
    super();
  }

  override async findById(id: string): Promise<User | null> {
    // Fast path: every current write keys user docs `pk = id`, so a point-read
    // resolves them in one cheap call.
    const direct = await this.base.pointRead<User>(DOC_TYPE.USER, id, id);
    if (direct) return direct;
    // Fallback for legacy / externally-written rows whose partition key is NOT
    // the id (older key schemes + this env's record-rewriting process left some
    // behind). Those are invisible to a point-read but still surface in the
    // cross-partition `listAssignable` / `findByEmail` queries — so without this
    // fallback a roster member can be *suggested* as a task owner yet *rejected*
    // by the point-read validation on approve ("user <id> not found"). Mirror
    // the cross-partition lookup those queries already use.
    const rows = await this.base.query<User>(
      DOC_TYPE.USER,
      'SELECT * FROM c WHERE c.type = @docType AND c.id = @id',
      [{ name: '@id', value: id }],
      { limit: 1 },
    );
    return rows[0] ?? null;
  }

  override async findByEmail(email: string): Promise<User | null> {
    const rows = await this.base.query<User>(
      DOC_TYPE.USER,
      'SELECT * FROM c WHERE c.type = @docType AND c.email = @email',
      [{ name: '@email', value: email.toLowerCase() }],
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
    // Users are stored with pk = id (see create()), so a point delete suffices.
    return this.base.pointDelete(id, id);
  }

  override async listActive(): Promise<User[]> {
    return this.base.query<User>(
      DOC_TYPE.USER,
      'SELECT * FROM c WHERE c.type = @docType AND c.status = @status ORDER BY c.email',
      [{ name: '@status', value: 'active' }],
    );
  }

  override async listAssignable(): Promise<User[]> {
    return this.base.query<User>(
      DOC_TYPE.USER,
      "SELECT * FROM c WHERE c.type = @docType AND (c.status = 'active' OR c.status = 'invited') ORDER BY c.email",
    );
  }

  override async listForAdmin(): Promise<User[]> {
    // active + invited + deactivated (everything except the transient `pending`
    // auth state), so the admin page can show and reactivate deactivated members.
    return this.base.query<User>(
      DOC_TYPE.USER,
      "SELECT * FROM c WHERE c.type = @docType AND c.status != 'pending' ORDER BY c.email",
    );
  }

  /** Cross-partition — managerId isn't the partition key (id is), same tradeoff as findByEmail. */
  override async listDirectReports(managerId: string): Promise<User[]> {
    return this.base.query<User>(
      DOC_TYPE.USER,
      'SELECT * FROM c WHERE c.type = @docType AND c.managerId = @managerId ORDER BY c.email',
      [{ name: '@managerId', value: managerId }],
    );
  }
}
