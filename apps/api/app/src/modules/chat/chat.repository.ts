import { Injectable } from '@nestjs/common';
import { cursorOf, type ChatMessage } from './chat.types.js';

/**
 * Default in-memory implementation of the chat repository contract.
 * Production overrides this with `PostgresChatRepository` (see chat.module.ts).
 */
@Injectable()
export class ChatRepository {
  private readonly byId = new Map<string, ChatMessage>();

  async create(message: ChatMessage): Promise<ChatMessage> {
    this.byId.set(message.id, message);
    return message;
  }

  async findById(id: string): Promise<ChatMessage | null> {
    return this.byId.get(id) ?? null;
  }

  async update(id: string, patch: Partial<ChatMessage>): Promise<ChatMessage | null> {
    const existing = this.byId.get(id);
    if (!existing) return null;
    const updated: ChatMessage = { ...existing, ...patch, id: existing.id };
    this.byId.set(id, updated);
    return updated;
  }

  /**
   * Messages of one thread, oldest → newest. `after` is either a composite
   * `<createdAt>|<id>` cursor (exact, no same-ms loss) or a bare ISO time
   * (legacy, strictly after that instant).
   */
  async listThread(threadKey: string, after?: string, limit = 100): Promise<ChatMessage[]> {
    const composite = after?.includes('|') ?? false;
    return [...this.byId.values()]
      .filter((m) => m.threadKey === threadKey)
      .filter((m) => {
        if (!after) return true;
        return composite ? cursorOf(m) > after : m.createdAt > after;
      })
      .sort((a, b) => cursorOf(a).localeCompare(cursorOf(b)))
      .slice(-limit);
  }

  /** Recent DMs involving the user (channels never enter the pair inbox). */
  async listInvolving(userId: string, limit = 300): Promise<ChatMessage[]> {
    return [...this.byId.values()]
      .filter((m) => m.toId != null && (m.fromId === userId || m.toId === userId))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit);
  }

  /** Unread messages addressed to `userId` within one thread. */
  async listUnread(threadKey: string, userId: string): Promise<ChatMessage[]> {
    return [...this.byId.values()].filter(
      (m) => m.threadKey === threadKey && m.toId === userId && !m.readAt,
    );
  }
}
