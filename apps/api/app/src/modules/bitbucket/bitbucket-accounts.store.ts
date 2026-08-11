import { Injectable } from '@nestjs/common';
import type { BitbucketAccount } from './bitbucket.types.js';

/**
 * Default in-memory implementation of the Bitbucket accounts store contract.
 * Production modules override this with `PostgresBitbucketAccountsStore`.
 *
 * Keyed by **Atlassian accountId** — stable across the user's Bitbucket
 * identity, so one row covers every workspace that account can reach. The
 * accessible workspaces are stored on the row itself (`workspaces`).
 * Re-connecting the same accountId overwrites tokens and refreshes the list.
 *
 * The contract is async even for in-memory so the Postgres-backed implementation
 * can drop in without callers branching on the storage type.
 */
@Injectable()
export class BitbucketAccountsStore {
  private readonly byAccountId = new Map<string, BitbucketAccount>();

  async findByAccountId(accountId: string): Promise<BitbucketAccount | null> {
    return this.byAccountId.get(accountId) ?? null;
  }

  async findByUser(userId: string): Promise<BitbucketAccount[]> {
    return [...this.byAccountId.values()].filter((a) => a.userId === userId);
  }

  async upsert(account: BitbucketAccount): Promise<BitbucketAccount> {
    this.byAccountId.set(account.accountId, account);
    return account;
  }

  async delete(accountId: string): Promise<void> {
    this.byAccountId.delete(accountId);
  }

  async countByUser(userId: string): Promise<number> {
    return (await this.findByUser(userId)).length;
  }

  /** Distinct userIds across every connected Bitbucket account. */
  async listAllUserIds(): Promise<string[]> {
    return [...new Set([...this.byAccountId.values()].map((a) => a.userId))];
  }
}
