import { Injectable } from '@nestjs/common';
import type { Notification } from './notifications.types.js';

export interface NotificationQuery {
  recipientId: string;
  unreadOnly?: boolean;
  /** Keyset pagination — return items strictly older than this ISO timestamp. */
  before?: string;
  limit?: number;
}

/** Default page size for the bell's dropdown. */
export const NOTIFICATION_PAGE_SIZE = 20;

/**
 * Default in-memory implementation of the notifications repository contract.
 * Production overrides this with `PostgresNotificationsRepository` (see
 * notifications.module.ts) — the same factory pattern as the other modules.
 */
@Injectable()
export class NotificationsRepository {
  private readonly byId = new Map<string, Notification>();

  async create(notification: Notification): Promise<Notification> {
    this.byId.set(notification.id, notification);
    return notification;
  }

  /**
   * Find the most recent live notification matching (recipientId, kind,
   * entityId) — the dedupe probe. `entityId` is required: notifications with
   * no entity are never collapsed.
   */
  async findLatestByEntity(
    recipientId: string,
    kind: string,
    entityId: string,
  ): Promise<Notification | null> {
    const matches = [...this.byId.values()]
      .filter((n) => n.recipientId === recipientId && n.kind === kind && n.entityId === entityId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return matches[0] ?? null;
  }

  async list(q: NotificationQuery): Promise<Notification[]> {
    const limit = q.limit ?? NOTIFICATION_PAGE_SIZE;
    return [...this.byId.values()]
      .filter((n) => n.recipientId === q.recipientId)
      .filter((n) => !q.unreadOnly || !n.read)
      .filter((n) => !q.before || n.createdAt < q.before)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit);
  }

  async countUnread(recipientId: string): Promise<number> {
    return [...this.byId.values()].filter((n) => n.recipientId === recipientId && !n.read).length;
  }

  /** Mark one read — scoped to the recipient so no one reads another's rows. */
  async markRead(recipientId: string, id: string): Promise<Notification | null> {
    const existing = this.byId.get(id);
    if (!existing || existing.recipientId !== recipientId) return null;
    const updated = { ...existing, read: true };
    this.byId.set(id, updated);
    return updated;
  }

  /** Mark all of a recipient's notifications read. Returns the count flipped. */
  async markAllRead(recipientId: string): Promise<number> {
    let flipped = 0;
    for (const [id, n] of this.byId) {
      if (n.recipientId === recipientId && !n.read) {
        this.byId.set(id, { ...n, read: true });
        flipped += 1;
      }
    }
    return flipped;
  }
}
