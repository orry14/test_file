import { Injectable } from '@nestjs/common';
import { DOC_TYPE } from '../storage/doc-types.js';
import { PostgresBaseRepository } from '../postgres/postgres-base.repository.js';
import { BitbucketAccountsStore } from './bitbucket-accounts.store.js';
import type { BitbucketAccount } from './bitbucket.types.js';

/**
 * Postgres-backed Bitbucket accounts store.
 *
 *   id   = Atlassian accountId
 *   pk   = userId
 *   type = 'bitbucket_account'
 */
@Injectable()
export class PostgresBitbucketAccountsStore extends BitbucketAccountsStore {
  constructor(private readonly base: PostgresBaseRepository) {
    super();
  }

  private withId(account: BitbucketAccount): BitbucketAccount & { id: string } {
    return { ...account, id: account.accountId };
  }

  override async findByAccountId(accountId: string): Promise<BitbucketAccount | null> {
    const rows = await this.base.queryDocs<BitbucketAccount>(
      `type = $1 AND id = $2`,
      [DOC_TYPE.BITBUCKET_ACCOUNT, accountId],
      { limit: 1 },
    );
    return rows[0] ?? null;
  }

  override async findByUser(userId: string): Promise<BitbucketAccount[]> {
    return this.base.queryDocs<BitbucketAccount>(`type = $1 AND doc->>'userId' = $2`, [
      DOC_TYPE.BITBUCKET_ACCOUNT,
      userId,
    ]);
  }

  override async upsert(account: BitbucketAccount): Promise<BitbucketAccount> {
    const stored = this.withId(account);
    return this.base.upsert(DOC_TYPE.BITBUCKET_ACCOUNT, stored.userId, stored);
  }

  override async delete(accountId: string): Promise<void> {
    const existing = await this.findByAccountId(accountId);
    if (!existing) return;
    await this.base.pointDelete(DOC_TYPE.BITBUCKET_ACCOUNT, accountId, existing.userId);
  }

  override async countByUser(userId: string): Promise<number> {
    return (await this.findByUser(userId)).length;
  }

  override async listAllUserIds(): Promise<string[]> {
    return this.base.distinctValues(`doc->>'userId'`, `type = $1`, [DOC_TYPE.BITBUCKET_ACCOUNT]);
  }
}
