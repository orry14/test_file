import { Injectable } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { DOC_TYPE } from '../storage/doc-types.js';
import { PostgresBaseRepository } from '../postgres/postgres-base.repository.js';
import { BitbucketOAuthStateStore } from './bitbucket-oauth-state.store.js';

interface BitbucketOAuthStateDoc {
  id: string;
  userId: string;
}

/**
 * Postgres-backed Bitbucket OAuth state store.
 *
 *   id/pk = the random state token (self-partition; both ops are point ops)
 *   type  = 'bitbucket_oauth_state'
 *   ttl   = 600s → expires_at; auto-cleans abandoned states.
 */
@Injectable()
export class PostgresBitbucketOAuthStateStore extends BitbucketOAuthStateStore {
  constructor(private readonly base: PostgresBaseRepository) {
    super();
  }

  override async issue(userId: string): Promise<string> {
    const state = randomBytes(16).toString('hex');
    const doc: BitbucketOAuthStateDoc = { id: state, userId };
    await this.base.upsert(DOC_TYPE.BITBUCKET_OAUTH_STATE, state, doc, {
      ttlSeconds: BitbucketOAuthStateStore['TTL_SECONDS'],
    });
    return state;
  }

  override async consume(state: string | undefined): Promise<string | null> {
    if (!state) return null;
    const rec = await this.base.pointRead<BitbucketOAuthStateDoc>(
      DOC_TYPE.BITBUCKET_OAUTH_STATE,
      state,
      state,
    );
    if (!rec) return null;
    await this.base.pointDelete(DOC_TYPE.BITBUCKET_OAUTH_STATE, state, state);
    return rec.userId;
  }
}
