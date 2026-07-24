import { Injectable } from '@nestjs/common';
import { CosmosBaseRepository } from '../cosmos/cosmos-base.repository.js';
import { DOC_TYPE } from '../cosmos/cosmos.types.js';
import { BitbucketAccountsStore } from './bitbucket-accounts.store.js';
import type { BitbucketAccount } from './bitbucket.types.js';

/**
 * Cosmos-backed Bitbucket accounts store.
 *
 *   id   = Atlassian accountId
 *   pk   = userId
 *   type = 'bitbucket_account'
 */
@Injectable()
export class CosmosBitbucketAccountsStore extends BitbucketAccountsStore {
  constructor(private readonly base: CosmosBaseRepository) {
    super();
  }

  private withId(account: BitbucketAccount): BitbucketAccount & { id: string } {
    return { ...account, id: account.accountId };
  }

  override async findByAccountId(accountId: string): Promise<BitbucketAccount | null> {
    const rows = await this.base.query<BitbucketAccount & { id: string }>(
      DOC_TYPE.BITBUCKET_ACCOUNT,
      'SELECT * FROM c WHERE c.type = @docType AND c.id = @id',
      [{ name: '@id', value: accountId }],
      { limit: 1 },
    );
    return rows[0] ?? null;
  }

  override async findByUser(userId: string): Promise<BitbucketAccount[]> {
    return this.base.query<BitbucketAccount>(
      DOC_TYPE.BITBUCKET_ACCOUNT,
      'SELECT * FROM c WHERE c.type = @docType AND c.userId = @userId',
      [{ name: '@userId', value: userId }],
    );
  }

  override async upsert(account: BitbucketAccount): Promise<BitbucketAccount> {
    const stored = this.withId(account);
    return this.base.upsert(DOC_TYPE.BITBUCKET_ACCOUNT, stored.userId, stored);
  }

  override async delete(accountId: string): Promise<void> {
    const existing = await this.findByAccountId(accountId);
    if (!existing) return;
    await this.base.pointDelete(accountId, existing.userId);
  }

  override async countByUser(userId: string): Promise<number> {
    return (await this.findByUser(userId)).length;
  }

  override async listAllUserIds(): Promise<string[]> {
    const rows = await this.base.query<{ userId: string }>(
      DOC_TYPE.BITBUCKET_ACCOUNT,
      'SELECT DISTINCT c.userId FROM c WHERE c.type = @docType',
    );
    return rows.map((r) => r.userId);
  }
}
