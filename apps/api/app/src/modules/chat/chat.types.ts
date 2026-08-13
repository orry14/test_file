/**
 * One message in one thread. The store is shared across all three thread kinds
 * (DMs, channels, session threads); `threadKey` is the storage pk, so a whole
 * thread lives in one partition. `toId` is a DM-only convenience — the other
 * participant — and is absent for channels and session threads.
 */

export interface ChatMessage {
  id: string;
  /** The thread this belongs to — a pair key, `channel:*`, or `session:*`. */
  threadKey: string;
  fromId: string;
  /** The DM recipient. Absent for channel and session-thread messages. */
  toId?: string | null;
  text: string;
  createdAt: string;
  /** The message this one replies to (Slack-style reply threads). */
  replyTo?: string | null;
  /** Which kind of thread this is; derivable from `threadKey`, stored for reads. */
  threadKind?: ThreadKind;
  /** Set when the recipient marked the thread read at/after this message. */
  readAt?: string | null;
  /** Set when this message was converted into a task (source `chat`). */
  taskId?: string | null;
  /** Set when the author edited it. The clients show an "(edited)" marker. */
  editedAt?: string | null;
  /**
   * Set when the author deleted it. The ROW STAYS: the thread cursor is
   * `(createdAt, id)`, so removing a row mid-page would make a poller skip
   * whatever shared its millisecond. Text is cleared instead — a tombstone
   * costs one row and keeps every cursor honest.
   */
  deletedAt?: string | null;
  /** Read-side only: the author's name and photo, stamped on channel/session
   *  messages so a reader who doesn't share a team with the author can still
   *  draw them. Never stored. */
  fromName?: string;
  fromAvatarUrl?: string;
  /** Read-side only: never stored, computed per reader. */
  reactions?: ReactionSummary[];
  /** Read-side only: how many replies hang off this message, and when the last landed. */
  replyCount?: number;
  lastReplyAt?: string | null;
}

/**
 * One person's one emoji on one message.
 *
 * A row per (message, person, emoji) rather than an array on the message, and
 * the id is derived from those three so it cannot be anything else. Two people
 * reacting in the same instant would otherwise be a read-modify-write on the
 * same document and one of them would lose. Derived ids also make adding
 * idempotent — a double click is the same write twice — and removing a point
 * delete with nothing to read first.
 *
 * `threadKey` is denormalised so every reaction on a page of messages comes
 * back in ONE indexed query, the same partition the messages themselves use.
 */
export interface ChatReaction {
  id: string;
  threadKey: string;
  messageId: string;
  userId: string;
  emoji: string;
  createdAt: string;
}

/**
 * What a client renders: the emoji, how many, whether one is mine, and WHO.
 *
 * Slack shows the reactors' names on hover, and that is the right shape here
 * too — but note what it is and is not. Naming who reacted to THIS message is
 * information about the message. Counting how often a PERSON is reacted to is
 * a ranking of people, which this product refuses everywhere else. The ids go
 * out per message and are never summed across messages.
 */
export interface ReactionSummary {
  emoji: string;
  count: number;
  mine: boolean;
  /** Everyone who reacted with this emoji, for a hover label. Per message only. */
  userIds?: string[];
}

/**
 * Parts joined by U+001F (unit separator).
 *
 * NOT U+0000, which was the first choice and is the one thing that cannot be
 * used: Postgres refuses a NUL byte in a text column outright — `invalid byte
 * sequence for encoding "UTF8": 0x00` — so every reaction 500'd while the
 * in-memory tests passed happily, because a Map has no such constraint. U+001F
 * is a real control character that cannot occur in a uuid or an emoji, and
 * stores fine.
 */
export const reactionId = (messageId: string, userId: string, emoji: string): string =>
  [messageId, userId, emoji].join('\u001f');

/** Same key for either direction — sorted pair. */
export const threadKeyFor = (a: string, b: string): string => [a, b].sort().join('|');

/**
 * Stable pagination cursor: created-at plus id. `createdAt` is fixed-width ISO,
 * so string order of `<createdAt>|<id>` equals `(createdAt, id)` tuple order —
 * which is why same-millisecond messages never collide or drop past a cursor.
 */
export const cursorOf = (msg: Pick<ChatMessage, 'createdAt' | 'id'>): string =>
  `${msg.createdAt}|${msg.id}`;

/**
 * A thread's header — one doc per thread, pointing at its newest message.
 *
 * This is what makes the inbox bounded: posting updates ONE row (never one per
 * member, which would be 500 writes for a big channel), and a reader joins it
 * against their own membership rows to compute unread.
 */
export interface ChatThread {
  threadKey: string;
  threadKind: ThreadKind;
  lastMessageAt: string;
  lastMessageId: string;
  lastMessageFrom: string;
  /** Short preview so an inbox render needs no message reads at all. */
  preview: string;
  updatedAt: string;
}

/**
 * One user's membership of one thread, partitioned by user so "my threads" is a
 * single-partition read — replacing the unindexable `fromId OR toId` scan over
 * the org's whole chat corpus.
 */
export interface ChatThreadMember {
  userId: string;
  threadKey: string;
  threadKind: ThreadKind;
  /** Composite cursor of the newest message this user has read; null = none. */
  readCursor?: string | null;
  joinedAt: string;
}

/** Max characters of a message kept as the thread preview. */
export const PREVIEW_LENGTH = 140;

/** One row of the unified inbox — every thread kind, newest first. */
export interface ThreadInboxRow {
  threadKey: string;
  threadKind: ThreadKind;
  lastMessageAt: string;
  lastMessageFrom: string;
  preview: string;
  /** True when the newest message is past my read cursor and isn't mine. */
  unread: boolean;
  /** The other participant, for DM rows only. */
  peerId?: string;
}

/** A thread summary for the widget's conversation list. */
export interface ChatThreadSummary {
  threadKey: string;
  /** The OTHER participant. */
  peerId: string;
  lastMessage: ChatMessage;
  /** Messages from the peer the caller hasn't read yet. */
  unread: number;
}

/**
 * All three thread kinds share one message store; the key's prefix says which.
 * A pair key (`a|b`) is a DM, `channel:*` a channel, `session:*` a session
 * thread. User ids are never namespaced, so the prefixes can't collide.
 */
export type ThreadKind = 'dm' | 'channel' | 'session';

/**
 * Reserved channels are namespaced BY ORG.
 *
 * They used to be the global constants `channel:org` / `channel:managers` —
 * byte-identical in every tenant. Nothing leaked, because reads go through
 * PostgresBaseRepository and it injects `org_id = currentOrgId()`. But that
 * made the repository filter the ONLY thing separating one customer's #general
 * from another's: the door never compares orgs, and for #general it only checks
 * that the acting user exists — and USER is a GLOBAL doc type, so that resolves
 * for a user in ANY tenant. Any future path that trusts the door without an
 * org-scoped read (a push stream is exactly that) would cross tenants.
 *
 * Putting the org in the key means the key itself carries the tenant, so a
 * subscriber in org B cannot even name org A's channel.
 */
/**
 * Agents post as themselves, not as a person.
 *
 * A reserved sender id rather than a seeded user row: an agent must never be
 * assignable as a manager, invitable, or countable against a seat — all of
 * which a real user row would silently allow. It CAN be the far side of a DM:
 * the system speaks privately when a heads-up names one person (a collision, a
 * possible unblock), but only ever as the SENDER — it has no membership and no
 * inbox of its own. Clients recognise the prefix and render a chip instead of
 * looking the id up in the roster.
 */
export const AGENT_PREFIX = 'agent:';
export const ROPETEAM_AGENT = 'agent:ropeteam';
export const isAgentSender = (id: string): boolean => id.startsWith(AGENT_PREFIX);
/** What summons the agent — the same test the desktop fallback runs. */
export const ROPETEAM_MENTION_RE = /(^|\s)@ropeteam\b/i;

export const orgChannelKey = (orgId: string): string => `channel:${orgId}:org`;
export const managersChannelKey = (orgId: string): string => `channel:${orgId}:managers`;

/** `channel:<orgId>:<org|managers>` → its parts, or null when it is a team channel. */
export const reservedChannelOf = (
  threadKey: string,
): { orgId: string; kind: 'org' | 'managers' } | null => {
  if (!threadKey.startsWith('channel:')) return null;
  const rest = threadKey.slice('channel:'.length);
  const cut = rest.lastIndexOf(':');
  if (cut < 0) return null;
  const kind = rest.slice(cut + 1);
  if (kind !== 'org' && kind !== 'managers') return null;
  return { orgId: rest.slice(0, cut), kind };
};

export const channelKeyForTeam = (teamId: string): string => `channel:${teamId}`;

/**
 * `channel:project:<orgId>:<projectKey>` — the org rides in the key like the
 * reserved channels, and the project key names the canonical project entity.
 */
export const projectChannelKey = (orgId: string, projectKey: string): string =>
  `channel:project:${orgId}:${projectKey}`;

export const projectChannelOf = (
  threadKey: string,
): { orgId: string; projectKey: string } | null => {
  if (!threadKey.startsWith('channel:project:')) return null;
  const rest = threadKey.slice('channel:project:'.length);
  const cut = rest.indexOf(':');
  if (cut <= 0 || cut === rest.length - 1) return null;
  return { orgId: rest.slice(0, cut), projectKey: rest.slice(cut + 1) };
};

/** One member of a channel, as a client draws them — avatar, name and the
 *  org-role badge. Scoped on the read to what the reader may see. */
export interface ChatMember {
  userId: string;
  name: string;
  avatarUrl?: string;
  role?: 'owner' | 'admin' | 'member';
}

/** The slice of the canonical project entity the chat layer reads. */
export interface ChannelProject {
  key: string;
  name: string;
  members: { memberId: string; lastActiveAt: string }[];
  /** Old canonical keys a manifest rename left behind — rooms minted under
   *  one keep resolving. */
  aliases?: string[];
}
/**
 * `session:<ownerId>:<sessionId>` — the OWNER rides in the key, same as the
 * reserved channel keys carry their org. The door then needs no cross-module
 * lookup, and denial never depends on whether the session exists.
 */
export const sessionThreadKey = (ownerId: string, sessionId: string): string =>
  `session:${ownerId}:${sessionId}`;

/** The key's parts, or null for a malformed key (which every door refuses). */
export const sessionThreadOf = (
  threadKey: string,
): { ownerId: string; sessionId: string } | null => {
  if (!threadKey.startsWith('session:')) return null;
  const rest = threadKey.slice('session:'.length);
  const cut = rest.indexOf(':');
  if (cut <= 0 || cut === rest.length - 1) return null;
  return { ownerId: rest.slice(0, cut), sessionId: rest.slice(cut + 1) };
};

export const threadKindOf = (threadKey: string): ThreadKind => {
  if (threadKey.startsWith('channel:')) return 'channel';
  if (threadKey.startsWith('session:')) return 'session';
  return 'dm';
};

/** The team id behind `channel:<teamId>` — null for the reserved org/managers keys. */
export const teamIdFromChannelKey = (threadKey: string): string | null => {
  if (!threadKey.startsWith('channel:')) return null;
  if (reservedChannelOf(threadKey)) return null;
  if (projectChannelOf(threadKey)) return null;
  return threadKey.slice('channel:'.length);
};

export const sessionIdFromThreadKey = (threadKey: string): string | null =>
  sessionThreadOf(threadKey)?.sessionId ?? null;

/**
 * Canonical form of a thread key. A DM key must be the SORTED pair — an
 * unsorted `b|a` would open a second, parallel conversation that the widget
 * (which always builds `threadKeyFor`) could never see. Channel and session
 * keys are already canonical.
 */
export const canonicalThreadKey = (threadKey: string): string => {
  if (threadKindOf(threadKey) !== 'dm') return threadKey;
  const parts = threadKey.split('|');
  return parts.length === 2 ? threadKeyFor(parts[0], parts[1]) : threadKey;
};

/** The other side of a DM pair key, or null when the actor isn't a participant. */
export const dmPeerOf = (threadKey: string, actorId: string): string | null => {
  const parts = threadKey.split('|');
  if (parts.length !== 2) return null;
  const [a, b] = parts;
  if (actorId === a) return b;
  if (actorId === b) return a;
  return null;
};

/** One openable channel, with whatever thread state exists for it. */
export interface ChatChannelRow {
  threadKey: string;
  name: string;
  unread: boolean;
  preview: string;
  lastMessageAt: string | null;
}

/** One person I may DM, with their thread state if we have talked before. */
export interface ChatPersonRow {
  userId: string;
  name: string;
  threadKey: string;
  unread: boolean;
  preview: string;
  lastMessageAt: string | null;
  /** The member's own photo, or absent — the clients fall back to initials. */
  avatarUrl?: string;
}

/**
 * Everything the sidebar needs in one read: what I can open, not merely what
 * I have already used.
 */
/** Who the reader is. `people` deliberately excludes them — you cannot DM
 *  yourself — so without this the clients had no way to draw the reader's OWN
 *  avatar and fell back to the initial of the word "You". */
export interface ChatSelf {
  userId: string;
  name: string;
  avatarUrl?: string;
}

export interface ChatDirectory {
  channels: ChatChannelRow[];
  people: ChatPersonRow[];
  sessions: ThreadInboxRow[];
  me?: ChatSelf;
}
