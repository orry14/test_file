import { Injectable } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { CosmosBaseRepository } from '../cosmos/cosmos-base.repository.js';
import { DOC_TYPE } from '../cosmos/cosmos.types.js';
import { OAuthStateStore } from './oauth-state.store.js';

interface OAuthStateDoc {
  id: string;
  userId: string;
}

/**
 * Cosmos-backed OAuth state store. Required for horizontal scale — the
 * in-memory base would lose state between /connect (issued on pod A) and
 * /callback (browser redirect lands on pod B).
 *
 *   id   = the random state token itself
 *   pk   = id        — self-partition; both issue and consume are point ops
 *   type = 'gmail_oauth_state'
 *   ttl  = 600s      — relies on the container's defaultTtl = -1 setting so
 *                      per-doc ttl is honoured; entries auto-expire even if
 *                      consume() is never called
 */
@Injectable()
export class CosmosOAuthStateStore extends OAuthStateStore {
  constructor(private readonly base: CosmosBaseRepository) {
    super();
  }

  override async issue(userId: string): Promise<string> {
    const state = randomBytes(16).toString('hex');
    const doc: OAuthStateDoc = { id: state, userId };
    await this.base.upsert(DOC_TYPE.GMAIL_OAUTH_STATE, state, doc, {
      ttl: OAuthStateStore['TTL_SECONDS'],
    });
    return state;
  }

  override async consume(state: string | undefined): Promise<string | null> {
    if (!state) return null;
    const rec = await this.base.pointRead<OAuthStateDoc>(DOC_TYPE.GMAIL_OAUTH_STATE, state, state);
    if (!rec) return null;
    // Single-use — delete immediately, ignoring failures (TTL will clean up).
    await this.base.pointDelete(state, state);
    return rec.userId;
  }
}
