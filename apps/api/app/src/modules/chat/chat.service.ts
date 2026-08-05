import {
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { v4 as uuidv4 } from 'uuid';
import type { OrgRole } from '../orgs/orgs.types.js';
import { TasksService } from '../tasks/tasks.service.js';
import { ChatRepository } from './chat.repository.js';
import {
  dmPeerOf,
  threadKeyFor,
  threadKindOf,
  type ChatMessage,
  type ChatThreadSummary,
} from './chat.types.js';
import { ThreadAccess } from './thread-access.js';

const MAX_TEXT = 4000;

/**
 * Direct chat behind the "talk to your manager" widget.
 *
 * Who can message whom: two users must SHARE at least one team, or one of
 * them must be a platform admin. That covers every flow in the plan — member →
 * their team's manager(s), manager → their members, admin/manager ↔ other
 * admins/managers of the team — without inventing a separate contacts model.
 *
 * Converting a message to a task: either participant can promote a message;
 * the task is owned by the message's SENDER by default ("I'll do X" → their
 * task) with source `chat` and a note linking back. Conversion is idempotent —
 * a message converts once.
 */
@Injectable()
export class ChatService {
  private readonly logger = new Logger(ChatService.name);

  constructor(
    private readonly repo: ChatRepository,
    private readonly tasks: TasksService,
    private readonly access: ThreadAccess,
  ) {}

  // ── permissions ─────────────────────────────────────────────────────────

  /** DM pair rule now lives in the one door; the widget runs through it. */
  private assertCanChat(actorId: string, peerId: string): Promise<void> {
    return this.access.assertDmPair(actorId, peerId);
  }

  // ── reads ───────────────────────────────────────────────────────────────

  /** Conversation list for the widget: one row per peer, newest first. */
  async listThreads(actorId: string): Promise<ChatThreadSummary[]> {
    const recent = await this.repo.listInvolving(actorId);
    const byThread = new Map<string, ChatThreadSummary>();
    for (const msg of recent) {
      // listInvolving is DM-only, so toId is always present here; the guard both
      // proves it to the type checker and skips any stray non-DM row.
      if (msg.toId == null) continue;
      let summary = byThread.get(msg.threadKey);
      if (!summary) {
        summary = {
          threadKey: msg.threadKey,
          peerId: msg.fromId === actorId ? msg.toId : msg.fromId,
          lastMessage: msg, // recent is newest-first, so the first hit is the latest
          unread: 0,
        };
        byThread.set(msg.threadKey, summary);
      }
      if (msg.toId === actorId && !msg.readAt) summary.unread++;
    }
    return [...byThread.values()].sort((a, b) =>
      b.lastMessage.createdAt.localeCompare(a.lastMessage.createdAt),
    );
  }

  /** One thread with a peer, oldest → newest. `after` enables cheap polling. */
  async listMessages(actorId: string, peerId: string, after?: string): Promise<ChatMessage[]> {
    await this.assertCanChat(actorId, peerId);
    return this.repo.listThread(threadKeyFor(actorId, peerId), after);
  }

  /** Any thread by key — DM, channel, or (once shared) session — through the door. */
  async readThread(
    actorId: string,
    threadKey: string,
    after?: string,
    actorRole?: OrgRole,
  ): Promise<ChatMessage[]> {
    await this.access.assertCanAccess(actorId, threadKey, actorRole);
    return this.repo.listThread(threadKey, after);
  }

  // ── mutations ───────────────────────────────────────────────────────────

  async send(actorId: string, peerId: string, text: string): Promise<ChatMessage> {
    await this.assertCanChat(actorId, peerId);
    const trimmed = text.trim();
    if (!trimmed) throw new ConflictException('Message is empty');

    const message = await this.repo.create({
      id: uuidv4(),
      threadKey: threadKeyFor(actorId, peerId),
      fromId: actorId,
      toId: peerId,
      text: trimmed.slice(0, MAX_TEXT),
      createdAt: new Date().toISOString(),
      threadKind: 'dm',
      readAt: null,
      taskId: null,
    });
    return message;
  }

  /**
   * Post to any thread by key, gated by the one door. A DM key resolves the
   * recipient so the pair inbox still sees it; a channel or session key carries
   * no recipient. `createdAt` is server-stamped — the client's clock never
   * decides ordering.
   */
  async postToThread(
    actorId: string,
    threadKey: string,
    text: string,
    opts: { actorRole?: OrgRole; replyTo?: string } = {},
  ): Promise<ChatMessage> {
    await this.access.assertCanAccess(actorId, threadKey, opts.actorRole);
    const trimmed = text.trim();
    if (!trimmed) throw new ConflictException('Message is empty');

    const kind = threadKindOf(threadKey);
    const toId = kind === 'dm' ? dmPeerOf(threadKey, actorId) : null;
    return this.repo.create({
      id: uuidv4(),
      threadKey,
      fromId: actorId,
      toId,
      text: trimmed.slice(0, MAX_TEXT),
      createdAt: new Date().toISOString(),
      threadKind: kind,
      ...(opts.replyTo ? { replyTo: opts.replyTo } : {}),
      readAt: null,
      taskId: null,
    });
  }

  /** Mark everything the peer sent me in this thread as read. */
  async markRead(actorId: string, peerId: string): Promise<{ marked: number }> {
    await this.assertCanChat(actorId, peerId);
    const unread = await this.repo.listUnread(threadKeyFor(actorId, peerId), actorId);
    const now = new Date().toISOString();
    await Promise.all(unread.map((m) => this.repo.update(m.id, { readAt: now })));
    return { marked: unread.length };
  }

  /**
   * Promote a message into a task (source `chat`). Either participant may do
   * it; the task defaults to the SENDER as owner unless `ownerId` overrides
   * (subject to the tasks module's own assignment rules). Idempotent.
   */
  async convertToTask(
    actorId: string,
    messageId: string,
    opts: { ownerId?: string; title?: string; teamId?: string } = {},
  ): Promise<{ message: ChatMessage; taskId: string }> {
    const message = await this.repo.findById(messageId);
    if (!message) throw new NotFoundException('Message not found');
    if (message.fromId !== actorId && message.toId !== actorId) {
      throw new ForbiddenException('Not your conversation');
    }
    if (message.taskId) return { message, taskId: message.taskId };

    const title = (opts.title ?? message.text).slice(0, 160);
    const ownerId = opts.ownerId ?? message.fromId;

    // The tasks service enforces WHO may assign to WHOM. One carve-out is
    // handled here: promoting the PEER's own words into THEIR task is the
    // widget's whole point (member says "I'll fix the build" → manager clicks
    // "add as task"), and the sender implicitly asked for it by sending — so
    // when the owner IS the sender, we create it as the sender themselves.
    const creatorId = ownerId === message.fromId ? message.fromId : actorId;
    const task = await this.tasks.createTask(creatorId, {
      title,
      notes: `From chat on ${message.createdAt.slice(0, 10)}:\n"${message.text}"`.slice(0, 4000),
      source: 'chat',
      ownerId,
      ...(opts.teamId ? { teamId: opts.teamId } : {}),
    });

    const updated = await this.repo.update(messageId, { taskId: task.id });
    this.logger.log(`Chat message ${messageId} → task ${task.id} by ${actorId}`);
    return { message: updated ?? message, taskId: task.id };
  }
}
