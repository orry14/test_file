import type { SqlParameter } from '@azure/cosmos';
import { Injectable } from '@nestjs/common';
import { CosmosBaseRepository } from '../cosmos/cosmos-base.repository.js';
import { DOC_TYPE } from '../cosmos/cosmos.types.js';
import {
  NOTIFICATION_PAGE_SIZE,
  NotificationsRepository,
  type NotificationQuery,
} from './notifications.repository.js';
import { NOTIFICATION_TTL_SECONDS, type Notification } from './notifications.types.js';

/**
 * Cosmos-backed notifications repository.
 *
 *   id   = notificationId (uuid minted by NotificationsService)
 *   pk   = recipientId — "my notifications" and the unread badge are single-
 *          partition queries; the recipient is always known from the JWT, so
 *          reads never go cross-partition.
 *   type = 'notification'
 *
 * Every row carries a ~90-day TTL so the feed self-trims.
 */
@Injectable()
export class CosmosNotificationsRepository extends NotificationsRepository {
  constructor(private readonly base: CosmosBaseRepository) {
    super();
  }

  override async create(notification: Notification): Promise<Notification> {
    return this.base.upsert(DOC_TYPE.NOTIFICATION, notification.recipientId, notification, {
      ttl: notification.ttl ?? NOTIFICATION_TTL_SECONDS,
    });
  }

  override async findLatestByEntity(
    recipientId: string,
    kind: string,
    entityId: string,
  ): Promise<Notification | null> {
    const rows = await this.base.query<Notification>(
      DOC_TYPE.NOTIFICATION,
      'SELECT * FROM c WHERE c.type = @docType AND c.recipientId = @rid AND ' +
        'c.kind = @kind AND c.entityId = @entityId ORDER BY c.createdAt DESC',
      [
        { name: '@rid', value: recipientId },
        { name: '@kind', value: kind },
        { name: '@entityId', value: entityId },
      ],
      { limit: 1 },
    );
    return rows[0] ?? null;
  }

  override async list(q: NotificationQuery): Promise<Notification[]> {
    const clauses = ['c.type = @docType', 'c.recipientId = @rid'];
    const params: SqlParameter[] = [{ name: '@rid', value: q.recipientId }];
    if (q.unreadOnly) clauses.push('c.read = false');
    if (q.before) {
      clauses.push('c.createdAt < @before');
      params.push({ name: '@before', value: q.before });
    }
    return this.base.query<Notification>(
      DOC_TYPE.NOTIFICATION,
      `SELECT * FROM c WHERE ${clauses.join(' AND ')} ORDER BY c.createdAt DESC`,
      params,
      { limit: q.limit ?? NOTIFICATION_PAGE_SIZE },
    );
  }

  override async countUnread(recipientId: string): Promise<number> {
    return this.base.queryCount(
      DOC_TYPE.NOTIFICATION,
      'c.type = @docType AND c.recipientId = @rid AND c.read = false',
      [{ name: '@rid', value: recipientId }],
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
