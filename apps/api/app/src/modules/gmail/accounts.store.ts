import { Injectable } from '@nestjs/common';
import type { ConnectedAccount } from './gmail.types.js';

/**
 * Default in-memory implementation of the Gmail accounts store contract.
 * Production modules override this with `CosmosAccountsStore`
 * (see gmail.module.ts).
 *
 * The contract is async even for in-memory so the Cosmos-backed implementation
 * can drop in without callers branching on the storage type.
 *
 * One row per (Gmail address × owning user). The same Gmail address can be
 * connected by two different users — each gets their own row, partitioned by
 * userId in Cosmos. `findByEmail` does NOT scope to a user, so callers that
 * already know the user MUST use `findByUserAndEmail` to avoid returning the
 * wrong user's row.
 */
@Injectable()
export class AccountsStore {
  private readonly byKey = new Map<string, ConnectedAccount>();

  private static key(email: string, userId: string): string {
    return `${userId}::${email.toLowerCase()}`;
  }

  /**
   * Cross-user lookup by email. Returns the first matching row when multiple
   * users have connected the same address. Use for OAuth token-refresh paths
   * where the user identity isn't known at call time; for user-scoped flows
   * (disconnect, account display), prefer `findByUserAndEmail`.
   */
  async findByEmail(email: string): Promise<ConnectedAccount | null> {
    const lower = email.toLowerCase();
    for (const a of this.byKey.values()) {
      if (a.email === lower) return a;
    }
    return null;
  }

  async findByUserAndEmail(userId: string, email: string): Promise<ConnectedAccount | null> {
    return this.byKey.get(AccountsStore.key(email, userId)) ?? null;
  }

  async findByUser(userId: string): Promise<ConnectedAccount[]> {
    return [...this.byKey.values()].filter((a) => a.userId === userId);
  }

  async upsert(account: ConnectedAccount): Promise<ConnectedAccount> {
    const stored: ConnectedAccount = { ...account, email: account.email.toLowerCase() };
    this.byKey.set(AccountsStore.key(stored.email, stored.userId), stored);
    return stored;
  }

  /**
   * Partition-scoped delete. `userId` is required so we never accidentally
   * remove a different user's row when two users have connected the same
   * Gmail address.
   */
  async delete(email: string, userId: string): Promise<void> {
    this.byKey.delete(AccountsStore.key(email, userId));
  }

  async countByUser(userId: string): Promise<number> {
    return (await this.findByUser(userId)).length;
  }

  /** Distinct user ids that have at least one connected Gmail account. */
  async listAllUserIds(): Promise<string[]> {
    const ids = new Set<string>();
    for (const a of this.byKey.values()) ids.add(a.userId);
    return [...ids];
  }
}
