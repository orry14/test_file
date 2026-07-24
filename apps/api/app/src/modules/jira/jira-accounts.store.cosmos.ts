import { Injectable } from '@nestjs/common';
import { CosmosBaseRepository } from '../cosmos/cosmos-base.repository.js';
import { DOC_TYPE } from '../cosmos/cosmos.types.js';
import { JiraAccountsStore } from './jira-accounts.store.js';
import type { JiraAccount } from './jira.types.js';

/**
 * Cosmos-backed Jira accounts store.
 *
 *   id   = Atlassian accountId
 *   pk   = userId
 *   type = 'jira_account'
 */
@Injectable()
export class CosmosJiraAccountsStore extends JiraAccountsStore {
  constructor(private readonly base: CosmosBaseRepository) {
    super();
  }

  private withId(account: JiraAccount): JiraAccount & { id: string } {
    return { ...account, id: account.accountId };
  }

  override async findByAccountId(accountId: string): Promise<JiraAccount | null> {
    const rows = await this.base.query<JiraAccount & { id: string }>(
      DOC_TYPE.JIRA_ACCOUNT,
      'SELECT * FROM c WHERE c.type = @docType AND c.id = @id',
      [{ name: '@id', value: accountId }],
      { limit: 1 },
    );
    return rows[0] ?? null;
  }

  override async findByUser(userId: string): Promise<JiraAccount[]> {
    return this.base.query<JiraAccount>(
      DOC_TYPE.JIRA_ACCOUNT,
      'SELECT * FROM c WHERE c.type = @docType AND c.userId = @userId',
      [{ name: '@userId', value: userId }],
    );
  }

  override async upsert(account: JiraAccount): Promise<JiraAccount> {
    const stored = this.withId(account);
    return this.base.upsert(DOC_TYPE.JIRA_ACCOUNT, stored.userId, stored);
  }

  override async delete(accountId: string): Promise<void> {
    const existing = await this.findByAccountId(accountId);
    if (!existing) return;
    await this.base.pointDelete(accountId, existing.userId);
  }

  override async countByUser(userId: string): Promise<number> {
    return (await this.findByUser(userId)).length;
  }

  /**
   * Distinct userIds across every jira_account doc. Uses `SELECT DISTINCT` so
   * the query is O(distinct-users), not O(all-connections).
   *
   * Projected as `{ userId }` rather than `SELECT VALUE c.userId` because the
   * base query helper strips Cosmos meta off each row assuming it's an object.
   */
  override async listAllUserIds(): Promise<string[]> {
    const rows = await this.base.query<{ userId: string }>(
      DOC_TYPE.JIRA_ACCOUNT,
      'SELECT DISTINCT c.userId FROM c WHERE c.type = @docType',
    );
    return rows.map((r) => r.userId);
  }
}
