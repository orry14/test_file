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
}

/** Same key for either direction — sorted pair. */
export const threadKeyFor = (a: string, b: string): string => [a, b].sort().join('|');

/**
 * Stable pagination cursor: created-at plus id. `createdAt` is fixed-width ISO,
 * so string order of `<createdAt>|<id>` equals `(createdAt, id)` tuple order —
 * which is why same-millisecond messages never collide or drop past a cursor.
 */
export const cursorOf = (msg: Pick<ChatMessage, 'createdAt' | 'id'>): string =>
  `${msg.createdAt}|${msg.id}`;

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

export const ORG_CHANNEL_KEY = 'channel:org';
export const MANAGERS_CHANNEL_KEY = 'channel:managers';

export const channelKeyForTeam = (teamId: string): string => `channel:${teamId}`;
export const sessionThreadKey = (sessionId: string): string => `session:${sessionId}`;

export const threadKindOf = (threadKey: string): ThreadKind => {
  if (threadKey.startsWith('channel:')) return 'channel';
  if (threadKey.startsWith('session:')) return 'session';
  return 'dm';
};

/** The team id behind `channel:<teamId>` — null for the reserved org/managers keys. */
export const teamIdFromChannelKey = (threadKey: string): string | null => {
  if (!threadKey.startsWith('channel:')) return null;
  const rest = threadKey.slice('channel:'.length);
  return rest === 'org' || rest === 'managers' ? null : rest;
};

export const sessionIdFromThreadKey = (threadKey: string): string | null =>
  threadKey.startsWith('session:') ? threadKey.slice('session:'.length) : null;

/** The other side of a DM pair key, or null when the actor isn't a participant. */
export const dmPeerOf = (threadKey: string, actorId: string): string | null => {
  const parts = threadKey.split('|');
  if (parts.length !== 2) return null;
  const [a, b] = parts;
  if (actorId === a) return b;
  if (actorId === b) return a;
  return null;
};
