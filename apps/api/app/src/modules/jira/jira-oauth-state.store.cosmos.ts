import { Injectable } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { CosmosBaseRepository } from '../cosmos/cosmos-base.repository.js';
import { DOC_TYPE } from '../cosmos/cosmos.types.js';
import { JiraOAuthStateStore } from './jira-oauth-state.store.js';

interface JiraOAuthStateDoc {
  id: string;
  userId: string;
}

/**
 * Cosmos-backed Jira OAuth state store.
 *
 *   id   = the random state token
 *   pk   = id          — self-partition; both ops are point ops
 *   type = 'jira_oauth_state'
 *   ttl  = 600s        — per-doc TTL; auto-cleans abandoned states
 */
@Injectable()
export class CosmosJiraOAuthStateStore extends JiraOAuthStateStore {
  constructor(private readonly base: CosmosBaseRepository) {
    super();
  }

  override async issue(userId: string): Promise<string> {
    const state = randomBytes(16).toString('hex');
    const doc: JiraOAuthStateDoc = { id: state, userId };
    await this.base.upsert(DOC_TYPE.JIRA_OAUTH_STATE, state, doc, {
      ttl: JiraOAuthStateStore['TTL_SECONDS'],
    });
    return state;
  }

  override async consume(state: string | undefined): Promise<string | null> {
    if (!state) return null;
    const rec = await this.base.pointRead<JiraOAuthStateDoc>(
      DOC_TYPE.JIRA_OAUTH_STATE,
      state,
      state,
    );
    if (!rec) return null;
    await this.base.pointDelete(state, state);
    return rec.userId;
  }
}
