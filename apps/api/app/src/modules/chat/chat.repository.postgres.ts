import { Injectable } from '@nestjs/common';
import { DOC_TYPE } from '../storage/doc-types.js';
import { PostgresBaseRepository } from '../postgres/postgres-base.repository.js';
import { ChatRepository } from './chat.repository.js';
import type { ChatMessage, ChatThread, ChatThreadMember } from './chat.types.js';

/**
 * Postgres-backed chat repository.
 *
 *   id   = messageId (uuid)
 *   pk   = threadKey (a whole conversation shares a partition key)
 *   type = 'chat_message'
 */
@Injectable()
export class PostgresChatRepository extends ChatRepository {
  constructor(private readonly base: PostgresBaseRepository) {
    super();
  }

  override async create(message: ChatMessage): Promise<ChatMessage> {
    return this.base.upsert(DOC_TYPE.CHAT_MESSAGE, message.threadKey, message);
  }

  override async findById(id: string): Promise<ChatMessage | null> {
    const rows = await this.base.queryDocs<ChatMessage>(
      `type = $1 AND id = $2`,
      [DOC_TYPE.CHAT_MESSAGE, id],
      { limit: 1 },
    );
    return rows[0] ?? null;
  }

  override async update(id: string, patch: Partial<ChatMessage>): Promise<ChatMessage | null> {
    const existing = await this.findById(id);
    if (!existing) return null;
    const merged: ChatMessage = { ...existing, ...patch, id: existing.id };
    return this.base.upsert(DOC_TYPE.CHAT_MESSAGE, merged.threadKey, merged);
  }

  override async listThread(
    threadKey: string,
    after?: string,
    limit = 100,
  ): Promise<ChatMessage[]> {
    // DESC + limit picks the newest N, then flip to oldest→newest for the UI.
    // Filter on pk (== threadKey) so the (org_id, type, pk) index serves the
    // read instead of a JSON scan.
    const params: unknown[] = [DOC_TYPE.CHAT_MESSAGE, threadKey];
    let where = `type = $1 AND pk = $2`;
    if (after) {
      const pipe = after.indexOf('|');
      if (pipe >= 0) {
        // Composite cursor: row-value compare on (createdAt, id) so two messages
        // sharing a millisecond are neither dropped nor duplicated past it.
        params.push(after.slice(0, pipe), after.slice(pipe + 1));
        where += ` AND (doc->>'createdAt', id) > ($${params.length - 1}, $${params.length})`;
      } else {
        params.push(after);
        where += ` AND doc->>'createdAt' > $${params.length}`;
      }
    }
    // With a cursor we want the OLDEST N past it, so the poller cannot skip a
    // burst: DESC+LIMIT would return the newest N and silently strand
    // everything between the cursor and them. Without a cursor (first load) the
    // newest N is exactly right.
    if (after) {
      return this.base.queryDocs<ChatMessage>(where, params, {
        orderBy: `doc->>'createdAt' ASC, id ASC`,
        limit,
      });
    }
    const rows = await this.base.queryDocs<ChatMessage>(where, params, {
      orderBy: `doc->>'createdAt' DESC, id DESC`,
      limit,
    });
    return rows.reverse();
  }

  override async listInvolving(userId: string, limit = 300): Promise<ChatMessage[]> {
    // `toId IS NOT NULL` keeps channel and session posts out of the DM inbox.
    return this.base.queryDocs<ChatMessage>(
      `type = $1 AND (doc->>'fromId' = $2 OR doc->>'toId' = $2) AND doc->>'toId' IS NOT NULL`,
      [DOC_TYPE.CHAT_MESSAGE, userId],
      { orderBy: `doc->>'createdAt' DESC`, limit },
    );
  }

  override async listUnread(threadKey: string, userId: string): Promise<ChatMessage[]> {
    return this.base.queryDocs<ChatMessage>(
      `type = $1 AND pk = $2 AND doc->>'toId' = $3 AND (doc->>'readAt') IS NULL`,
      [DOC_TYPE.CHAT_MESSAGE, threadKey, userId],
    );
  }

  // ── thread headers + memberships ────────────────────────────────────────
  //
  //   CHAT_THREAD        pk = threadKey, id = threadKey  (one row per thread)
  //   CHAT_THREAD_MEMBER pk = userId,    id = threadKey  (my-threads is one
  //                                                       partition read)

  override async upsertThread(thread: ChatThread): Promise<ChatThread> {
    return this.base.upsert(DOC_TYPE.CHAT_THREAD, thread.threadKey, {
      ...thread,
      id: thread.threadKey,
    });
  }

  override async getThreads(threadKeys: string[]): Promise<ChatThread[]> {
    if (!threadKeys.length) return [];
    // Explicit ::text[] so Postgres never has to infer the array's type.
    const params: unknown[] = [DOC_TYPE.CHAT_THREAD, threadKeys];
    return this.base.queryDocs<ChatThread>(`type = $1 AND pk = ANY($2::text[])`, params, {
      limit: threadKeys.length,
    });
  }

  override async upsertMembership(member: ChatThreadMember): Promise<ChatThreadMember> {
    return this.base.upsert(DOC_TYPE.CHAT_THREAD_MEMBER, member.userId, {
      ...member,
      id: member.threadKey,
    });
  }

  override async findMembership(
    userId: string,
    threadKey: string,
  ): Promise<ChatThreadMember | null> {
    const rows = await this.base.queryDocs<ChatThreadMember>(
      `type = $1 AND pk = $2 AND id = $3`,
      [DOC_TYPE.CHAT_THREAD_MEMBER, userId, threadKey],
      { limit: 1 },
    );
    return rows[0] ?? null;
  }

  override async listMemberships(userId: string): Promise<ChatThreadMember[]> {
    return this.base.queryDocs<ChatThreadMember>(`type = $1 AND pk = $2`, [
      DOC_TYPE.CHAT_THREAD_MEMBER,
      userId,
    ]);
  }
}
