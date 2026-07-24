import { Injectable } from '@nestjs/common';
import type { JiraAccount } from './jira.types.js';

/**
 * Default in-memory implementation of the Jira accounts store contract.
 * Production modules override this with `PostgresJiraAccountsStore`.
 *
 * Keyed by **Atlassian accountId** — globally unique across Jira sites, so one
 * row covers every site that account can reach. The accessible cloudIds are
 * stored on the row itself (`resources`). Re-connecting the same accountId
 * overwrites tokens and refreshes the resource list.
 *
 * The contract is async even for in-memory so the Postgres-backed implementation
 * can drop in without callers branching on the storage type.
 */
@Injectable()
export class JiraAccountsStore {
  private readonly byAccountId = new Map<string, JiraAccount>();

  async findByAccountId(accountId: string): Promise<JiraAccount | null> {
    return this.byAccountId.get(accountId) ?? null;
  }

  async findByUser(userId: string): Promise<JiraAccount[]> {
    return [...this.byAccountId.values()].filter((a) => a.userId === userId);
  }

  async upsert(account: JiraAccount): Promise<JiraAccount> {
    this.byAccountId.set(account.accountId, account);
    return account;
  }

  async delete(accountId: string): Promise<void> {
    this.byAccountId.delete(accountId);
  }

  async countByUser(userId: string): Promise<number> {
    return (await this.findByUser(userId)).length;
  }

  /**
   * Distinct userIds across every connected Jira account. A single user may
   * have multiple connections (personal + work Atlassian accounts) — `Set`
   * de-dups them.
   */
  async listAllUserIds(): Promise<string[]> {
    return [...new Set([...this.byAccountId.values()].map((a) => a.userId))];
  }
}
