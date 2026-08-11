import { Injectable } from '@nestjs/common';
import { DOC_TYPE } from '../storage/doc-types.js';
import { PostgresBaseRepository } from '../postgres/postgres-base.repository.js';
import { JiraAccountsStore } from './jira-accounts.store.js';
import type { JiraAccount } from './jira.types.js';

/**
 * Postgres-backed Jira accounts store.
 *
 *   id   = Atlassian accountId
 *   pk   = userId
 *   type = 'jira_account'
 */
@Injectable()
export class PostgresJiraAccountsStore extends JiraAccountsStore {
  constructor(private readonly base: PostgresBaseRepository) {
    super();
  }

  private withId(account: JiraAccount): JiraAccount & { id: string } {
    return { ...account, id: account.accountId };
  }

  override async findByAccountId(accountId: string): Promise<JiraAccount | null> {
    const rows = await this.base.queryDocs<JiraAccount>(
      `type = $1 AND id = $2`,
      [DOC_TYPE.JIRA_ACCOUNT, accountId],
      { limit: 1 },
    );
    return rows[0] ?? null;
  }

  override async findByUser(userId: string): Promise<JiraAccount[]> {
    return this.base.queryDocs<JiraAccount>(`type = $1 AND doc->>'userId' = $2`, [
      DOC_TYPE.JIRA_ACCOUNT,
      userId,
    ]);
  }

  override async upsert(account: JiraAccount): Promise<JiraAccount> {
    const stored = this.withId(account);
    return this.base.upsert(DOC_TYPE.JIRA_ACCOUNT, stored.userId, stored);
  }

  override async delete(accountId: string): Promise<void> {
    const existing = await this.findByAccountId(accountId);
    if (!existing) return;
    await this.base.pointDelete(DOC_TYPE.JIRA_ACCOUNT, accountId, existing.userId);
  }

  override async countByUser(userId: string): Promise<number> {
    return (await this.findByUser(userId)).length;
  }

  override async listAllUserIds(): Promise<string[]> {
    return this.base.distinctValues(`doc->>'userId'`, `type = $1`, [DOC_TYPE.JIRA_ACCOUNT]);
  }
}
