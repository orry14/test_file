import { Injectable } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { DOC_TYPE } from '../storage/doc-types.js';
import { PostgresBaseRepository } from '../postgres/postgres-base.repository.js';
import { OAuthStateStore } from './oauth-state.store.js';

interface OAuthStateDoc {
  id: string;
  userId: string;
}

/**
 * Postgres-backed Gmail OAuth state store — required for horizontal scale, so
 * /connect (pod A) and /callback (pod B) share state.
 *
 *   id/pk = the random state token (self-partition; both ops are point ops)
 *   type  = 'gmail_oauth_state'
 *   ttl   = 600s → expires_at; abandoned states auto-expire even if never consumed.
 */
@Injectable()
export class PostgresOAuthStateStore extends OAuthStateStore {
  constructor(private readonly base: PostgresBaseRepository) {
    super();
  }

  override async issue(userId: string): Promise<string> {
    const state = randomBytes(16).toString('hex');
    const doc: OAuthStateDoc = { id: state, userId };
    await this.base.upsert(DOC_TYPE.GMAIL_OAUTH_STATE, state, doc, {
      ttlSeconds: OAuthStateStore['TTL_SECONDS'],
    });
    return state;
  }

  override async consume(state: string | undefined): Promise<string | null> {
    if (!state) return null;
    const rec = await this.base.pointRead<OAuthStateDoc>(DOC_TYPE.GMAIL_OAUTH_STATE, state, state);
    if (!rec) return null;
    // Single-use — delete immediately (TTL would clean up regardless).
    await this.base.pointDelete(DOC_TYPE.GMAIL_OAUTH_STATE, state, state);
    return rec.userId;
  }
}
