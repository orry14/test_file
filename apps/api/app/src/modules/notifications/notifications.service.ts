import { Injectable, Logger, Optional } from '@nestjs/common';
import { v4 as uuidv4 } from 'uuid';
import { currentOrgId } from '../../common/context/org-context.js';
import { ChatStreamBus } from '../chat/chat-stream.bus.js';
import {
  NOTIFICATION_PAGE_SIZE,
  NotificationsRepository,
  type NotificationQuery,
} from './notifications.repository.js';
import {
  NOTIFICATION_TTL_SECONDS,
  type Notification,
  type NotificationEntityType,
  type NotificationKind,
  type NotificationTone,
} from './notifications.types.js';

/** Everything a producer supplies; the service mints id/read/createdAt/ttl. */
export interface CreateNotificationInput {
  recipientId: string;
  kind: NotificationKind;
  tone: NotificationTone;
  title: string;
  body: string;
  link?: string;
  actorId?: string;
  entityType?: NotificationEntityType;
  entityId?: string;
}

export interface ListNotificationsOptions {
  unreadOnly?: boolean;
  before?: string;
  limit?: number;
}

/**
 * In-app notifications feeding the top-bar bell. Producers never write rows
 * directly — they emit domain events (see notifications.listener.ts) and the
 * listener calls {@link create}. Reads are always scoped to the recipient by
 * the controller (the id comes from the JWT, never a request param).
 *
 * Dedupe: a producer can pass an `entityId`; if a live notification already
 * exists for the same (recipientId, kind, entityId) we re-surface THAT row
 * (bump its timestamp, mark it unread again) instead of stacking a duplicate.
 * This keeps a task that flaps in and out of `blocked` from spamming the bell.
 */
@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);

  constructor(
    private readonly repo: NotificationsRepository,
    // Optional so tests and seed tools can construct the service bare.
    @Optional() private readonly stream?: ChatStreamBus,
  ) {}

  private now(): string {
    return new Date().toISOString();
  }

  /**
   * The bell learns over the stream; its poll is only a fallback. The event
   * carries the org because rows are org-partitioned — the recipient's session
   * in another org must not render (or count) what its REST reads cannot serve.
   */
  private push(saved: Notification): Notification {
    this.stream?.publish({
      orgId: currentOrgId(),
      kind: 'notification',
      userId: saved.recipientId,
      notification: saved,
    });
    return saved;
  }

  async create(input: CreateNotificationInput): Promise<Notification> {
    // Collapse repeats of the same event for the same person.
    if (input.entityId) {
      const existing = await this.repo.findLatestByEntity(
        input.recipientId,
        input.kind,
        input.entityId,
      );
      if (existing) {
        const resurfaced: Notification = {
          ...existing,
          tone: input.tone,
          title: input.title,
          body: input.body,
          ...(input.link ? { link: input.link } : {}),
          ...(input.actorId ? { actorId: input.actorId } : {}),
          read: false,
          createdAt: this.now(),
        };
        return this.push(await this.repo.create(resurfaced));
      }
    }

    const notification: Notification = {
      id: uuidv4(),
      recipientId: input.recipientId,
      kind: input.kind,
      tone: input.tone,
      title: input.title,
      body: input.body,
      ...(input.link ? { link: input.link } : {}),
      ...(input.actorId ? { actorId: input.actorId } : {}),
      ...(input.entityType ? { entityType: input.entityType } : {}),
      ...(input.entityId ? { entityId: input.entityId } : {}),
      read: false,
      createdAt: this.now(),
      ttl: NOTIFICATION_TTL_SECONDS,
    };
    const saved = await this.repo.create(notification);
    this.logger.debug(`Notification ${saved.kind} → ${saved.recipientId}`);
    return this.push(saved);
  }

  /**
   * Fan-out helper for producers that notify several people (e.g. every
   * manager of a blocked task's team). Best-effort and NON-atomic: each
   * recipient gets their own row, so these are independent writes — a single
   * failure is logged and skipped, never rolled back.
   */
  async createMany(
    recipientIds: string[],
    input: Omit<CreateNotificationInput, 'recipientId'>,
  ): Promise<Notification[]> {
    const unique = [...new Set(recipientIds)];
    const results = await Promise.allSettled(
      unique.map((recipientId) => this.create({ ...input, recipientId })),
    );
    const created: Notification[] = [];
    for (const r of results) {
      if (r.status === 'fulfilled') created.push(r.value);
      else this.logger.warn(`Notification fan-out write failed: ${String(r.reason)}`);
    }
    return created;
  }

  async list(recipientId: string, opts: ListNotificationsOptions = {}): Promise<Notification[]> {
    const q: NotificationQuery = {
      recipientId,
      unreadOnly: opts.unreadOnly,
      before: opts.before,
      limit: Math.min(opts.limit ?? NOTIFICATION_PAGE_SIZE, 100),
    };
    return this.repo.list(q);
  }

  countUnread(recipientId: string): Promise<number> {
    return this.repo.countUnread(recipientId);
  }

  markRead(recipientId: string, id: string): Promise<Notification | null> {
    return this.repo.markRead(recipientId, id);
  }

  async markAllRead(recipientId: string): Promise<{ updated: number }> {
    const updated = await this.repo.markAllRead(recipientId);
    return { updated };
  }
}
