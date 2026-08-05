import { Injectable } from '@nestjs/common';
import { DOC_TYPE } from '../storage/doc-types.js';
import { PostgresBaseRepository } from '../postgres/postgres-base.repository.js';
import { ChatRepository } from './chat.repository.js';
import type { ChatMessage } from './chat.types.js';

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
}
