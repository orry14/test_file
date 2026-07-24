import { Injectable } from '@nestjs/common';
import { DOC_TYPE } from '../cosmos/cosmos.types.js';
import { PostgresBaseRepository } from '../postgres/postgres-base.repository.js';
import { TwinRepository } from './twin.repository.js';
import type { Checkin, TaskSuggestion, Twin, TwinMessage } from './twin.types.js';

/**
 * Postgres-backed twin-domain repository.
 *
 *   twin            id/pk = twinId ('leader')
 *   twin_message    id = uuid                   pk = pkKey (`twinId:memberId`)
 *   checkin         id = `${memberId}:${date}`  pk = memberId
 *   task_suggestion id = uuid                   pk = memberId
 */
@Injectable()
export class PostgresTwinRepository extends TwinRepository {
  constructor(private readonly base: PostgresBaseRepository) {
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
    const params: unknown[] = [DOC_TYPE.TWIN_MESSAGE, pkKey];
    let where = `type = $1 AND doc->>'pkKey' = $2`;
    if (after) {
      params.push(after);
      where += ` AND doc->>'createdAt' > $${params.length}`;
    }
    const rows = await this.base.queryDocs<TwinMessage>(where, params, {
      orderBy: `doc->>'createdAt' DESC`,
      limit,
    });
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
    const clauses = ['type = $1'];
    const params: unknown[] = [DOC_TYPE.CHECKIN];
    if (q.memberId) {
      params.push(q.memberId);
      clauses.push(`doc->>'memberId' = $${params.length}`);
    }
    if (q.date) {
      params.push(q.date);
      clauses.push(`doc->>'date' = $${params.length}`);
    }
    return this.base.queryDocs<Checkin>(clauses.join(' AND '), params, {
      orderBy: `doc->>'date' DESC`,
    });
  }

  // ── suggestions ─────────────────────────────────────────────────────────
  override async getSuggestion(id: string): Promise<TaskSuggestion | null> {
    const rows = await this.base.queryDocs<TaskSuggestion>(
      `type = $1 AND id = $2`,
      [DOC_TYPE.TASK_SUGGESTION, id],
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
    const params: unknown[] = [DOC_TYPE.TASK_SUGGESTION, memberId];
    let where = `type = $1 AND doc->>'memberId' = $2`;
    if (state) {
      params.push(state);
      where += ` AND doc->>'state' = $${params.length}`;
    }
    return this.base.queryDocs<TaskSuggestion>(where, params, {
      orderBy: `doc->>'createdAt' DESC`,
    });
  }

  override async findResolvedByHash(
    memberId: string,
    contentHash: string,
  ): Promise<TaskSuggestion | null> {
    const rows = await this.base.queryDocs<TaskSuggestion>(
      `type = $1 AND doc->>'memberId' = $2 AND doc->>'contentHash' = $3 AND doc->>'state' <> 'pending'`,
      [DOC_TYPE.TASK_SUGGESTION, memberId, contentHash],
      { limit: 1 },
    );
    return rows[0] ?? null;
  }
}
