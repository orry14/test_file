import { Injectable } from '@nestjs/common';
import { CosmosBaseRepository } from '../cosmos/cosmos-base.repository.js';
import { DOC_TYPE } from '../cosmos/cosmos.types.js';
import { AccountsStore } from './accounts.store.js';
import type { ConnectedAccount } from './gmail.types.js';

/**
 * Cosmos-backed Gmail accounts store.
 *
 *   id   = email (lowercased) — natural key, globally unique
 *   pk   = userId             — "all accounts for this user" is a single-partition query
 *   type = 'gmail_account'
 *
 * findByEmail is a cross-partition query (we don't know the owner from email
 * alone). delete is a point delete keyed by (email, userId).
 */
@Injectable()
export class CosmosAccountsStore extends AccountsStore {
  constructor(private readonly base: CosmosBaseRepository) {
    super();
  }

  /** Domain shape stored in Cosmos — adds id to ConnectedAccount. */
  private withId(account: ConnectedAccount): ConnectedAccount & { id: string } {
    return { ...account, id: account.email.toLowerCase() };
  }

  override async findByEmail(email: string): Promise<ConnectedAccount | null> {
    const rows = await this.base.query<ConnectedAccount & { id: string }>(
      DOC_TYPE.GMAIL_ACCOUNT,
      'SELECT * FROM c WHERE c.type = @docType AND c.id = @id',
      [{ name: '@id', value: email.toLowerCase() }],
      { limit: 1 },
    );
    return rows[0] ?? null;
  }

  override async findByUserAndEmail(
    userId: string,
    email: string,
  ): Promise<ConnectedAccount | null> {
    // Point read — (id, pk) = (email-lower, userId). Single-partition, fast,
    // and guaranteed to scope to this user's row.
    return this.base.pointRead<ConnectedAccount>(
      DOC_TYPE.GMAIL_ACCOUNT,
      email.toLowerCase(),
      userId,
    );
  }

  override async findByUser(userId: string): Promise<ConnectedAccount[]> {
    return this.base.query<ConnectedAccount>(
      DOC_TYPE.GMAIL_ACCOUNT,
      'SELECT * FROM c WHERE c.type = @docType AND c.userId = @userId',
      [{ name: '@userId', value: userId }],
    );
  }

  override async upsert(account: ConnectedAccount): Promise<ConnectedAccount> {
    const stored = this.withId({ ...account, email: account.email.toLowerCase() });
    return this.base.upsert(DOC_TYPE.GMAIL_ACCOUNT, stored.userId, stored);
  }

  override async delete(email: string, userId: string): Promise<void> {
    // Point delete — keyed by (id, pk) = (email-lower, userId). Cannot
    // accidentally remove a different user's row.
    await this.base.pointDelete(email.toLowerCase(), userId);
  }

  override async countByUser(userId: string): Promise<number> {
    return (await this.findByUser(userId)).length;
  }

  override async listAllUserIds(): Promise<string[]> {
    const rows = await this.base.query<{ userId: string }>(
      DOC_TYPE.GMAIL_ACCOUNT,
      'SELECT c.userId FROM c WHERE c.type = @docType',
    );
    return [...new Set(rows.map((r) => r.userId).filter(Boolean))];
  }
}
