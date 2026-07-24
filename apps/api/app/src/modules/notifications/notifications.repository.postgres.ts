import { Injectable } from '@nestjs/common';
import { DOC_TYPE } from '../cosmos/cosmos.types.js';
import { PostgresBaseRepository } from '../postgres/postgres-base.repository.js';
import {
  NOTIFICATION_PAGE_SIZE,
  NotificationsRepository,
  type NotificationQuery,
} from './notifications.repository.js';
import { NOTIFICATION_TTL_SECONDS, type Notification } from './notifications.types.js';

/**
 * Postgres-backed notifications repository.
 *
 *   id   = notificationId (uuid)
 *   pk   = recipientId — "my notifications" + unread badge are single-partition
 *   type = 'notification'
 *
 * Every row carries a ~90-day TTL (→ expires_at) so the feed self-trims.
 */
@Injectable()
export class PostgresNotificationsRepository extends NotificationsRepository {
  constructor(private readonly base: PostgresBaseRepository) {
    super();
  }

  override async create(notification: Notification): Promise<Notification> {
    return this.base.upsert(DOC_TYPE.NOTIFICATION, notification.recipientId, notification, {
      ttlSeconds: notification.ttl ?? NOTIFICATION_TTL_SECONDS,
    });
  }

  override async findLatestByEntity(
    recipientId: string,
    kind: string,
    entityId: string,
  ): Promise<Notification | null> {
    const rows = await this.base.queryDocs<Notification>(
      `type = $1 AND doc->>'recipientId' = $2 AND doc->>'kind' = $3 AND doc->>'entityId' = $4`,
      [DOC_TYPE.NOTIFICATION, recipientId, kind, entityId],
      { orderBy: `doc->>'createdAt' DESC`, limit: 1 },
    );
    return rows[0] ?? null;
  }

  override async list(q: NotificationQuery): Promise<Notification[]> {
    const clauses = ['type = $1', `doc->>'recipientId' = $2`];
    const params: unknown[] = [DOC_TYPE.NOTIFICATION, q.recipientId];
    if (q.unreadOnly) clauses.push(`(doc->>'read')::boolean = false`);
    if (q.before) {
      params.push(q.before);
      clauses.push(`doc->>'createdAt' < $${params.length}`);
    }
    return this.base.queryDocs<Notification>(clauses.join(' AND '), params, {
      orderBy: `doc->>'createdAt' DESC`,
      limit: q.limit ?? NOTIFICATION_PAGE_SIZE,
    });
  }

  override async countUnread(recipientId: string): Promise<number> {
    return this.base.count(
      `type = $1 AND doc->>'recipientId' = $2 AND (doc->>'read')::boolean = false`,
      [DOC_TYPE.NOTIFICATION, recipientId],
    );
  }

  override async markRead(recipientId: string, id: string): Promise<Notification | null> {
    const existing = await this.base.pointRead<Notification>(
      DOC_TYPE.NOTIFICATION,
      id,
      recipientId,
    );
    if (!existing) return null;
    return this.base.upsert(DOC_TYPE.NOTIFICATION, recipientId, { ...existing, read: true });
  }

  override async markAllRead(recipientId: string): Promise<number> {
    const unread = await this.list({ recipientId, unreadOnly: true, limit: 1000 });
    await Promise.all(
      unread.map((n) => this.base.upsert(DOC_TYPE.NOTIFICATION, recipientId, { ...n, read: true })),
    );
    return unread.length;
  }
}
