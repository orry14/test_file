import { Injectable } from '@nestjs/common';
import { DOC_TYPE } from '../storage/doc-types.js';
import { PostgresBaseRepository } from '../postgres/postgres-base.repository.js';
import { AccountsStore } from './accounts.store.js';
import type { ConnectedAccount } from './gmail.types.js';

/**
 * Postgres-backed Gmail accounts store.
 *
 *   id   = email (lowercased) — natural key, globally unique
 *   pk   = userId             — "all accounts for this user" is one query
 *   type = 'gmail_account'
 */
@Injectable()
export class PostgresAccountsStore extends AccountsStore {
  constructor(private readonly base: PostgresBaseRepository) {
    super();
  }

  private withId(account: ConnectedAccount): ConnectedAccount & { id: string } {
    return { ...account, id: account.email.toLowerCase() };
  }

  override async findByEmail(email: string): Promise<ConnectedAccount | null> {
    const rows = await this.base.queryDocs<ConnectedAccount>(
      `type = $1 AND id = $2`,
      [DOC_TYPE.GMAIL_ACCOUNT, email.toLowerCase()],
      { limit: 1 },
    );
    return rows[0] ?? null;
  }

  override async findByUserAndEmail(
    userId: string,
    email: string,
  ): Promise<ConnectedAccount | null> {
    return this.base.pointRead<ConnectedAccount>(
      DOC_TYPE.GMAIL_ACCOUNT,
      email.toLowerCase(),
      userId,
    );
  }

  override async findByUser(userId: string): Promise<ConnectedAccount[]> {
    return this.base.queryDocs<ConnectedAccount>(`type = $1 AND doc->>'userId' = $2`, [
      DOC_TYPE.GMAIL_ACCOUNT,
      userId,
    ]);
  }

  override async upsert(account: ConnectedAccount): Promise<ConnectedAccount> {
    const stored = this.withId({ ...account, email: account.email.toLowerCase() });
    return this.base.upsert(DOC_TYPE.GMAIL_ACCOUNT, stored.userId, stored);
  }

  override async delete(email: string, userId: string): Promise<void> {
    await this.base.pointDelete(DOC_TYPE.GMAIL_ACCOUNT, email.toLowerCase(), userId);
  }

  override async countByUser(userId: string): Promise<number> {
    return (await this.findByUser(userId)).length;
  }

  override async listAllUserIds(): Promise<string[]> {
    return this.base.distinctValues(`doc->>'userId'`, `type = $1`, [DOC_TYPE.GMAIL_ACCOUNT]);
  }
}
