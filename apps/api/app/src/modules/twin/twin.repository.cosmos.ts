import { Injectable } from '@nestjs/common';
import { CosmosBaseRepository } from '../cosmos/cosmos-base.repository.js';
import { DOC_TYPE } from '../cosmos/cosmos.types.js';
import { TwinRepository } from './twin.repository.js';
import type { Checkin, TaskSuggestion, Twin, TwinMessage } from './twin.types.js';

/**
 * Cosmos-backed twin-domain repository.
 *
 *   twin            id = twinId ('leader')      pk = twinId
 *   twin_message    id = uuid                   pk = pkKey (`twinId:memberId` — a
 *                                               whole thread in one partition)
 *   checkin         id = `${memberId}:${date}`  pk = memberId
 *   task_suggestion id = uuid                   pk = memberId
 */
@Injectable()
export class CosmosTwinRepository extends TwinRepository {
  constructor(private readonly base: CosmosBaseRepository) {
    super();
  }

  // ── twin ────────────────────────────────────────────────────────────────
  override async getTwin(id: string): Promise<Twin | null> {
    return this.base.pointRead<Twin>(DOC_TYPE.TWIN, id, id);
  }

  override async upsertTwin(twin: Twin): Promise<Twin> {
    return this.base.upsert(DOC_TYPE.TWIN, twin.id, twin);
  }

  // ── messages ────────────────────────────────────────────────────────────
  override async addMessage(message: TwinMessage): Promise<TwinMessage> {
    return this.base.upsert(DOC_TYPE.TWIN_MESSAGE, message.pkKey, message);
  }

  override async listMessages(pkKey: string, after?: string, limit = 100): Promise<TwinMessage[]> {
    const rows = await this.base.query<TwinMessage>(
      DOC_TYPE.TWIN_MESSAGE,
      'SELECT * FROM c WHERE c.type = @docType AND c.pkKey = @pkKey' +
        (after ? ' AND c.createdAt > @after' : '') +
        ' ORDER BY c.createdAt DESC',
      [{ name: '@pkKey', value: pkKey }, ...(after ? [{ name: '@after', value: after }] : [])],
      { limit },
    );
    return rows.reverse();
  }

  // ── check-ins ───────────────────────────────────────────────────────────
  override async getCheckin(id: string): Promise<Checkin | null> {
    const memberId = id.split(':')[0];
    return this.base.pointRead<Checkin>(DOC_TYPE.CHECKIN, id, memberId);
  }

  override async upsertCheckin(checkin: Checkin): Promise<Checkin> {
    return this.base.upsert(DOC_TYPE.CHECKIN, checkin.memberId, checkin);
  }

  override async listCheckins(q: { memberId?: string; date?: string }): Promise<Checkin[]> {
    const clauses = ['c.type = @docType'];
    const params = [];
    if (q.memberId) {
      clauses.push('c.memberId = @memberId');
      params.push({ name: '@memberId', value: q.memberId });
    }
    if (q.date) {
      clauses.push('c.date = @date');
      params.push({ name: '@date', value: q.date });
    }
    return this.base.query<Checkin>(
      DOC_TYPE.CHECKIN,
      `SELECT * FROM c WHERE ${clauses.join(' AND ')} ORDER BY c.date DESC`,
      params,
    );
  }

  // ── suggestions ─────────────────────────────────────────────────────────
  override async getSuggestion(id: string): Promise<TaskSuggestion | null> {
    const rows = await this.base.query<TaskSuggestion>(
      DOC_TYPE.TASK_SUGGESTION,
      'SELECT * FROM c WHERE c.type = @docType AND c.id = @id',
      [{ name: '@id', value: id }],
      { limit: 1 },
    );
    return rows[0] ?? null;
  }

  override async upsertSuggestion(s: TaskSuggestion): Promise<TaskSuggestion> {
    return this.base.upsert(DOC_TYPE.TASK_SUGGESTION, s.memberId, s);
  }

  override async listSuggestions(
    memberId: string,
    state?: TaskSuggestion['state'],
  ): Promise<TaskSuggestion[]> {
    return this.base.query<TaskSuggestion>(
      DOC_TYPE.TASK_SUGGESTION,
      'SELECT * FROM c WHERE c.type = @docType AND c.memberId = @memberId' +
        (state ? ' AND c.state = @state' : '') +
        ' ORDER BY c.createdAt DESC',
      [
        { name: '@memberId', value: memberId },
        ...(state ? [{ name: '@state', value: state }] : []),
      ],
    );
  }

  override async findResolvedByHash(
    memberId: string,
    contentHash: string,
  ): Promise<TaskSuggestion | null> {
    const rows = await this.base.query<TaskSuggestion>(
      DOC_TYPE.TASK_SUGGESTION,
      'SELECT * FROM c WHERE c.type = @docType AND c.memberId = @memberId AND ' +
        "c.contentHash = @hash AND c.state != 'pending'",
      [
        { name: '@memberId', value: memberId },
        { name: '@hash', value: contentHash },
      ],
      { limit: 1 },
    );
    return rows[0] ?? null;
  }
}
