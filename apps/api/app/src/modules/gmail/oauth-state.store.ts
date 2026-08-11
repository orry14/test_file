import { Injectable } from '@nestjs/common';
import { randomBytes } from 'node:crypto';

const STATE_TTL_MS = 10 * 60 * 1000; // 10 minutes — long enough to complete consent
const STATE_TTL_SECONDS = 10 * 60;

interface StateRecord {
  userId: string;
  expiresAt: number;
}

/**
 * Default in-memory implementation of the OAuth state store contract.
 * Production modules override this with `PostgresOAuthStateStore`
 * (see gmail.module.ts) so that multi-instance deployments don't lose state
 * between /connect and /callback.
 *
 * Bearer tokens can't survive Google's browser redirect, so we mint an opaque
 * `state` at /gmail/connect (bound to the authenticated user) and recover the
 * user from it at /gmail/oauth/callback. Doubles as CSRF protection — `state`
 * is single-use and expires fast.
 *
 * The contract is async even for in-memory so the Postgres-backed implementation
 * can drop in without callers branching on the storage type.
 */
@Injectable()
export class OAuthStateStore {
  /** Shared with subclasses — used as the per-doc TTL in the Postgres implementation. */
  protected static readonly TTL_SECONDS = STATE_TTL_SECONDS;

  private readonly store = new Map<string, StateRecord>();

  /** Create a new opaque state token bound to a user. */
  async issue(userId: string): Promise<string> {
    const state = randomBytes(16).toString('hex');
    this.store.set(state, { userId, expiresAt: Date.now() + STATE_TTL_MS });
    return state;
  }

  /** Validate + consume a state token, returning its userId (or null). Single-use. */
  async consume(state: string | undefined): Promise<string | null> {
    if (!state) return null;
    const rec = this.store.get(state);
    if (!rec) return null;
    this.store.delete(state);
    if (rec.expiresAt < Date.now()) return null;
    return rec.userId;
  }
}
