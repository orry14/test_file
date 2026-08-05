import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import type { Response } from 'express';
import { runInOrg } from '../../common/context/org-context.js';
import type { OrgRole } from '../orgs/orgs.types.js';
import { ChatStreamBus, type ChatStreamEvent } from './chat-stream.bus.js';
import { ThreadAccess } from './thread-access.js';

/** A comment frame every 25s: proxies drop an idle connection long before this. */
const HEARTBEAT_MS = 25_000;

export interface StreamSubscriber {
  userId: string;
  orgId: string;
  role?: OrgRole;
  res: Response;
}

/**
 * Every live chat stream on this process, and the fan-out that feeds them.
 *
 * THE RULE THAT SHAPES THIS FILE: the door is re-checked on EVERY event, never
 * cached at subscribe time. A stream can outlive the access that opened it —
 * someone is removed from a team, demoted out of the managers channel, has
 * their role changed — and a subscribe-time check would keep pushing their old
 * channels until they happened to reconnect. The inbox already re-checks the
 * door per row for exactly this reason ("a membership is a record of having
 * been here, NOT a grant"); a stream must hold the same line or it becomes the
 * one surface where stale access still works.
 *
 * Tenancy is enforced twice over: an event only reaches subscribers whose
 * `orgId` matches the event's, and the door then runs inside `runInOrg` for
 * that subscriber — so a thread key naming another tenant cannot resolve.
 */
@Injectable()
export class ChatStreamRegistry implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ChatStreamRegistry.name);
  private readonly subs = new Set<StreamSubscriber>();
  private heartbeat: NodeJS.Timeout | null = null;
  private unsubscribe: (() => void) | null = null;

  constructor(
    private readonly bus: ChatStreamBus,
    private readonly access: ThreadAccess,
  ) {}

  onModuleInit(): void {
    this.unsubscribe = this.bus.subscribe((evt) => void this.fanOut(evt));
    this.heartbeat = setInterval(() => this.beat(), HEARTBEAT_MS);
    this.heartbeat.unref?.();
  }

  onModuleDestroy(): void {
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.unsubscribe?.();
    // Say goodbye so clients reconnect on their own schedule instead of all
    // discovering a dead socket at the same instant.
    for (const sub of this.subs) {
      this.write(sub, 'bye', {});
      try {
        sub.res.end();
      } catch {
        /* already gone */
      }
    }
    this.subs.clear();
  }

  add(sub: StreamSubscriber): () => void {
    this.subs.add(sub);
    return () => this.subs.delete(sub);
  }

  get size(): number {
    return this.subs.size;
  }

  /** Deliver one event to the subscribers who still pass the door for it. */
  private async fanOut(evt: ChatStreamEvent): Promise<void> {
    const candidates = [...this.subs].filter((s) => s.orgId === evt.orgId);
    if (!candidates.length) return;
    await Promise.all(
      candidates.map(async (sub) => {
        // Never tell the author their own typing; a message echo is harmless
        // and keeps the sender's view consistent without a special case.
        if (evt.kind === 'typing' && evt.userId === sub.userId) return;
        const allowed = await runInOrg(
          { orgId: sub.orgId, userId: sub.userId, role: (sub.role ?? 'member') as OrgRole },
          () =>
            this.access.assertCanAccess(sub.userId, evt.threadKey, sub.role).then(
              () => true,
              () => false,
            ),
        );
        if (!allowed) return;
        this.write(
          sub,
          evt.kind,
          evt.kind === 'message'
            ? { threadKey: evt.threadKey, message: evt.message }
            : { threadKey: evt.threadKey, userId: evt.userId },
        );
      }),
    );
  }

  private beat(): void {
    for (const sub of this.subs) this.comment(sub, 'ping');
  }

  private write(sub: StreamSubscriber, event: string, data: unknown): void {
    try {
      sub.res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    } catch {
      this.subs.delete(sub);
    }
  }

  private comment(sub: StreamSubscriber, text: string): void {
    try {
      sub.res.write(`: ${text}\n\n`);
    } catch {
      this.subs.delete(sub);
    }
  }
}
