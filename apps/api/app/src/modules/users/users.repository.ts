import { Injectable } from '@nestjs/common';
import type { User } from './users.types.js';

/**
 * Default in-memory implementation of the users repository contract.
 * Production modules override this provider with the Postgres-backed
 * `PostgresUsersRepository` (see users.module.ts).
 *
 * The contract is async even for in-memory so DB-backed implementations
 * can drop in without callers branching on the storage type.
 */
@Injectable()
export class UsersRepository {
  private readonly byEmail = new Map<string, User>();
  private readonly byId = new Map<string, User>();

  async findByEmail(email: string): Promise<User | null> {
    return this.byEmail.get(email.toLowerCase()) ?? null;
  }

  async findById(id: string): Promise<User | null> {
    return this.byId.get(id) ?? null;
  }

  async create(user: User): Promise<User> {
    const stored: User = { ...user, email: user.email.toLowerCase() };
    this.byEmail.set(stored.email, stored);
    this.byId.set(stored.id, stored);
    return stored;
  }

  async update(id: string, patch: Partial<User>): Promise<User | null> {
    const existing = this.byId.get(id);
    if (!existing) return null;
    const updated: User = { ...existing, ...patch, id: existing.id };
    this.byId.set(id, updated);
    this.byEmail.set(updated.email, updated);
    return updated;
  }

  /** Hard-delete a user row. Returns true if a row was removed. */
  async delete(id: string): Promise<boolean> {
    const existing = this.byId.get(id);
    if (!existing) return false;
    this.byId.delete(id);
    this.byEmail.delete(existing.email);
    return true;
  }

  async listActive(): Promise<User[]> {
    return Array.from(this.byId.values())
      .filter((u) => u.status === 'active')
      .sort((a, b) => a.email.localeCompare(b.email));
  }

  /**
   * Everyone who can be assigned work: active teammates plus invited ones who
   * haven't signed in yet. (Excludes the transient `pending` auth state.) This
   * backs the owner / watcher pickers so a manager can route work to a teammate
   * before they've onboarded.
   */
  async listAssignable(): Promise<User[]> {
    return Array.from(this.byId.values())
      .filter((u) => u.status === 'active' || u.status === 'invited')
      .sort((a, b) => a.email.localeCompare(b.email));
  }

  /**
   * The full roster for the admin Team & Roles page: active + invited +
   * deactivated. Unlike {@link listAssignable} this keeps `deactivated` members
   * so an admin can see and reactivate them. Still excludes the transient
   * `pending` auth state (signed-up-but-never-verified), matching what the page
   * has always shown.
   */
  async listForAdmin(): Promise<User[]> {
    return Array.from(this.byId.values())
      .filter((u) => u.status !== 'pending')
      .sort((a, b) => a.email.localeCompare(b.email));
  }

  /** Everyone whose `managerId` is this user — the reporting-hierarchy equivalent of listing children. */
  async listDirectReports(managerId: string): Promise<User[]> {
    return Array.from(this.byId.values())
      .filter((u) => u.managerId === managerId)
      .sort((a, b) => a.email.localeCompare(b.email));
  }
}
