import {
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { v4 as uuidv4 } from 'uuid';
import { Optional } from '@nestjs/common';
import { currentOrgContextOrNull } from '../../common/context/org-context.js';
import { MembershipsRepository } from '../orgs/memberships.repository.js';
import type { OrgRole } from '../orgs/orgs.types.js';
import { TasksService } from '../tasks/tasks.service.js';
import { callerIsOrgStaff, isOrgStaff } from '../teams/org-staff.js';
import { TeamsService } from '../teams/teams.service.js';
import { UsersService } from '../users/users.service.js';
import { ChatRepository } from './chat.repository.js';
import { threadKeyFor, type ChatMessage, type ChatThreadSummary } from './chat.types.js';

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
    private readonly users: UsersService,
    private readonly teams: TeamsService,
    private readonly tasks: TasksService,
    // Optional so unit tests can construct without the orgs domain; without it
    // the peer-staff exemption simply never applies, which is the safe default.
    @Optional() private readonly memberships?: MembershipsRepository,
  ) {}

  // ── permissions ─────────────────────────────────────────────────────────

  /** The PEER's role in the current org, or null when it cannot be resolved. */
  private async peerOrgRole(peerId: string): Promise<OrgRole | null> {
    const ctx = currentOrgContextOrNull();
    if (!ctx || !this.memberships) return null;
    const m = await this.memberships.findByOrgAndUser(ctx.orgId, peerId);
    return m && m.status === 'active' ? m.role : null;
  }

  private async assertCanChat(actorId: string, peerId: string): Promise<void> {
    if (actorId === peerId) throw new ConflictException('That’s you — pick someone else.');
    const [actor, peer] = await Promise.all([
      this.users.findByIdOrNull(actorId),
      this.users.findByIdOrNull(peerId),
    ]);
    if (!actor) throw new ForbiddenException('Unknown acting user');
    if (!peer || peer.status === 'deactivated') {
      throw new NotFoundException('That person is not on the roster');
    }
    // Staff short-circuit reads the PER-ORG role, not the legacy global field.
    // The peer-side exemption ("anyone may message an admin") intentionally
    // stays keyed on who is staff in THIS org — being an owner somewhere else
    // earns no DM privileges here.
    if (callerIsOrgStaff() || isOrgStaff(await this.peerOrgRole(peerId))) return;

    // Must share a team. listForActor(actor) returns the actor's teams.
    const myTeams = await this.teams.listForActor(actorId);
    const shared = myTeams.some((t) => t.members.some((m) => m.userId === peerId));
    if (!shared) {
      throw new ForbiddenException('You can only message people on your teams');
    }
  }

  // ── reads ───────────────────────────────────────────────────────────────

  /** Conversation list for the widget: one row per peer, newest first. */
  async listThreads(actorId: string): Promise<ChatThreadSummary[]> {
    const recent = await this.repo.listInvolving(actorId);
    const byThread = new Map<string, ChatThreadSummary>();
    for (const msg of recent) {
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
      readAt: null,
      taskId: null,
    });
    return message;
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
