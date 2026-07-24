import { Injectable } from '@nestjs/common';
import { CosmosBaseRepository } from '../cosmos/cosmos-base.repository.js';
import { DOC_TYPE } from '../cosmos/cosmos.types.js';
import { ChatRepository } from './chat.repository.js';
import type { ChatMessage } from './chat.types.js';

/**
 * Cosmos-backed chat repository.
 *
 *   id   = messageId (uuid)
 *   pk   = threadKey (a whole conversation in one partition — thread reads
 *          and mark-read sweeps are single-partition)
 *   type = 'chat_message'
 */
@Injectable()
export class CosmosChatRepository extends ChatRepository {
  constructor(private readonly base: CosmosBaseRepository) {
    super();
  }

  override async create(message: ChatMessage): Promise<ChatMessage> {
    return this.base.upsert(DOC_TYPE.CHAT_MESSAGE, message.threadKey, message);
  }

  override async findById(id: string): Promise<ChatMessage | null> {
    const rows = await this.base.query<ChatMessage>(
      DOC_TYPE.CHAT_MESSAGE,
      'SELECT * FROM c WHERE c.type = @docType AND c.id = @id',
      [{ name: '@id', value: id }],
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
    const rows = await this.base.query<ChatMessage>(
      DOC_TYPE.CHAT_MESSAGE,
      'SELECT * FROM c WHERE c.type = @docType AND c.threadKey = @threadKey' +
        (after ? ' AND c.createdAt > @after' : '') +
        ' ORDER BY c.createdAt DESC',
      [
        { name: '@threadKey', value: threadKey },
        ...(after ? [{ name: '@after', value: after }] : []),
      ],
      { limit },
    );
    return rows.reverse();
  }

  override async listInvolving(userId: string, limit = 300): Promise<ChatMessage[]> {
    return this.base.query<ChatMessage>(
      DOC_TYPE.CHAT_MESSAGE,
      'SELECT * FROM c WHERE c.type = @docType AND ' +
        '(c.fromId = @userId OR c.toId = @userId) ORDER BY c.createdAt DESC',
      [{ name: '@userId', value: userId }],
      { limit },
    );
  }

  override async listUnread(threadKey: string, userId: string): Promise<ChatMessage[]> {
    return this.base.query<ChatMessage>(
      DOC_TYPE.CHAT_MESSAGE,
      'SELECT * FROM c WHERE c.type = @docType AND c.threadKey = @threadKey AND ' +
        'c.toId = @userId AND (NOT IS_DEFINED(c.readAt) OR IS_NULL(c.readAt))',
      [
        { name: '@threadKey', value: threadKey },
        { name: '@userId', value: userId },
      ],
    );
  }
}
