import { Injectable } from '@nestjs/common';
import { randomBytes } from 'node:crypto';

const STATE_TTL_MS = 10 * 60 * 1000; // 10 minutes — long enough to complete consent
const STATE_TTL_SECONDS = 10 * 60;

interface StateRecord {
  userId: string;
  expiresAt: number;
}

/**
 * Default in-memory implementation of the Jira OAuth state store contract.
 * Production modules override this with `PostgresJiraOAuthStateStore`.
 *
 * Atlassian Cloud OAuth uses a confidential-client flow (client_secret), so
 * there is no PKCE verifier to persist — the state just binds the authenticated
 * user to the redirect that follows. Single-use, fast expiry, and doubles as
 * CSRF protection.
 *
 * The contract is async even for in-memory so the Postgres-backed implementation
 * can drop in without callers branching on the storage type.
 */
@Injectable()
export class JiraOAuthStateStore {
  /** Shared with subclasses — used as the per-doc TTL in the Postgres implementation. */
  protected static readonly TTL_SECONDS = STATE_TTL_SECONDS;

  private readonly store = new Map<string, StateRecord>();

  /** Create a new opaque state token bound to a user. */
  async issue(userId: string): Promise<string> {
    const state = randomBytes(16).toString('hex');
    this.store.set(state, { userId, expiresAt: Date.now() + STATE_TTL_MS });
    return state;
  }

  /** Validate + consume a state token, returning the userId (or null). Single-use. */
  async consume(state: string | undefined): Promise<string | null> {
    if (!state) return null;
    const rec = this.store.get(state);
    if (!rec) return null;
    this.store.delete(state);
    if (rec.expiresAt < Date.now()) return null;
    return rec.userId;
  }
}
