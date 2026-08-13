import {
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { v4 as uuidv4 } from 'uuid';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { CHAT_EVENTS, type SessionReplyEvent } from './chat.events.js';
import { ROPETEAM_EVENTS, type AgentAskedEvent } from '../ropeteam/ropeteam.events.js';
import { currentOrgId, runInOrg } from '../../common/context/org-context.js';
import { callerIsOrgStaff } from '../teams/org-staff.js';
import {
  projectChannelOf,
  reactionId,
  sessionThreadOf,
  type ReactionSummary,
} from './chat.types.js';
import type { OrgRole } from '../orgs/orgs.types.js';
import { TasksService } from '../tasks/tasks.service.js';
import { TeamsService } from '../teams/teams.service.js';
import { UsersService } from '../users/users.service.js';
import { ChatRepository } from './chat.repository.js';

/** A project room with no chat AND no work this long leaves the sidebar. */
const ARCHIVE_AFTER_MS = 30 * 24 * 3600e3;
import {
  canonicalThreadKey,
  cursorOf,
  dmPeerOf,
  isAgentSender,
  PREVIEW_LENGTH,
  reservedChannelOf,
  ROPETEAM_AGENT,
  ROPETEAM_MENTION_RE,
  teamIdFromChannelKey,
  threadKeyFor,
  threadKindOf,
  type ChatDirectory,
  type ChatMember,
  type ChatMessage,
  type ThreadInboxRow,
} from './chat.types.js';
import { ChatStreamBus } from './chat-stream.bus.js';
import { hourQuantized, ThreadAccess } from './thread-access.js';

const MAX_TEXT = 4000;
/** An emoji is a handful of code points; anything longer is not one. Capping
 *  here keeps the reaction id bounded, since the emoji is part of it. */
const MAX_EMOJI = 24;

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
    private readonly teams: TeamsService,
    private readonly users: UsersService,
    private readonly bus: ChatStreamBus,
    private readonly events: EventEmitter2,
  ) {}

  // ── permissions ─────────────────────────────────────────────────────────

  /** DM pair rule now lives in the one door; the widget runs through it. */
  private assertCanChat(actorId: string, peerId: string): Promise<void> {
    return this.access.assertDmPair(actorId, peerId);
  }

  // ── reads ───────────────────────────────────────────────────────────────

  /** Any thread by key — DM, channel, or (once shared) session — through the door. */
  async readThread(
    actorId: string,
    rawThreadKey: string,
    after?: string,
    actorRole?: OrgRole,
  ): Promise<ChatMessage[]> {
    const threadKey = canonicalThreadKey(rawThreadKey);
    await this.access.assertCanAccess(actorId, threadKey, actorRole);
    const messages = await this.repo.listThread(threadKey, after);
    return this.enrich(actorId, threadKey, messages);
  }

  /** A message's replies, for the thread pane. Same door as the parent. */
  async readReplies(
    actorId: string,
    rawThreadKey: string,
    parentId: string,
    actorRole?: OrgRole,
  ): Promise<ChatMessage[]> {
    const threadKey = canonicalThreadKey(rawThreadKey);
    await this.access.assertCanAccess(actorId, threadKey, actorRole);
    const replies = await this.repo.listReplies(threadKey, parentId);
    return this.enrich(actorId, threadKey, replies);
  }

  /**
   * Attach what a client needs to draw a message but which is not stored on it:
   * the reaction tally as THIS reader sees it, and how many replies hang off it.
   *
   * Reply counts are read across the whole thread rather than the page — a
   * reply to an older message would otherwise go uncounted and its parent would
   * read "no replies" while the pane clearly had some.
   */
  private async enrich(
    actorId: string,
    threadKey: string,
    messages: ChatMessage[],
  ): Promise<ChatMessage[]> {
    if (!messages.length) return messages;
    const ids = messages.map((m) => m.id);
    const parentIds = messages.filter((m) => !m.replyTo).map((m) => m.id);

    // Channel/session authors can sit outside the reader's directory (no shared
    // team, or gone from the roster), so their identity rides on the message —
    // but ONLY for those authors. Anyone in the reader's scope resolves from the
    // directory (stamping them would repeat their avatar once per message), and
    // someone hidden from peers stays as hidden here as they are there — their
    // manager still sees them through the directory's managed exemption. DMs
    // skip all of it: the partner is always in the directory.
    const authorIds =
      threadKindOf(threadKey) === 'dm' ? [] : [...new Set(messages.map((m) => m.fromId))];
    const [reactions, replies, allAuthors, visible, hidden] = await Promise.all([
      this.repo.reactionsForMessages(threadKey, ids),
      this.repo.repliesTo(threadKey, parentIds),
      this.users.findManyByIds(authorIds),
      authorIds.length ? this.teams.listTeammateIds(actorId) : new Set<string>(),
      authorIds.length ? this.users.listHiddenFromPeers() : new Set<string>(),
    ]);
    const authors = new Map([...allAuthors].filter(([id]) => !visible.has(id) && !hidden.has(id)));

    const byMessage = new Map<string, Map<string, ReactionSummary>>();
    for (const r of reactions) {
      const forMsg = byMessage.get(r.messageId) ?? new Map<string, ReactionSummary>();
      const cur = forMsg.get(r.emoji) ?? { emoji: r.emoji, count: 0, mine: false, userIds: [] };
      cur.count += 1;
      cur.userIds?.push(r.userId);
      if (r.userId === actorId) cur.mine = true;
      forMsg.set(r.emoji, cur);
      byMessage.set(r.messageId, forMsg);
    }

    const replyStats = new Map<string, { count: number; last: string }>();
    for (const r of replies) {
      if (!r.replyTo) continue;
      const cur = replyStats.get(r.replyTo) ?? { count: 0, last: '' };
      cur.count += 1;
      if (r.createdAt > cur.last) cur.last = r.createdAt;
      replyStats.set(r.replyTo, cur);
    }

    return messages.map((m) => {
      const summaries = byMessage.get(m.id);
      const stats = replyStats.get(m.id);
      const author = authors.get(m.fromId);
      return {
        ...m,
        ...(author ? { fromName: author.name || author.email } : {}),
        ...(author?.avatarDataUrl ? { fromAvatarUrl: author.avatarDataUrl } : {}),
        ...(summaries ? { reactions: [...summaries.values()] } : {}),
        ...(stats ? { replyCount: stats.count, lastReplyAt: stats.last } : {}),
      };
    });
  }

  /**
   * Edit your own message.
   *
   * Yours only, and that is checked against the STORED message rather than
   * anything the caller sent — the id is all a client supplies. An agent's
   * message has no human author, so nobody can edit one.
   */
  async editMessage(
    actorId: string,
    rawThreadKey: string,
    messageId: string,
    text: string,
    actorRole?: OrgRole,
  ): Promise<ChatMessage> {
    const threadKey = canonicalThreadKey(rawThreadKey);
    await this.access.assertCanAccess(actorId, threadKey, actorRole);
    const trimmed = text.trim();
    if (!trimmed) throw new ConflictException('Message is empty');

    const existing = await this.repo.findById(messageId);
    if (!existing || existing.threadKey !== threadKey || existing.deletedAt) {
      throw new NotFoundException('That message is gone');
    }
    if (existing.fromId !== actorId) {
      throw new ForbiddenException('You can only edit your own messages');
    }

    const updated = await this.repo.update(messageId, {
      text: trimmed.slice(0, MAX_TEXT),
      editedAt: new Date().toISOString(),
    });
    if (!updated) throw new NotFoundException('That message is gone');
    this.bus.publish({ orgId: currentOrgId(), threadKey, kind: 'message', message: updated });
    return updated;
  }

  /**
   * Delete your own message — a tombstone, not a row removal. See `deletedAt`.
   */
  async deleteMessage(
    actorId: string,
    rawThreadKey: string,
    messageId: string,
    actorRole?: OrgRole,
  ): Promise<ChatMessage> {
    const threadKey = canonicalThreadKey(rawThreadKey);
    await this.access.assertCanAccess(actorId, threadKey, actorRole);

    const existing = await this.repo.findById(messageId);
    if (!existing || existing.threadKey !== threadKey) {
      throw new NotFoundException('That message is gone');
    }
    if (existing.fromId !== actorId) {
      throw new ForbiddenException('You can only delete your own messages');
    }
    if (existing.deletedAt) return existing;

    // The text goes; the row stays so cursors hold. Reactions on it go too —
    // they decorate something that no longer says anything.
    const updated = await this.repo.update(messageId, {
      text: '',
      deletedAt: new Date().toISOString(),
    });
    if (!updated) throw new NotFoundException('That message is gone');
    await this.repo.removeReactionsFor(threadKey, messageId);
    this.bus.publish({ orgId: currentOrgId(), threadKey, kind: 'message', message: updated });
    return updated;
  }

  /**
   * Erase one person's chat — messages and reactions together.
   *
   * Admin-only, and deliberately not wired into `removeUser`: that path only
   * deactivates an account today, and turning a reversible deactivation into an
   * irreversible delete is a retention decision, not a refactor.
   */
  async purgeChatForUser(userId: string): Promise<{ messages: number; reactions: number }> {
    if (!callerIsOrgStaff()) {
      throw new ForbiddenException("Only an admin can erase someone else's chat");
    }
    const removed = await this.repo.deleteAllForUser(userId);
    this.logger.log(
      `Chat erased for ${userId}: ${removed.messages} messages, ${removed.reactions} reactions`,
    );
    return removed;
  }

  /**
   * Add or remove one emoji on one message — the same call either way, because
   * that is what clicking a reaction pill means.
   *
   * The door is the message's THREAD: reacting is a write into a conversation,
   * so it is gated exactly as posting is. Without that, a signed device could
   * decorate messages in a channel it may not read, and the reaction tally
   * would leak that the message exists.
   */
  async react(
    actorId: string,
    rawThreadKey: string,
    messageId: string,
    rawEmoji: string,
    actorRole?: OrgRole,
  ): Promise<{ messageId: string; reactions: ReactionSummary[] }> {
    const threadKey = canonicalThreadKey(rawThreadKey);
    await this.access.assertCanAccess(actorId, threadKey, actorRole);

    const emoji = String(rawEmoji || '')
      .trim()
      .slice(0, MAX_EMOJI);
    if (!emoji) throw new ConflictException('No emoji given');

    const message = await this.repo.findById(messageId);
    // Checking the message belongs to THIS thread stops a valid key being used
    // to reach a message in another one.
    if (!message || message.threadKey !== threadKey) {
      throw new NotFoundException('That message is gone');
    }

    const id = reactionId(messageId, actorId, emoji);
    const existing = await this.repo.findReaction(threadKey, id);
    if (existing) await this.repo.removeReaction(threadKey, id);
    else {
      await this.repo.addReaction({
        id,
        threadKey,
        messageId,
        userId: actorId,
        emoji,
        createdAt: new Date().toISOString(),
      });
    }

    const after = await this.repo.reactionsForMessages(threadKey, [messageId]);
    const tally = new Map<string, ReactionSummary>();
    for (const r of after) {
      const cur = tally.get(r.emoji) ?? { emoji: r.emoji, count: 0, mine: false, userIds: [] };
      cur.count += 1;
      cur.userIds?.push(r.userId);
      if (r.userId === actorId) cur.mine = true;
      tally.set(r.emoji, cur);
    }
    const reactions = [...tally.values()];
    // Broadcast the counts only. `mine` is a per-reader fact and would be a lie
    // for everyone else on the thread.
    this.bus.publish({
      orgId: currentOrgId(),
      threadKey,
      kind: 'reaction',
      reaction: {
        messageId,
        reactions: reactions.map((r) => ({ emoji: r.emoji, count: r.count })),
      },
    });
    return { messageId, reactions };
  }

  // ── mutations ───────────────────────────────────────────────────────────

  /**
   * Send a DM. Delegates to {@link postToThread} so a DM and a channel post
   * take exactly one code path — the door resolves the pair rule either way.
   */
  send(actorId: string, peerId: string, text: string): Promise<ChatMessage> {
    return this.postToThread(actorId, threadKeyFor(actorId, peerId), text);
  }

  /**
   * Post to any thread by key, gated by the one door. A DM key resolves the
   * recipient so the pair inbox still sees it; a channel or session key carries
   * no recipient. `createdAt` is server-stamped — the client's clock never
   * decides ordering.
   */
  async postToThread(
    actorId: string,
    rawThreadKey: string,
    text: string,
    opts: { actorRole?: OrgRole; replyTo?: string } = {},
  ): Promise<ChatMessage> {
    // Canonicalize BEFORE the door and before any write: an unsorted DM key
    // would otherwise open a shadow conversation nothing else can read.
    const threadKey = canonicalThreadKey(rawThreadKey);
    await this.access.assertCanAccess(actorId, threadKey, opts.actorRole);
    const trimmed = text.trim();
    if (!trimmed) throw new ConflictException('Message is empty');
    const kind = threadKindOf(threadKey);
    const toId = kind === 'dm' ? dmPeerOf(threadKey, actorId) : null;
    const message = await this.repo.create({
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
    // One thread-header write per post — never one per member, which is what
    // makes a 500-person channel affordable.
    const now = message.createdAt;
    await this.repo.upsertThread({
      threadKey,
      threadKind: kind,
      lastMessageAt: now,
      lastMessageId: message.id,
      lastMessageFrom: actorId,
      preview: message.text.slice(0, PREVIEW_LENGTH),
      updatedAt: now,
    });
    // The author belongs to the thread; a DM's recipient does too, so it lands
    // in their inbox without them having touched it. A session thread's OWNER
    // is its recipient in the same sense — the conversation is about their
    // work, so it must not be invisible to exactly them.
    await this.ensureMembership(actorId, threadKey, kind, now);
    if (toId) await this.ensureMembership(toId, threadKey, kind, now);
    const session = kind === 'session' ? sessionThreadOf(threadKey) : null;
    if (session && session.ownerId !== actorId) {
      await this.ensureMembership(session.ownerId, threadKey, kind, now);
    }
    // Published AFTER both writes: a subscriber that reacts by re-reading the
    // thread must find the message already there. The org is captured here,
    // inside the request's scope — fan-out runs outside it and cannot ask.
    this.bus.publish({ orgId: currentOrgId(), threadKey, kind: 'message', message });
    if (session && session.ownerId !== actorId) {
      this.events.emit(CHAT_EVENTS.SESSION_REPLY, {
        orgId: currentOrgId(),
        threadKey,
        sessionId: session.sessionId,
        ownerId: session.ownerId,
        fromId: actorId,
        preview: message.text.slice(0, PREVIEW_LENGTH),
      } satisfies SessionReplyEvent);
    }
    // @ropeteam in a channel wakes the server-side agent. The event lives in
    // ropeteam.events so the listener never has to import chat (S13); keyless
    // deployments simply have no listener answer, and the asker's own device
    // fallback covers it.
    if (kind === 'channel' && ROPETEAM_MENTION_RE.test(message.text)) {
      this.events.emit(ROPETEAM_EVENTS.AGENT_ASKED, {
        orgId: currentOrgId(),
        threadKey,
        actorId,
        actorRole: opts.actorRole,
        question: message.text,
      } satisfies AgentAskedEvent);
    }
    return message;
  }
  /**
   * Someone is typing. Fanned out and forgotten — never written anywhere.
   *
   * It goes through the same door as a post, because "who is in this thread"
   * is exactly what a typing signal reveals: without the check it would be an
   * oracle telling you a channel exists and someone is active in it.
   */
  async typing(actorId: string, rawThreadKey: string, actorRole?: OrgRole): Promise<void> {
    const threadKey = canonicalThreadKey(rawThreadKey);
    await this.access.assertCanAccess(actorId, threadKey, actorRole);
    this.bus.publish({ orgId: currentOrgId(), threadKey, kind: 'typing', userId: actorId });
  }

  /**
   * Typing, entered from a socket rather than an HTTP request.
   *
   * A socket handler runs outside any request, so there is no ambient tenant to
   * read — the org comes from the handshake credential and is established here
   * explicitly. Everything past that point is the ordinary path, door included.
   */
  typingInOrg(
    orgId: string,
    actorId: string,
    threadKey: string,
    actorRole?: OrgRole,
  ): Promise<void> {
    return runInOrg({ orgId, userId: actorId, role: actorRole ?? ('member' as OrgRole) }, () =>
      this.typing(actorId, threadKey, actorRole),
    );
  }

  /**
   * Post as an agent — the system speaking in a channel it was asked to watch.
   *
   * NOT `postToThread` with a service account: the door answers "may this
   * PERSON see this thread", and an agent is not a person. Instead the caller
   * names the org and the thread, and this refuses anything but a CHANNEL in
   * that org — so an agent can never appear inside somebody's DM, and can never
   * be aimed at another tenant by passing a foreign key.
   *
   * There is no model call here and there cannot be one: every model call in
   * this product runs on the machine of whoever benefits from it. An agent post
   * carries something the server already computed.
   */
  async postAsAgent(
    orgId: string,
    threadKey: string,
    text: string,
    agent: string = ROPETEAM_AGENT,
  ): Promise<ChatMessage | null> {
    if (threadKindOf(threadKey) !== 'channel') {
      throw new ConflictException('An agent may only post in a channel');
    }
    const reserved = reservedChannelOf(threadKey);
    const project = projectChannelOf(threadKey);
    const teamId = teamIdFromChannelKey(threadKey);
    const orgOk = reserved
      ? reserved.orgId === orgId
      : project
        ? project.orgId === orgId
        : Boolean(teamId);
    if (!orgOk) {
      throw new ConflictException('That channel does not belong to this org');
    }
    const trimmed = text.trim();
    if (!trimmed) return null;

    return runInOrg({ orgId, userId: agent, role: 'member' as OrgRole }, async () => {
      const now = new Date().toISOString();
      const message = await this.repo.create({
        id: uuidv4(),
        threadKey,
        fromId: agent,
        toId: null,
        text: trimmed.slice(0, MAX_TEXT),
        createdAt: now,
        threadKind: 'channel',
        readAt: null,
        taskId: null,
      });
      await this.repo.upsertThread({
        threadKey,
        threadKind: 'channel',
        lastMessageAt: now,
        lastMessageId: message.id,
        lastMessageFrom: agent,
        preview: message.text.slice(0, PREVIEW_LENGTH),
        updatedAt: now,
      });
      // No membership for the agent: it is not a participant with an inbox.
      this.bus.publish({ orgId, threadKey, kind: 'message', message });
      return message;
    });
  }

  /**
   * DM as the agent — the system speaking privately to one member.
   *
   * The sibling of {@link postAsAgent} for a direct thread. A heads-up that
   * names one person (a collision, a possible unblock) reaches that person, not
   * only the room. Same shape as the channel path: a server-computed message,
   * never a model call, and no membership for the agent — it is not a
   * participant with an inbox. The recipient's membership IS ensured, so the
   * note lands in their thread list. The org is named explicitly because the
   * callers (event listeners) run outside any request scope.
   *
   * There is no per-person door here on purpose: the only callers are internal
   * heads-ups the work layer already gated (a collision post proves the room
   * may name both people; the matcher checks its own opt-outs), and the
   * recipient is always the person the note is FOR.
   */
  async dmAsAgent(
    orgId: string,
    recipientId: string,
    text: string,
    agent: string = ROPETEAM_AGENT,
  ): Promise<ChatMessage | null> {
    if (!recipientId || isAgentSender(recipientId)) return null;
    const trimmed = text.trim();
    if (!trimmed) return null;
    const threadKey = threadKeyFor(agent, recipientId);
    return runInOrg({ orgId, userId: agent, role: 'member' as OrgRole }, async () => {
      const now = new Date().toISOString();
      const message = await this.repo.create({
        id: uuidv4(),
        threadKey,
        fromId: agent,
        toId: recipientId,
        text: trimmed.slice(0, MAX_TEXT),
        createdAt: now,
        threadKind: 'dm',
        readAt: null,
        taskId: null,
      });
      await this.repo.upsertThread({
        threadKey,
        threadKind: 'dm',
        lastMessageAt: now,
        lastMessageId: message.id,
        lastMessageFrom: agent,
        preview: message.text.slice(0, PREVIEW_LENGTH),
        updatedAt: now,
      });
      await this.ensureMembership(recipientId, threadKey, 'dm', now);
      this.bus.publish({ orgId, threadKey, kind: 'message', message });
      return message;
    });
  }

  /**
   * An agent answer produced on a MEMBER's machine, posted back to the thread.
   *
   * The member's device did the model call — on their own subscription, in a
   * scratch directory, because there is no shared key and no server-side model
   * access. This method is only the door and the write.
   *
   * The door check is on the PERSON, not the agent: a device may only make the
   * agent speak in a thread that device's member can already see. Without it, a
   * signed device could aim the agent at any channel in its org and read the
   * reply — using the agent as a periscope into a channel it was refused.
   */
  async replyAsAgentFor(
    actorId: string,
    rawThreadKey: string,
    text: string,
    actorRole?: OrgRole,
  ): Promise<ChatMessage | null> {
    const threadKey = canonicalThreadKey(rawThreadKey);
    await this.access.assertCanAccess(actorId, threadKey, actorRole);
    return this.postAsAgent(currentOrgId(), threadKey, text);
  }

  private async ensureMembership(
    userId: string,
    threadKey: string,
    threadKind: ReturnType<typeof threadKindOf>,
    now: string,
  ): Promise<void> {
    const existing = await this.repo.findMembership(userId, threadKey);
    if (existing) return;
    await this.repo.upsertMembership({
      userId,
      threadKey,
      threadKind,
      readCursor: null,
      joinedAt: now,
    });
  }

  /**
   * My threads, newest first — a single-partition membership read joined to the
   * thread headers. No scan over the org's message corpus.
   */
  async inbox(actorId: string, actorRole?: OrgRole): Promise<ThreadInboxRow[]> {
    const memberships = await this.repo.listMemberships(actorId);
    if (!memberships.length) return [];
    const all = await this.repo.getThreads(memberships.map((m) => m.threadKey));
    const cursorByThread = new Map(memberships.map((m) => [m.threadKey, m.readCursor ?? null]));
    // A membership is a record of having been here, NOT a grant. Access is
    // re-checked per row against the live door, because nothing deletes a
    // membership when someone leaves a team or loses a role — without this, a
    // demoted manager would keep receiving previews of the managers channel.
    //
    // Checked CONCURRENTLY, not one after another: the checks are independent
    // reads of the same actor's teams and roles, and running them in series
    // made the inbox cost (threads x door-queries) of round-trip latency —
    // the dominant term in the poll that every open client repeats.
    const verdicts = await Promise.all(
      all.map((t) =>
        this.access.assertCanAccess(actorId, t.threadKey, actorRole).then(
          () => true,
          () => false, // no longer visible to this member — drop the row silently
        ),
      ),
    );
    const threads = all.filter((_, i) => verdicts[i]);
    return (
      threads
        .map((t) => {
          const cursor = cursorByThread.get(t.threadKey) ?? null;
          const lastCursor = cursorOf({ createdAt: t.lastMessageAt, id: t.lastMessageId });
          return {
            threadKey: t.threadKey,
            threadKind: t.threadKind,
            lastMessageAt: t.lastMessageAt,
            lastMessageFrom: t.lastMessageFrom,
            preview: t.preview,
            // Unread by INEQUALITY, not ordering. The header only ever advances
            // to the newest post, so "my cursor is not the newest" is exact —
            // whereas a `>` compare would tie-break on a random uuid and miss a
            // message that landed in the same millisecond as the one I read.
            // An agent tail never lights the dot — agent posts are quiet by
            // design (they also never chime), at the accepted cost that an
            // agent posting right after an unread human message mutes that
            // thread until the next human post.
            unread:
              t.lastMessageFrom !== actorId &&
              !isAgentSender(t.lastMessageFrom) &&
              cursor !== lastCursor,
            ...(threadKindOf(t.threadKey) === 'dm'
              ? { peerId: dmPeerOf(t.threadKey, actorId) ?? undefined }
              : {}),
          };
        })
        // Composite sort for the same reason cursors are composite: two threads
        // can share a millisecond, and an unstable order would shuffle the inbox
        // between reads.
        .sort((a, b) =>
          b.lastMessageAt === a.lastMessageAt
            ? b.threadKey.localeCompare(a.threadKey)
            : b.lastMessageAt.localeCompare(a.lastMessageAt),
        )
    );
  }

  /**
   * Everything I could open, whether or not it has messages yet: the channels
   * the door grants me, and the people I may DM. Without this the sidebar can
   * only show threads that already exist, so a new member sees an empty app and
   * has no way to start anything.
   */
  async directory(actorId: string, actorRole?: OrgRole): Promise<ChatDirectory> {
    const [channelDefs, rows, lastWork, teammateIds] = await Promise.all([
      this.access.listChannelsFor(actorId, actorRole),
      this.inbox(actorId, actorRole),
      this.access.lastWorkByMember(actorId, actorRole),
      this.teams.listTeammateIds(actorId),
    ]);
    const byKey = new Map(rows.map((r) => [r.threadKey, r]));

    const channels = channelDefs.map((c) => {
      const row = byKey.get(c.threadKey);
      return {
        threadKey: c.threadKey,
        name: c.name,
        unread: row?.unread ?? false,
        preview: row?.preview ?? '',
        lastMessageAt: row?.lastMessageAt ?? null,
        ...(c.lastWorkAt ? { lastWorkAt: c.lastWorkAt } : {}),
      };
    });
    // A project room you ever touched stays yours after the roster forgets
    // you — membership mutes on decay, never evicts. It only leaves the list
    // when BOTH its chat and its work have been quiet past the archive line.
    const listed = new Set(channels.map((c) => c.threadKey));
    const staff = callerIsOrgStaff(actorRole);
    for (const row of rows) {
      const project = projectChannelOf(row.threadKey);
      if (!project || listed.has(row.threadKey)) continue;
      const doc = await this.repo.findChannelProject(project.projectKey);
      // Work recency answers to the members THIS actor may see — same rule
      // as the derived rooms — and ships hour-quantized like every lastWorkAt.
      const newestWork = (doc?.members ?? [])
        .filter((m) => staff || m.memberId === actorId || teammateIds.has(m.memberId))
        .reduce((top, m) => (m.lastActiveAt > top ? m.lastActiveAt : top), '');
      const cutoff = Date.now() - ARCHIVE_AFTER_MS;
      const chatQuiet = !row.lastMessageAt || Date.parse(row.lastMessageAt) < cutoff;
      const workQuiet = !newestWork || Date.parse(newestWork) < cutoff;
      if (chatQuiet && workQuiet) continue;
      channels.push({
        threadKey: row.threadKey,
        name: doc?.name ?? project.projectKey,
        unread: row.unread ?? false,
        preview: row.preview ?? '',
        lastMessageAt: row.lastMessageAt ?? null,
        ...(newestWork ? { lastWorkAt: hourQuantized(newestWork) } : {}),
      });
      listed.add(row.threadKey);
    }

    // People I may message: my teammates, minus anyone hidden, minus me.
    const peerIds = [...teammateIds].filter((id) => id !== actorId);
    // ONE read for the whole roster. A point read per teammate made this the
    // single most expensive endpoint in the product — the directory poll ran
    // O(teammates) round trips every 30s, per member.
    const usersById = await this.users.findManyByIds(peerIds);
    const people = await Promise.all(
      peerIds.map(async (id) => {
        const user = usersById.get(id);
        // A removed member flips to 'pending', a deactivated one to
        // 'deactivated' — the roster hides both, so the DM list must too,
        // whatever the team staffing still says.
        if (!user || user.status === 'pending' || user.status === 'deactivated') return null;
        const key = threadKeyFor(actorId, id);
        const row = byKey.get(key);
        return {
          userId: id,
          name: user.name || user.email || 'Someone',
          threadKey: key,
          unread: row?.unread ?? false,
          preview: row?.preview ?? '',
          lastMessageAt: row?.lastMessageAt ?? null,
          ...(lastWork.get(id) ? { lastWorkAt: lastWork.get(id) } : {}),
          ...(user.avatarDataUrl ? { avatarUrl: user.avatarDataUrl } : {}),
        };
      }),
    );

    // Shared session threads keep whatever the inbox already knows about them.
    const sessions = rows.filter((r) => r.threadKind === 'session');

    // The agent DMs a member directly (a collision, a possible unblock). Those
    // threads have no roster person behind them, so surface each as its own DM
    // row — the clients already draw an agent id as the Ropeteam chip, so this
    // needs no client change.
    const agentDms = rows
      .filter((r) => r.threadKind === 'dm' && r.peerId && isAgentSender(r.peerId))
      .map((r) => ({
        userId: r.peerId as string,
        name: 'Ropeteam',
        threadKey: r.threadKey,
        unread: r.unread ?? false,
        preview: r.preview ?? '',
        lastMessageAt: r.lastMessageAt ?? null,
      }));

    // The reader themselves. They are absent from `people` by design, which
    // left both clients unable to draw their own avatar on their own messages.
    const self = await this.users.findByIdOrNull(actorId);
    const me = self
      ? {
          userId: actorId,
          name: self.name || self.email || 'You',
          ...(self.avatarDataUrl ? { avatarUrl: self.avatarDataUrl } : {}),
        }
      : undefined;

    return {
      channels,
      people: [...people.filter((p): p is NonNullable<typeof p> => p !== null), ...agentDms]
        // Most recent first, like every chat app: alphabetical buries the
        // conversation you are actually having under whoever is called Aarav.
        // Never-messaged people keep their alphabetical order at the bottom.
        .sort((a, b) => {
          if (a.lastMessageAt && b.lastMessageAt) {
            return b.lastMessageAt.localeCompare(a.lastMessageAt);
          }
          if (a.lastMessageAt) return -1;
          if (b.lastMessageAt) return 1;
          return a.name.localeCompare(b.name);
        }),
      sessions,
      ...(me ? { me } : {}),
    };
  }

  /**
   * A channel's members — avatar, name and org-role badge — resolved through
   * the same door and the same visibility scope as the directory's people
   * list. The door refuses first, so a non-member never learns the roster.
   */
  async members(actorId: string, rawThreadKey: string, actorRole?: OrgRole): Promise<ChatMember[]> {
    const threadKey = canonicalThreadKey(rawThreadKey);
    await this.access.assertCanAccess(actorId, threadKey, actorRole);
    const rows = await this.access.listChannelMemberIds(actorId, threadKey, actorRole);
    const usersById = await this.users.findManyByIds(rows.map((r) => r.userId));
    return rows
      .map(({ userId, role }): ChatMember | null => {
        const user = usersById.get(userId);
        // A removed member flips to 'pending', a deactivated one to
        // 'deactivated' — the roster hides both, so the panel must too.
        if (!user || user.status === 'pending' || user.status === 'deactivated') return null;
        return {
          userId,
          name: user.name || user.email || 'Someone',
          ...(user.avatarDataUrl ? { avatarUrl: user.avatarDataUrl } : {}),
          ...(role ? { role } : {}),
        };
      })
      .filter((m): m is ChatMember => m !== null)
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  /** Move my read cursor to the thread's newest message. */
  async markThreadRead(
    actorId: string,
    rawThreadKey: string,
    actorRole?: OrgRole,
  ): Promise<{ readCursor: string | null }> {
    const threadKey = canonicalThreadKey(rawThreadKey);
    await this.access.assertCanAccess(actorId, threadKey, actorRole);
    const [thread] = await this.repo.getThreads([threadKey]);
    const readCursor = thread
      ? cursorOf({ createdAt: thread.lastMessageAt, id: thread.lastMessageId })
      : null;
    const kind = threadKindOf(threadKey);
    const existing = await this.repo.findMembership(actorId, threadKey);
    await this.repo.upsertMembership({
      userId: actorId,
      threadKey,
      threadKind: kind,
      readCursor,
      joinedAt: existing?.joinedAt ?? new Date().toISOString(),
    });
    // Their other clients drop the unread dot the moment one of them reads.
    this.bus.publish({ orgId: currentOrgId(), threadKey, kind: 'read', userId: actorId });
    return { readCursor };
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
    // Promotion is gated by the THREAD, not by the DM participant fields —
    // those are null on channel and session posts, which would otherwise make
    // "add as task" unreachable for exactly the messages a manager reads most.
    await this.access.assertCanAccess(actorId, message.threadKey);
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
