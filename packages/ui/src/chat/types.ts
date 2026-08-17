import type {
  DevSnapshot,
  ProjectDoc,
  ProjectDocKind,
  SessionSummary,
  TranscriptTurn,
} from '@ropeteam/contracts';
/**
 * Chat wire types — shaped to the payloads both apps already receive (web
 * `chatApi`, desktop `window.tokenAPI.chat*`). Chat is not in
 * @ropeteam/contracts yet; when it lands there these should move.
 */

export interface ChatReactionTally {
  emoji: string;
  count: number;
}

export interface ChatReaction extends ChatReactionTally {
  /** True when one of the reactions is the READER's — per person, never shared. */
  mine: boolean;
  /** Who reacted, for a hover label. */
  userIds?: string[];
}

export type ChatThreadKind = 'dm' | 'channel' | 'session';

export interface ChatMessage {
  id: string;
  threadKey: string;
  fromId: string;
  /** The DM recipient. Absent on channel and session-thread messages. */
  toId?: string | null;
  text: string;
  createdAt: string;
  /** The message this replies to (Slack-style reply threads). */
  replyTo?: string | null;
  /** Read-side only: author identity for authors outside the reader's directory. */
  fromName?: string;
  fromAvatarUrl?: string;
  reactions?: ChatReaction[];
  replyCount?: number;
  lastReplyAt?: string | null;
  editedAt?: string | null;
  deletedAt?: string | null;
  threadKind?: ChatThreadKind;
  readAt?: string | null;
  taskId?: string | null;
}

export interface ChatChannelRow {
  threadKey: string;
  /** Hour-quantized newest work for a project room — the second sort tier. */
  lastWorkAt?: string | null;
  name: string;
  unread: boolean;
  preview: string;
  lastMessageAt: string | null;
}

export interface ChatPersonRow {
  userId: string;
  /** Hour-quantized newest work — the second sort tier. */
  lastWorkAt?: string | null;
  name: string;
  threadKey: string;
  unread: boolean;
  preview: string;
  lastMessageAt: string | null;
  avatarUrl?: string;
}

/** One row in a channel's member list — avatar, name and an org-role badge.
 *  Presence is NOT here: the page reads it from its live `online` set. */
export interface ChatMember {
  userId: string;
  name: string;
  avatarUrl?: string;
  /** Owner/Admin get a chip; a plain member renders none. */
  role?: 'owner' | 'admin' | 'member';
}

/** A shared-session thread row — the unified inbox row shape. */
export interface ChatSessionRow {
  threadKey: string;
  threadKind?: ChatThreadKind;
  lastMessageAt?: string | null;
  lastMessageFrom?: string;
  preview: string;
  unread?: boolean;
  peerId?: string;
}

export type ChatInboxRow = ChatSessionRow;

/** The reader. `people` excludes them by design, so their own avatar lives here. */
export interface ChatSelf {
  userId: string;
  name: string;
  avatarUrl?: string;
}

export interface ChatDirectory {
  channels: ChatChannelRow[];
  people: ChatPersonRow[];
  sessions: ChatSessionRow[];
  me?: ChatSelf;
}

/**
 * Why the directory could not be read. Each cause has a different answer for
 * the member; the adapter decides which one is true for its transport.
 */
export type ChatUnavailableKind = 'outdated' | 'not-connected' | 'unreachable';

export type ChatDirectoryResult = ChatDirectory | { unavailable: ChatUnavailableKind };

export interface ChatSubscribeHandlers {
  /** Fired on connect AND every reconnect — the page re-reads on it. */
  onReady?: () => void;
  /** The message rides along so the sidebar can patch itself without a fetch. */
  onMessage?: (threadKey: string, message?: ChatMessage) => void;
  onTyping?: (threadKey: string, userId: string) => void;
  onPresence?: (online: string[]) => void;
  /** Counts only — `mine` is per reader and the server cannot broadcast it. */
  onReaction?: (threadKey: string, messageId: string, reactions: ChatReactionTally[]) => void;
  /** Another of MY clients read this thread — drop its unread dot here too. */
  onRead?: (threadKey: string) => void;
  /** Card summaries changed for a project room — a pointer, never content
   *  and never a name: who worked is the visibility door's answer, on fetch. */
  onWork?: (threadKey: string, projectKey: string) => void;
}

/** One deep-search hit. Message hits open their thread; session hits are
 *  POINTERS — opening one walks the transcript door, which decrypts and logs. */
export interface SearchHit {
  kind: 'message' | 'session';
  rank?: number;
  threadKey?: string;
  messageId?: string;
  preview?: string;
  fromId?: string;
  createdAt?: string;
  memberId?: string;
  sessionId?: string;
  title?: string;
  project?: string;
  endedAt?: string;
}

/**
 * Everything ChatPage asks of the outside world. The page is presentational;
 * each app maps this onto its own transport (HTTP on web, IPC on desktop) and
 * keeps its socket singleton to itself — `subscribe` is a window onto it, the
 * connection's lifetime belongs to the app shell.
 *
 * Failures reject with an Error whose message is fit to show a member.
 */
export interface ChatDataSource {
  directory(): Promise<ChatDirectoryResult>;
  inbox?(): Promise<ChatInboxRow[]>;
  thread(threadKey: string, after?: string): Promise<ChatMessage[]>;
  post(threadKey: string, text: string, replyTo?: string): Promise<ChatMessage>;
  replies(threadKey: string, parentId: string): Promise<ChatMessage[]>;
  /** Toggle: the same call adds and removes. Resolves the message's new tally. */
  react(threadKey: string, messageId: string, emoji: string): Promise<ChatReaction[]>;
  edit(threadKey: string, messageId: string, text: string): Promise<ChatMessage>;
  /** A tombstone, not a row removal — resolves the deleted-marker message. */
  remove(threadKey: string, messageId: string): Promise<ChatMessage>;
  markRead(threadKey: string): void | Promise<unknown>;
  /** Tell the server I am typing. Fire-and-forget. */
  typing?(threadKey: string): void;
  promoteToTask?(
    messageId: string,
    body?: { ownerId?: string; title?: string; teamId?: string },
  ): Promise<{ message: ChatMessage; taskId: string }>;
  subscribe(handlers: ChatSubscribeHandlers): () => void;
  /** The DM peer's snapshot — powers the timeline cards and the top strip.
   *  Null when the viewer may not see them; the timeline degrades to chat. */
  getMember?(memberId: string): Promise<DevSnapshot | null>;
  /** A session's stored conversation (Tier 2) — null when none is stored. */
  getTranscript?(
    memberId: string,
    sessionId: string,
  ): Promise<{ turns: TranscriptTurn[]; omittedTurns: number } | null>;
  /** A project room's Work tab: every visible member's cards for it. */
  getProjectWork?(projectKey: string): Promise<ChatWorkItem[]>;
  /** A project room's Docs tab: the living PRD + decision log. Absent = no
   *  Docs tab (older adapter), so the tab simply hides. */
  getProjectDocs?(
    projectKey: string,
  ): Promise<{ prd: ProjectDoc | null; decisions: ProjectDoc | null }>;
  /** Ask for a regeneration. Resolves `kicked: false` when only a member's own
   *  device can produce one (no server key) — the panel says so honestly. */
  refreshProjectDoc?(
    projectKey: string,
    kind: ProjectDocKind,
  ): Promise<{ kicked: boolean } | void>;
  /** Mark a doc revision reviewed (or back to draft). */
  setDocReviewed?(
    projectKey: string,
    kind: ProjectDocKind,
    reviewed: boolean,
  ): Promise<ProjectDoc | null>;
  /** A channel's members, scoped to what the reader may see. Absent = no
   *  members panel (older adapter), so the header control simply hides. */
  getChannelMembers?(threadKey: string): Promise<ChatMember[]>;
  /** Deep search over chat + stored conversations. Absent = no search door. */
  search?(q: string): Promise<SearchHit[]>;
}

/** One card in a project room's work stream — Tier-1 fields, never money. */
export interface ChatWorkItem {
  ownerId: string;
  ownerName: string;
  session: SessionSummary;
}

/** Composite `<createdAt>|<id>` cursor — mirrors the server's `cursorOf`. */
/**
 * `session:<ownerId>:<sessionId>` — the owner rides in the key (mirrors the
 * server's builder) so the door needs no lookup and clients can build keys
 * from the cards they already hold.
 */
export const sessionThreadKeyFor = (ownerId: string, sessionId: string): string =>
  `session:${ownerId}:${sessionId}`;

/** parts → `channel:project:<orgId>:<projectKey>` — the builder for deep links
 *  (Projects rows, Workbench) into a project room; mirrors the server. */
export const projectChannelKeyFor = (orgId: string, projectKey: string): string =>
  `channel:project:${orgId}:${projectKey}`;

/** `channel:project:<orgId>:<projectKey>` → parts (mirrors the server). */
export const projectChannelOf = (
  threadKey: string,
): { orgId: string; projectKey: string } | null => {
  if (!threadKey.startsWith('channel:project:')) return null;
  const rest = threadKey.slice('channel:project:'.length);
  const cut = rest.indexOf(':');
  if (cut <= 0 || cut === rest.length - 1) return null;
  return { orgId: rest.slice(0, cut), projectKey: rest.slice(cut + 1) };
};

export const sessionThreadOf = (
  threadKey: string,
): { ownerId: string; sessionId: string } | null => {
  if (!threadKey.startsWith('session:')) return null;
  const rest = threadKey.slice('session:'.length);
  const cut = rest.indexOf(':');
  if (cut <= 0 || cut === rest.length - 1) return null;
  return { ownerId: rest.slice(0, cut), sessionId: rest.slice(cut + 1) };
};

export const chatCursorOf = (m: Pick<ChatMessage, 'createdAt' | 'id'>): string =>
  `${m.createdAt}|${m.id}`;
