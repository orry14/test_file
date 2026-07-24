import { Injectable } from '@nestjs/common';
import type { ChatMessage } from './chat.types.js';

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

  /** Messages of one thread, oldest → newest, optionally only after an ISO time. */
  async listThread(threadKey: string, after?: string, limit = 100): Promise<ChatMessage[]> {
    return [...this.byId.values()]
      .filter((m) => m.threadKey === threadKey)
      .filter((m) => !after || m.createdAt > after)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .slice(-limit);
  }

  /** Recent messages involving the user across all threads (for summaries). */
  async listInvolving(userId: string, limit = 300): Promise<ChatMessage[]> {
    return [...this.byId.values()]
      .filter((m) => m.fromId === userId || m.toId === userId)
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
