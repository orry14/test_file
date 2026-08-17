/**
 * Chat — every thread on one substrate: team channels, DMs, and the threads of
 * sessions teammates have chosen to share. One implementation for both apps.
 *
 * The server owns visibility (one membership door) and ordering (server-stamped
 * timestamps, composite `<createdAt>|<id>` cursors), so this page only renders
 * and reacts. Delivery is the app's socket, surfaced through
 * `dataSource.subscribe`; the polls underneath are safety nets for a stream
 * that dies quietly.
 *
 * Presentational by contract: every read and write goes through ChatDataSource,
 * the active thread is controlled by the caller (route on web, nav state on
 * desktop), and app-only side effects (badges, chimes, agent answers) live in
 * the adapters, not here.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChatAvatar } from './avatar.js';
import { COMPOSE_EMOJI, withEmoji } from './emoji.js';
import {
  HashIcon,
  MessageSquareIcon,
  SearchIcon,
  SendIcon,
  SmilePlusIcon,
  TerminalIcon,
  UsersIcon,
  XIcon,
} from './icons.js';
import { activeMentionQuery, applyMention } from './mentions.js';
import { HoverActions, MessageMarks, MessageText } from './message.js';
import { stripInline } from './richtext.js';
import {
  chatCursorOf,
  type ChatDataSource,
  type ChatDirectory,
  type ChatMember,
  type ChatMessage,
  type ChatReactionTally,
  type ChatUnavailableKind,
  type SearchHit,
} from './types.js';
import { projectChannelOf, sessionThreadKeyFor, sessionThreadOf, type ChatWorkItem } from './types.js';
import { twoTierSort } from './sort.js';
import {
  groupSessionsByDay,
  PeerStrip,
  SessionCard,
  SessionDayRow,
  type ChatTranscript,
  type TimelineFilter,
} from './timeline.js';
import { DocsPanel } from './docs.js';
import type { DevSnapshot, SessionSummary } from '@ropeteam/contracts';

/** Safety net only — the stream is the delivery path. */
const STREAM_FALLBACK_MS = 60_000;
/** A typing bubble fades on its own; no "stopped" signal is trusted. */
const TYPING_TTL_MS = 4_000;
/** At most one typing ping per this interval, however fast someone types. */
const TYPING_PING_MS = 2_500;
/** The stream patches the sidebar now; this only catches a silent stream death. */
const DIRECTORY_POLL_MS = 300_000;

const EMPTY_DIRECTORY: ChatDirectory = { channels: [], people: [], sessions: [] };

// An agent is not on the roster and must never be looked up there — a miss
// would render its id, or worse, a stranger's name if ids ever collided.
const AGENT_PREFIX = 'agent:';

/** What to say when the directory could not be read — each cause has its own answer. */
const OFF_COPY: Record<ChatUnavailableKind, { title: string; sub: string; short: string }> = {
  outdated: {
    title: 'Update Ropeteam to use chat',
    sub: 'This version of the app was built before chat. Your team is already there — install the latest version and it will appear.',
    short: 'Update the app to use chat.',
  },
  'not-connected': {
    title: 'This app is not connected to your team yet',
    sub: 'Chat needs the app signed in and syncing. Once it is, your channels and teammates appear here.',
    short: 'Not connected to your team yet.',
  },
  unreachable: {
    title: 'Cannot reach chat right now',
    sub: 'Your channels and teammates will appear here as soon as the connection is back. Nothing you type now would reach anyone.',
    short: 'Cannot reach chat right now.',
  },
};

type DirState = 'loading' | 'ready' | ChatUnavailableKind;

const offCopy = (state: DirState) => (state === 'loading' || state === 'ready' ? null : OFF_COPY[state]);

function timeOf(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? ''
    : d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

// Full absolute stamp for the hover title — the per-message label only shows
// time, so this is where the exact date lives for anyone who needs it.
function stampOf(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString();
}

// Local calendar day, used to decide where a date divider goes. Keying on the
// local Y-M-D means a divider tracks the reader's midnight, not UTC's.
function dayKeyOf(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

function dayDividerLabel(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const now = new Date();
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (dayKeyOf(iso) === dayKeyOf(now.toISOString())) return 'Today';
  if (dayKeyOf(iso) === dayKeyOf(yesterday.toISOString())) return 'Yesterday';
  return d.toLocaleDateString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    ...(d.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
  });
}

function DateDivider({ label }: { label: string }) {
  return (
    <div className="my-3 flex items-center gap-3">
      <span className="h-px flex-1 bg-white/10" />
      <span className="text-[11px] font-medium uppercase tracking-wide text-text-muted">
        {label}
      </span>
      <span className="h-px flex-1 bg-white/10" />
    </div>
  );
}

// The edit box opens with the full message already in it, so it has to be
// sized on mount, not just while typing. Cap matches the CSS max-height.
function sizeEditBox(el: HTMLTextAreaElement | null): void {
  if (!el) return;
  el.style.height = 'auto';
  el.style.height = `${Math.min(el.scrollHeight, 128)}px`;
}

export interface ChatPageProps {
  dataSource: ChatDataSource;
  /** The open thread — route param on web, nav state on desktop. Empty falls to the first channel. */
  threadKey?: string;
  onThreadChange?: (threadKey: string) => void;
  /** The reader, from the shell — the directory's `me` also feeds this. */
  meId?: string;
  /** Extra name lookups for authors outside the DM directory (web's roster). */
  roster?: { id: string; name: string }[];
  /** Right inset on both composers, for a shell that floats something in that corner. */
  composerInsetRight?: number;
  /** Open a project room on a specific tab (a "Docs" deep link). Applied when
   *  the thread it targets becomes active; manual tab clicks still win after. */
  initialTab?: TimelineFilter;
}

export function ChatPage({
  dataSource,
  threadKey,
  onThreadChange,
  meId,
  roster,
  composerInsetRight,
  initialTab,
}: ChatPageProps): React.ReactElement {
  const ds = dataSource;
  const [dir, setDir] = useState<ChatDirectory>(EMPTY_DIRECTORY);
  const [dirState, setDirState] = useState<DirState>('loading');
  const [filter, setFilter] = useState('');
  // Deep hits for the same box that filters the lists — null while searching.
  const [deepHits, setDeepHits] = useState<SearchHit[] | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [draft, setDraft] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [typists, setTypists] = useState<Record<string, number>>({});
  const [online, setOnline] = useState<Set<string>>(new Set());
  // Which message's picker is open, whose replies are being read, and them.
  const [pickerFor, setPickerFor] = useState<string | null>(null);
  const [composeEmoji, setComposeEmoji] = useState(false);
  const [replyDraft, setReplyDraft] = useState('');
  const [threadLoading, setThreadLoading] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState('');
  const [threadParent, setThreadParent] = useState<ChatMessage | null>(null);
  const [replies, setReplies] = useState<ChatMessage[]>([]);
  const lastTypingPing = useRef(0);
  // The `@partial` being typed, or null when the picker should be closed.
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  // The work half of a DM: the peer's snapshot (cards + top strip), the
  // All·Chat·Work filter, which day groups are open, and fetched transcripts.
  const [peer, setPeer] = useState<DevSnapshot | null>(null);
  const [timelineFilter, setTimelineFilter] = useState<TimelineFilter>('all');
  const [openDays, setOpenDays] = useState<Set<string>>(new Set());
  const [transcripts, setTranscripts] = useState<Record<string, ChatTranscript | 'loading' | 'missing'>>({});
  const [projectWork, setProjectWork] = useState<ChatWorkItem[] | null>(null);
  const workPingRef = useRef<(() => void) | null>(null);
  // The channel members panel — its own right-side pane, mutually exclusive
  // with the reply thread (both occupy the same absolute column).
  const [membersOpen, setMembersOpen] = useState(false);
  const [members, setMembers] = useState<ChatMember[] | null>(null);

  // The default comes from the DIRECTORY, never a hardcoded key. Reserved
  // channels are namespaced per org (`channel:<orgId>:org`), so a constant here
  // would be a different tenant's channel — or nobody's.
  const active = threadKey || dir.channels[0]?.threadKey || '';

  // Mirrors for socket callbacks that must not act on stale state.
  const activeRef = useRef<string>('');
  const dirRef = useRef(dir);
  dirRef.current = dir;
  const meIdRef = useRef<string | undefined>(undefined);
  meIdRef.current = dir.me?.userId ?? meId;
  const myId = dir.me?.userId ?? meId;
  // Read through a ref so the socket effect does not resubscribe whenever a
  // thread opens.
  const threadParentRef = useRef<ChatMessage | null>(null);
  const dirReloadRef = useRef<(() => void) | null>(null);

  /**
   * Clear the dot NOW. It is fed by the directory, which only refreshes on its
   * timer — so opening a thread left the dot sitting there and it read as the
   * click not registering.
   */
  const markRead = useCallback(
    (key: string) => {
      try {
        void Promise.resolve(ds.markRead(key)).catch(() => {});
      } catch {
        /* marking read is best-effort */
      }
      setDir((prev) => ({
        ...prev,
        channels: prev.channels.map((c) => (c.threadKey === key ? { ...c, unread: false } : c)),
        people: prev.people.map((p) => (p.threadKey === key ? { ...p, unread: false } : p)),
      }));
    },
    [ds],
  );

  /**
   * The stream carries the message, so the sidebar patches itself instead of
   * re-fetching the whole directory (avatars and all) on every arrival. The
   * preview mirrors the server's cut. A thread the directory has no row for
   * yet still needs the full fetch.
   */
  const patchDirectory = useCallback((key: string, message: ChatMessage) => {
    // Edits and delete-tombstones are republished as 'message' but never move
    // the thread header server-side — they are not new activity, and treating
    // them as such flips read threads back to unread.
    if (message.editedAt || message.deletedAt) return;
    const cur = dirRef.current;
    const known =
      cur.channels.some((c) => c.threadKey === key) ||
      cur.people.some((p) => p.threadKey === key) ||
      cur.sessions.some((s) => s.threadKey === key);
    if (!known) {
      dirReloadRef.current?.();
      return;
    }
    const mine = !!meIdRef.current && message.fromId === meIdRef.current;
    // Agent posts never light the dot — quiet by design, matching the
    // server's own unread rule.
    const unread = !mine && !message.fromId.startsWith(AGENT_PREFIX) && key !== activeRef.current;
    const preview = (message.text || '').slice(0, 140);
    const at = message.createdAt;
    setDir((prev) => ({
      ...prev,
      channels: prev.channels.map((c) =>
        c.threadKey === key ? { ...c, unread, preview, lastMessageAt: at } : c,
      ),
      // Most recent first, mirroring the server's sort — the conversation you
      // are having floats up the moment the message lands.
      people: prev.people
        .map((p) => (p.threadKey === key ? { ...p, unread, preview, lastMessageAt: at } : p))
        .sort((a, b) => {
          if (a.lastMessageAt && b.lastMessageAt) return b.lastMessageAt.localeCompare(a.lastMessageAt);
          if (a.lastMessageAt) return -1;
          if (b.lastMessageAt) return 1;
          return a.name.localeCompare(b.name);
        }),
      // Session rows keep their unread flag: nothing clears it locally, so
      // setting it here would light a dot that never goes out.
      sessions: prev.sessions.map((s) =>
        s.threadKey === key ? { ...s, preview, lastMessageAt: at, lastMessageFrom: message.fromId } : s,
      ),
    }));
  }, []);

  // `people` excludes the reader — you cannot DM yourself — so their own photo
  // comes from `me`, which the directory carries for exactly this.
  const avatarOf = useCallback(
    (userId: string, msg?: ChatMessage): string | undefined => {
      if (dir.me && userId === dir.me.userId) return dir.me.avatarUrl;
      return dir.people.find((p) => p.userId === userId)?.avatarUrl ?? msg?.fromAvatarUrl;
    },
    [dir],
  );

  const nameOf = useCallback(
    (userId: string, msg?: ChatMessage): string => {
      if (userId.startsWith(AGENT_PREFIX)) return 'Ropeteam';
      if (myId && userId === myId) return 'You';
      return (
        roster?.find((m) => m.id === userId)?.name ??
        dir.people.find((p) => p.userId === userId)?.name ??
        msg?.fromName ??
        'Someone'
      );
    },
    [roster, dir.people, myId],
  );

  const applyTally = useCallback((messageId: string, tally: ChatReactionTally[]) => {
    const patch = (list: ChatMessage[]): ChatMessage[] =>
      list.map((m) =>
        m.id === messageId
          ? {
              ...m,
              // The broadcast cannot carry `mine`; keep what this client knew.
              reactions: tally.map((t) => ({
                ...t,
                mine: m.reactions?.find((r) => r.emoji === t.emoji)?.mine ?? false,
              })),
            }
          : m,
      );
    setMessages(patch);
    setReplies(patch);
  }, []);

  const toggleReaction = useCallback(
    async (messageId: string, emoji: string) => {
      setPickerFor(null);
      if (!active) return;
      try {
        const reactions = await ds.react(active, messageId, emoji);
        const put = (list: ChatMessage[]): ChatMessage[] =>
          list.map((m) => (m.id === messageId ? { ...m, reactions } : m));
        setMessages(put);
        setReplies(put);
      } catch (e: unknown) {
        // Swallowing this made a failed reaction indistinguishable from a dead
        // button, which is exactly how it was reported.
        setError(e instanceof Error ? e.message : 'That reaction did not stick.');
      }
    },
    [active, ds],
  );

  const sendReply = useCallback(async () => {
    const text = replyDraft.trim();
    if (!text || !active || !threadParent) return;
    try {
      const msg = await ds.post(active, text, threadParent.id);
      setReplies((prev) => (prev.some((m) => m.id === msg.id) ? prev : [...prev, msg]));
      // The count is the server's to know, but showing it move now beats
      // waiting a poll to learn what we just did.
      setMessages((prev) =>
        prev.map((m) => (m.id === threadParent.id ? { ...m, replyCount: (m.replyCount ?? 0) + 1 } : m)),
      );
      setReplyDraft('');
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'That reply did not send.');
    }
  }, [replyDraft, active, threadParent, ds]);

  const patchMessage = useCallback((updated: ChatMessage) => {
    const put = (list: ChatMessage[]): ChatMessage[] =>
      list.map((m) => (m.id === updated.id ? { ...m, ...updated } : m));
    setMessages(put);
    setReplies(put);
  }, []);

  const saveEdit = useCallback(async () => {
    const text = editDraft.trim();
    const id = editingId;
    if (!id || !text || !active) return;
    setEditingId(null);
    try {
      patchMessage(await ds.edit(active, id, text));
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'That edit did not save.');
    }
  }, [editDraft, editingId, active, patchMessage, ds]);

  const removeMessage = useCallback(
    async (id: string) => {
      if (!active) return;
      try {
        patchMessage(await ds.remove(active, id));
      } catch (e: unknown) {
        setError(e instanceof Error ? e.message : 'That message was not deleted.');
      }
    },
    [active, patchMessage, ds],
  );

  const openThread = useCallback(
    async (parent: ChatMessage) => {
      setThreadParent(parent);
      setMembersOpen(false);
      setReplies([]);
      if (!active) return;
      try {
        setReplies(await ds.replies(active, parent.id));
      } catch {
        setReplies([]);
      }
    },
    [active, ds],
  );

  // Directory — what I can OPEN, not just what already has messages. The
  // unavailable states replace content only until a read succeeds; a failing
  // refresh keeps the last good sidebar.
  useEffect(() => {
    let alive = true;
    const load = () => {
      Promise.resolve(ds.directory())
        .then((d) => {
          if (!alive || !d) return;
          if ('unavailable' in d) {
            setDirState(d.unavailable);
            return;
          }
          setDirState('ready');
          setDir({
            channels: d.channels ?? [],
            people: d.people ?? [],
            sessions: d.sessions ?? [],
            me: d.me,
          });
        })
        .catch(() => {
          if (alive) setDirState((s) => (s === 'ready' ? s : 'unreachable'));
        });
    };
    dirReloadRef.current = load;
    load();
    const id = setInterval(load, DIRECTORY_POLL_MS);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [ds]);

  useEffect(() => {
    activeRef.current = active;
  }, [active]);

  useEffect(() => {
    threadParentRef.current = threadParent;
  }, [threadParent]);

  // Clicking a person or channel is the start of typing to them.
  useEffect(() => {
    if (active) composerRef.current?.focus();
  }, [active]);

  // Open thread — fast tail poll using the composite cursor, so a message that
  // shares a millisecond with the cursor is neither missed nor duplicated.
  useEffect(() => {
    if (!active) return undefined;
    let alive = true;
    let cursor: string | undefined;
    setMessages([]);
    setError(null);

    // A draft belongs to the thread it was typed in. Carrying it across a
    // switch is how a private sentence gets posted to #general.
    setDraft('');

    setThreadLoading(true);
    let timer: ReturnType<typeof setInterval> | undefined;
    const tail = (first: boolean) => {
      Promise.resolve(ds.thread(active, first ? undefined : cursor))
        .then((rows) => {
          if (first) setThreadLoading(false);
          if (!alive || !Array.isArray(rows) || rows.length === 0) return;
          cursor = chatCursorOf(rows[rows.length - 1]);
          // Keep the server cursor moving while the thread is on screen, or
          // the row you are reading stays marked unread in your own inbox.
          if (!first) markRead(active);
          setMessages((prev) => {
            const seen = new Set(prev.map((m) => m.id));
            // Sort on every merge: a poll can resolve after a local send and
            // carry an OLDER message, which appended blind reads backwards.
            return [...prev, ...rows.filter((m) => !seen.has(m.id))].sort((a, b) =>
              a.createdAt === b.createdAt
                ? a.id.localeCompare(b.id)
                : a.createdAt.localeCompare(b.createdAt),
            );
          });
        })
        .catch((e: unknown) => {
          if (!alive) return;
          // The door refused (or the thread is gone). Stop polling — retrying a
          // 403 every minute for a whole workday helps nobody.
          if (timer) clearInterval(timer);
          if (first) {
            setThreadLoading(false);
            setError(e instanceof Error ? e.message : 'Cannot open that thread.');
          }
        });
    };

    tail(true);
    markRead(active);

    // Live, not polled. The stream says WHEN to read; the cursor read above is
    // still what actually fetches, so a dropped frame costs nothing — the next
    // event or reconnect picks it up. The slow interval underneath is a safety
    // net for a stream that dies without telling us, not the delivery path.
    const unsubscribe = ds.subscribe({
      onWork: (threadKey) => {
        if (threadKey === activeRef.current) workPingRef.current?.();
      },
      // Reconnect means missed events — re-read the thread AND the sidebar.
      onReady: () => {
        tail(false);
        dirReloadRef.current?.();
      },
      onMessage: (key, message) => {
        if (key === activeRef.current) tail(false);
        // The event carries the message, so unread dots, previews and
        // timestamps patch in place — the full directory fetch is only for
        // older servers that send the key alone.
        if (message) patchDirectory(key, message);
        else dirReloadRef.current?.();
        // A reply lands in the pane, not the main list, so the tail above will
        // not surface it. Re-read the open thread.
        const parent = threadParentRef.current;
        if (parent && key === activeRef.current) {
          Promise.resolve(ds.replies(key, parent.id))
            .then((rows) => {
              if (Array.isArray(rows)) setReplies(rows);
            })
            .catch(() => {});
        }
      },
      // I read it somewhere else (other client, other machine) — drop the dot.
      onRead: (key) => {
        setDir((prev) => ({
          ...prev,
          channels: prev.channels.map((c) => (c.threadKey === key ? { ...c, unread: false } : c)),
          people: prev.people.map((p) => (p.threadKey === key ? { ...p, unread: false } : p)),
        }));
      },
      onTyping: (key, userId) => {
        if (key !== activeRef.current) return;
        setTypists((prev) => ({ ...prev, [userId]: Date.now() }));
      },
      onPresence: (ids) => setOnline(new Set(ids)),
      onReaction: (key, messageId, tally) => {
        if (key === activeRef.current && messageId) applyTally(messageId, tally);
      },
    });
    timer = setInterval(() => tail(false), STREAM_FALLBACK_MS);
    return () => {
      alive = false;
      if (timer) clearInterval(timer);
      // Unsubscribe, never close: the connection belongs to the app. Closing
      // it here is what made presence mean "is on the Chat page".
      unsubscribe();
    };
  }, [active, ds, markRead, patchDirectory, applyTally]);

  // A typing bubble is only true for a moment; expire it rather than trust a
  // "stopped typing" signal that may never arrive (closed tab, dropped stream).
  useEffect(() => {
    const id = setInterval(() => {
      setTypists((prev) => {
        const cutoff = Date.now() - TYPING_TTL_MS;
        const next = Object.fromEntries(Object.entries(prev).filter(([, at]) => at > cutoff));
        return Object.keys(next).length === Object.keys(prev).length ? prev : next;
      });
    }, 1_000);
    return () => clearInterval(id);
  }, []);


  const send = useCallback(async () => {
    const text = draft.trim();
    if (!text || sending) return;
    setSending(true);
    const sentTo = active;
    try {
      const msg = await ds.post(sentTo, text);
      // The thread may have changed while the POST was in flight; dropping the
      // echo is right, because the tail poll will deliver it in its own thread.
      if (activeRef.current !== sentTo) return;
      setMessages((prev) => (prev.some((m) => m.id === msg.id) ? prev : [...prev, msg]));
      setDraft('');
      setError(null);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'That message did not send.');
    } finally {
      setSending(false);
    }
  }, [draft, active, sending, ds]);

  const q = filter.trim().toLowerCase();
  const channels = useMemo(
    () => twoTierSort(dir.channels.filter((c) => !q || c.name.toLowerCase().includes(q))),
    [dir.channels, q],
  );
  const people = useMemo(
    () => twoTierSort(dir.people.filter((p) => !q || p.name.toLowerCase().includes(q))),
    [dir.people, q],
  );

  const mentionable = useMemo(() => {
    if (mentionQuery === null) return [];
    const mq = mentionQuery.toLowerCase();
    return dir.people.filter((p) => !mq || p.name.toLowerCase().includes(mq)).slice(0, 6);
  }, [dir.people, mentionQuery]);

  const pickMention = useCallback(
    (name: string, userId: string) => {
      const el = composerRef.current;
      const caret = el?.selectionStart ?? draft.length;
      const next = applyMention(draft, caret, name, userId);
      setDraft(next.text);
      setMentionQuery(null);
      requestAnimationFrame(() => {
        el?.focus();
        el?.setSelectionRange(next.caret, next.caret);
      });
    },
    [draft],
  );

  const activePerson = useMemo(
    () => dir.people.find((p) => p.threadKey === active) ?? null,
    [dir, active],
  );

  // The peer's snapshot behind a DM — cards and the strip. 60s poll while
  // visible (the heartbeat cadence ceiling), silent null when the snapshot
  // door refuses someone the DM door allowed (staff DMs) — chat still works.
  useEffect(() => {
    setPeer(null);
    setTimelineFilter('all');
    setOpenDays(new Set());
    setTranscripts({});
    const peerId = activePerson?.userId;
    if (!peerId || !ds.getMember) return;
    let dead = false;
    const load = () => {
      if (document.visibilityState !== 'visible') return;
      ds.getMember!(peerId)
        .then((m) => {
          if (!dead) setPeer(m);
        })
        .catch(() => {
          if (!dead) setPeer(null);
        });
    };
    load();
    const t = setInterval(load, 60_000);
    document.addEventListener('visibilitychange', load);
    return () => {
      dead = true;
      clearInterval(t);
      document.removeEventListener('visibilitychange', load);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activePerson?.userId]);

  // Cards and messages, one stream: day groups sort among the messages by
  // their newest activity. Cards are rendered data — they never unread a
  // thread and never chime, whatever the server's row flags say.
  const activeProject = useMemo(() => projectChannelOf(active), [active]);

  // A deep link lands on its tab; every other thread change resets to 'all'
  // (the DM effect above only covers person threads). Manual clicks after
  // arrival still win — this only runs when the thread or the link changes.
  useEffect(() => {
    if (initialTab && projectChannelOf(active)) setTimelineFilter(initialTab);
    else if (!projectChannelOf(active)) setTimelineFilter('all');
  }, [active, initialTab]);

  // A channel is any row in the directory's channels — reserved (org/managers),
  // team, or project. This is how the header knows to offer the members button.
  const activeChannel = useMemo(
    () => dir.channels.find((c) => c.threadKey === active) ?? null,
    [dir.channels, active],
  );

  const workOwner = useMemo(() => {
    const m = new Map<string, ChatWorkItem>();
    for (const w of projectWork ?? []) m.set(w.session.sessionId, w);
    return m;
  }, [projectWork]);

  const dayGroups = useMemo(() => {
    if (timelineFilter === 'chat') return [];
    if (activePerson && peer) return groupSessionsByDay(peer.sessions ?? []);
    if (activeProject && projectWork) return groupSessionsByDay(projectWork.map((w) => w.session));
    return [];
  }, [activePerson, peer, activeProject, projectWork, timelineFilter]);
  const timeline = useMemo(() => {
    const hideMsgs = timelineFilter === 'work' && (activePerson || activeProject);
    const msgs = hideMsgs
      ? []
      : messages.filter((m) => !m.replyTo).map((m) => ({ kind: 'msg' as const, ts: m.createdAt, m }));
    const groups = dayGroups.map((g) => ({ kind: 'day' as const, ts: g.ts, g }));
    return [...msgs, ...groups].sort((a, b) => a.ts.localeCompare(b.ts));
  }, [messages, dayGroups, timelineFilter, activePerson, activeProject]);

  const ownerOf = (session: SessionSummary): string | undefined =>
    activePerson?.userId ?? workOwner.get(session.sessionId)?.ownerId;

  const expandTranscript = (session: SessionSummary) => {
    const peerId = ownerOf(session);
    if (!peerId || !ds.getTranscript) return;
    setTranscripts((t) => ({ ...t, [session.sessionId]: 'loading' }));
    ds.getTranscript(peerId, session.sessionId)
      .then((res) =>
        setTranscripts((t) => ({ ...t, [session.sessionId]: res ?? 'missing' })),
      )
      .catch(() => setTranscripts((t) => ({ ...t, [session.sessionId]: 'missing' })));
  };

  const replyToSession = (session: SessionSummary) => {
    const peerId = ownerOf(session);
    if (peerId) select(sessionThreadKeyFor(peerId, session.sessionId));
  };

  const activeSession = useMemo(() => sessionThreadOf(active), [active]);

  // A project room's Work tab: every visible member's cards for the project,
  // on the same visible-gated 60s cadence as the DM strip, refreshed early
  // when a 'work' ping names this room.
  useEffect(() => {
    setProjectWork(null);
    const key = activeProject?.projectKey;
    if (!key || !ds.getProjectWork) return;
    let dead = false;
    const load = () => {
      if (document.visibilityState !== 'visible') return;
      ds.getProjectWork!(key)
        .then((items) => {
          if (!dead) setProjectWork(items);
        })
        .catch(() => {
          if (!dead) setProjectWork(null);
        });
    };
    load();
    const t = setInterval(load, 60_000);
    const onPing = () => load();
    workPingRef.current = onPing;
    document.addEventListener('visibilitychange', load);
    return () => {
      dead = true;
      clearInterval(t);
      workPingRef.current = null;
      document.removeEventListener('visibilitychange', load);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeProject?.projectKey]);

  // A channel's members, fetched when the channel changes. Reset closes the
  // panel and drops the previous channel's roster — neither is cleared on a
  // plain thread switch, so a stale list would linger otherwise.
  useEffect(() => {
    setMembers(null);
    setMembersOpen(false);
    const key = activeChannel?.threadKey;
    if (!key || !ds.getChannelMembers) return;
    let dead = false;
    ds.getChannelMembers(key)
      .then((rows) => {
        if (!dead) setMembers(Array.isArray(rows) ? rows : []);
      })
      .catch(() => {
        if (!dead) setMembers([]);
      });
    return () => {
      dead = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeChannel?.threadKey]);

  // Pinned-to-bottom follows the reader, not the data: a card group resolving
  // mid-scroll must not yank the view, but a reader at the bottom stays there
  // whatever kind of row arrives.
  const atBottomRef = useRef(true);
  useEffect(() => {
    // scrollTop on the list itself — scrollIntoView also scrolls every
    // scrollable ancestor, which yanks the page under the reader.
    const el = listRef.current;
    if (el && atBottomRef.current) el.scrollTop = el.scrollHeight;
  }, [timeline.length, messages.length]);

  useEffect(() => {
    // The sidebar box filters the lists instantly; past two characters it
    // ALSO asks the server for deep hits, debounced so typing costs nothing.
    const q = filter.trim();
    if (!ds.search || q.length < 2) {
      setDeepHits(null);
      return;
    }
    let dead = false;
    setDeepHits(null);
    const t = setTimeout(() => {
      ds
        .search!(q)
        .then((hits) => {
          if (!dead) setDeepHits(hits);
        })
        .catch(() => {
          if (!dead) setDeepHits([]);
        });
    }, 300);
    return () => {
      dead = true;
      clearTimeout(t);
    };
  }, [filter, ds]);


  const activeLabel = useMemo(() => {
    const ch = dir.channels.find((c) => c.threadKey === active);
    if (ch) return `# ${ch.name}`;
    const person = dir.people.find((p) => p.threadKey === active);
    if (person) return person.name;
    if (active.startsWith('session:')) return 'Shared session';
    return 'Chat';
  }, [dir, active]);

  const off = offCopy(dirState);
  const select = (key: string) => onThreadChange?.(key);

  const composeInset = composerInsetRight ? { paddingRight: composerInsetRight } : undefined;

  return (
    <div className="rt-chat grid h-full min-h-0 flex-1 overflow-hidden max-lg:grid-rows-[minmax(160px,34vh)_minmax(0,1fr)] lg:grid-cols-[232px_1fr]">
      <aside className="flex min-h-0 flex-col gap-1 overflow-y-auto border-b border-white/10 bg-white/[0.03] p-3 lg:border-b-0 lg:border-r">
        <label className="mb-2 flex items-center gap-2 rounded-lg border border-white/10 px-2 py-1.5">
          <SearchIcon size={13} className="shrink-0 opacity-60" />
          <input
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="Find a channel or person"
            className="min-w-0 flex-1 bg-transparent text-xs text-text-primary outline-none"
          />
        </label>

        <p className="px-2 pb-1 pt-2 text-[10px] font-semibold uppercase tracking-wide text-text-muted">Channels</p>
        {dirState === 'loading' ? <p className="px-2 text-xs text-text-muted">Loading…</p> : null}
        {off ? <p className="px-2 text-xs text-text-muted">{off.short}</p> : null}
        {dirState === 'ready' && channels.length === 0 ? (
          <p className="px-2 text-xs text-text-muted">No channels</p>
        ) : null}
        {channels.map((c) => (
          <button
            key={c.threadKey}
            type="button"
            onClick={() => select(c.threadKey)}
            className={
              'flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left transition ' +
              (c.threadKey === active ? 'bg-white/10' : 'hover:bg-white/5')
            }
          >
            <HashIcon size={14} className="shrink-0 opacity-60" />
            <span className="min-w-0 flex-1">
              <span
                className={
                  'block truncate text-sm text-text-primary' + (c.unread ? ' font-semibold' : '')
                }
              >
                {c.name}
              </span>
              {c.preview ? <span className="block truncate text-[11px] text-text-muted">{stripInline(c.preview)}</span> : null}
            </span>
            {c.unread ? <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-primary" /> : null}
          </button>
        ))}

        <p className="px-2 pb-1 pt-4 text-[10px] font-semibold uppercase tracking-wide text-text-muted">Direct messages</p>
        {dirState === 'ready' && people.length === 0 ? (
          <p className="px-2 text-xs text-text-muted">No teammates yet</p>
        ) : null}
        {people.map((p) => (
          <button
            key={p.threadKey}
            type="button"
            onClick={() => select(p.threadKey)}
            className={
              'flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left transition ' +
              (p.threadKey === active ? 'bg-white/10' : 'hover:bg-white/5')
            }
          >
            <span className="relative inline-flex shrink-0">
              <ChatAvatar name={p.name} avatarUrl={p.avatarUrl} size={20} />
              {online.has(p.userId) ? <span className="absolute -bottom-0.5 -right-0.5 h-2 w-2 rounded-full border border-background bg-emerald-500" title="Online now" /> : null}
            </span>
            <span className="min-w-0 flex-1">
              <span
                className={
                  'block truncate text-sm text-text-primary' + (p.unread ? ' font-semibold' : '')
                }
              >
                {p.name}
              </span>
              {p.preview ? <span className="block truncate text-[11px] text-text-muted">{stripInline(p.preview)}</span> : null}
            </span>
            {p.unread ? <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-primary" /> : null}
          </button>
        ))}

        {dir.sessions.length > 0 ? (
          <>
            <p className="px-2 pb-1 pt-4 text-[10px] font-semibold uppercase tracking-wide text-text-muted">Shared sessions</p>
            {dir.sessions.map((sn) => (
              <button
                key={sn.threadKey}
                type="button"
                onClick={() => select(sn.threadKey)}
                className={
                  'flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left transition ' +
                  (sn.threadKey === active ? 'bg-white/10' : 'hover:bg-white/5')
                }
              >
                <TerminalIcon size={14} className="shrink-0 opacity-60" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm text-text-primary">Shared session</span>
                  <span className="block truncate text-[11px] text-text-muted">{stripInline(sn.preview)}</span>
                </span>
              </button>
            ))}
          </>
        ) : null}

        {ds.search && filter.trim().length >= 2 ? (
          <>
            <p className="px-2 pb-1 pt-4 text-[10px] font-semibold uppercase tracking-wide text-text-muted">In conversations</p>
            {deepHits === null ? (
              <p className="px-2 text-xs text-text-muted">Searching…</p>
            ) : deepHits.length === 0 ? (
              <p className="px-2 text-xs text-text-muted">No matches</p>
            ) : (
              deepHits.map((h) =>
                h.kind === 'message' && h.threadKey ? (
                  <button
                    key={`m:${h.messageId}`}
                    type="button"
                    onClick={() => select(h.threadKey!)}
                    className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left transition hover:bg-white/5"
                  >
                    <MessageSquareIcon size={13} className="shrink-0 opacity-60" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[12px] text-text-primary">{stripInline(h.preview)}</span>
                      {h.createdAt ? (
                        <span className="block truncate text-[10.5px] text-text-muted">{h.createdAt.slice(0, 10)}</span>
                      ) : null}
                    </span>
                  </button>
                ) : h.kind === 'session' && h.memberId && h.sessionId ? (
                  // A pointer: opening it walks the transcript door on the
                  // session's own thread, where the expand lives.
                  <button
                    key={`s:${h.sessionId}`}
                    type="button"
                    onClick={() => select(`session:${h.memberId}:${h.sessionId}`)}
                    className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left transition hover:bg-white/5"
                  >
                    <TerminalIcon size={13} className="shrink-0 opacity-60" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[12px] text-text-primary">{h.title || 'Session'}</span>
                      <span className="block truncate text-[10.5px] text-text-muted">
                        {[h.project, h.endedAt?.slice(0, 10)].filter(Boolean).join(' · ')}
                      </span>
                    </span>
                  </button>
                ) : null,
              )
            )}
          </>
        ) : null}
      </aside>

      <section className="relative flex min-h-0 min-w-0 flex-col">
        <header className="border-b border-white/10 px-5 py-3">
          {activePerson ? (
            <span className="flex min-w-0 items-center gap-2">
              <span className="relative inline-flex shrink-0">
                <ChatAvatar name={activePerson.name} avatarUrl={activePerson.avatarUrl} size={22} />
                {!peer && online.has(activePerson.userId) ? <span className="absolute -bottom-0.5 -right-0.5 h-2 w-2 rounded-full border border-background bg-emerald-500" /> : null}
              </span>
              <p className="truncate text-sm text-text-primary">{activeLabel}</p>
              {/* One presence vocabulary per surface: when the strip renders,
                  ITS DevStatus dot speaks and the socket dot stays silent —
                  two greens with two meanings an inch apart read as a bug. */}
              {!peer && online.has(activePerson.userId) ? (
                <span className="shrink-0 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-semibold text-emerald-500">
                  Online
                </span>
              ) : null}
            </span>
          ) : activeChannel && ds.getChannelMembers ? (
            <span className="flex min-w-0 items-center justify-between gap-2">
              <p className="truncate text-sm text-text-primary">{activeLabel}</p>
              <button
                type="button"
                onClick={() => {
                  setMembersOpen((v) => !v);
                  // The two right panes share one column — opening members
                  // closes the reply thread.
                  setThreadParent(null);
                }}
                title="Members"
                aria-pressed={membersOpen}
                className={
                  'flex shrink-0 items-center gap-1.5 rounded-full border border-white/10 px-2.5 py-0.5 text-[11px] font-semibold transition ' +
                  (membersOpen
                    ? 'bg-white/10 text-text-primary'
                    : 'text-text-secondary hover:text-text-primary')
                }
              >
                <UsersIcon size={13} />
                {members ? members.length : '—'}
              </button>
            </span>
          ) : (
            <p className="text-sm text-text-primary">{activeLabel}</p>
          )}
        </header>
        {(activePerson && ds.getMember) || (activeProject && ds.getProjectWork) ? (
          <div className="flex items-center gap-1 border-b border-white/10 px-5 py-1.5">
            {([
              'all',
              'chat',
              'work',
              // Docs are a project artifact — a DM timeline has none.
              ...(activeProject && ds.getProjectDocs ? (['docs'] as const) : []),
            ] as const).map((f) => (
              <button
                key={f}
                type="button"
                onClick={() => setTimelineFilter(f)}
                className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold capitalize ${
                  timelineFilter === f
                    ? 'bg-white/10 text-text-primary'
                    : 'text-text-secondary hover:text-text-primary'
                }`}
              >
                {f}
              </button>
            ))}
          </div>
        ) : null}
        {activePerson && peer ? <PeerStrip peer={peer} /> : null}
        {activeSession ? (
          <div className="flex items-center gap-2 border-b border-white/10 bg-white/[0.02] px-5 py-1.5">
            <span className="text-[12px] text-text-secondary">
              A thread about one session — replies reach its owner, quietly.
            </span>
            {myId && activeSession.ownerId !== myId ? (
              <button
                type="button"
                className="ml-auto text-[11px] font-semibold text-primary hover:opacity-80"
                onClick={() => select([myId, activeSession.ownerId].sort().join('|'))}
              >
                Back to the conversation
              </button>
            ) : null}
          </div>
        ) : null}

        <div
          ref={listRef}
          className="min-h-0 flex-1 overflow-y-auto px-5 py-4"
          onScroll={(e) => {
            const el = e.currentTarget;
            atBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
          }}
        >
          {off ? (
            <div className="py-7">
              <p className="mb-1 text-[17px] font-[650] text-text-primary">{off.title}</p>
              <p className="max-w-[46ch] text-[13px] text-text-primary opacity-60">{off.sub}</p>
            </div>
          ) : null}
          {timelineFilter === 'docs' && activeProject && ds.getProjectDocs ? (
            <DocsPanel projectKey={activeProject.projectKey} ds={ds} />
          ) : (
            <>
          {threadLoading && messages.length === 0 ? (
            <p className="n-p2 text-text-secondary">Loading…</p>
          ) : null}
          {!threadLoading && dirState === 'ready' && messages.length === 0 && !error ? (
            <p className="n-p2 text-text-secondary">Nothing here yet — say the first thing.</p>
          ) : null}
          {(() => {
            // Messages carry only a time; a divider on each day change is where
            // the date shows. Session day-rows already print their own date, so
            // they never get one — but they still advance `lastDay`, so a
            // message that follows a same-day session block isn't re-labelled.
            let lastDay: string | null = null;
            return timeline.map((item) => {
            const dividerLabel =
              item.kind === 'msg' && dayKeyOf(item.ts) !== lastDay
                ? dayDividerLabel(item.ts)
                : null;
            lastDay = dayKeyOf(item.ts);
            if (item.kind === 'day') {
              return (
                <SessionDayRow
                  key={`day:${item.g.day}`}
                  group={item.g}
                  expanded={openDays.has(item.g.day)}
                  onToggle={() =>
                    setOpenDays((prev) => {
                      const next = new Set(prev);
                      if (next.has(item.g.day)) next.delete(item.g.day);
                      else next.add(item.g.day);
                      return next;
                    })
                  }
                  renderCard={(sess) => (
                    <SessionCard
                      key={sess.sessionId}
                      session={sess}
                      ownerName={activeProject ? workOwner.get(sess.sessionId)?.ownerName : undefined}
                      transcript={transcripts[sess.sessionId]}
                      onExpand={ds.getTranscript ? expandTranscript : undefined}
                      onReply={replyToSession}
                    />
                  )}
                />
              );
            }
            const m = item.m;
            return (
              <React.Fragment key={m.id}>
                {dividerLabel != null ? <DateDivider label={dividerLabel} /> : null}
                <div className="group relative mb-3 flex gap-2.5 rounded-lg px-1 py-0.5 hover:bg-white/[0.03]">
                <ChatAvatar
                  name={nameOf(m.fromId, m)}
                  avatarUrl={avatarOf(m.fromId, m)}
                  size={28}
                  className="mt-0.5"
                />
                <div className="min-w-0 flex-1">
                  <span className="flex items-baseline gap-2">
                    <span className="text-sm text-text-primary">{nameOf(m.fromId, m)}</span>
                    {m.fromId.startsWith(AGENT_PREFIX) ? (
                      <span className="rounded bg-primary/15 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-primary">
                        agent
                      </span>
                    ) : null}
                    <span className="text-xs text-text-secondary" title={stampOf(m.createdAt)}>
                      {timeOf(m.createdAt)}
                    </span>
                  </span>
                  {m.deletedAt ? (
                    <span className="text-sm italic text-text-muted opacity-60">
                      This message was deleted
                    </span>
                  ) : editingId === m.id ? (
                    <span className="flex flex-col gap-1">
                      <textarea
                        rows={1}
                        autoFocus
                        value={editDraft}
                        ref={sizeEditBox}
                        className="max-h-32 w-full resize-none rounded-lg border border-primary bg-white/5 px-2.5 py-1.5 text-sm text-text-primary outline-none"
                        onInput={(e) => sizeEditBox(e.currentTarget)}
                        onChange={(e) => setEditDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && !e.shiftKey) {
                            e.preventDefault();
                            void saveEdit();
                          }
                          if (e.key === 'Escape') setEditingId(null);
                        }}
                      />
                      <span className="text-[10.5px] text-text-muted">Enter to save · Esc to cancel</span>
                    </span>
                  ) : (
                    <MessageText msg={m} meId={myId} />
                  )}
                  <MessageMarks
                    msg={m}
                    onReact={toggleReaction}
                    onOpenThread={openThread}
                    nameOf={nameOf}
                  />
                </div>
                {m.deletedAt ? null : (
                  <HoverActions
                    msg={m}
                    mine={m.fromId === myId}
                    onEdit={(x) => {
                      setEditingId(x.id);
                      setEditDraft(x.text);
                    }}
                    onDelete={(x) => void removeMessage(x.id)}
                    onReact={toggleReaction}
                    onOpenThread={openThread}
                    pickerOpen={pickerFor === m.id}
                    onTogglePicker={() => setPickerFor((c) => (c === m.id ? null : m.id))}
                  />
                )}
                </div>
              </React.Fragment>
            );
            });
          })()}
            </>
          )}
        </div>

        {threadParent ? (
          <div className="absolute inset-y-0 right-0 z-30 flex w-[380px] flex-col border-l border-white/10 bg-background">
            <div className="flex items-center justify-between border-b border-white/10 px-4 py-3">
              <strong className="text-sm text-text-primary">Thread</strong>
              <button
                type="button"
                aria-label="Close thread"
                onClick={() => {
                  setThreadParent(null);
                  setReplies([]);
                }}
                className="rounded-md p-1 text-text-muted hover:bg-white/10 hover:text-text-primary"
              >
                <XIcon size={14} />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto px-4 py-3">
              <div className="mb-3 flex gap-2.5 border-b border-white/10 pb-3">
                <ChatAvatar
                  name={nameOf(threadParent.fromId, threadParent)}
                  avatarUrl={avatarOf(threadParent.fromId, threadParent)}
                  size={28}
                />
                <div className="min-w-0 flex-1">
                  <span className="flex items-baseline gap-2">
                    <span className="text-sm text-text-primary">{nameOf(threadParent.fromId, threadParent)}</span>
                    <span
                      className="text-xs text-text-secondary"
                      title={stampOf(threadParent.createdAt)}
                    >
                      {dayDividerLabel(threadParent.createdAt)} · {timeOf(threadParent.createdAt)}
                    </span>
                  </span>
                  <MessageText msg={threadParent} meId={myId} />
                </div>
              </div>
              {replies.map((r) => (
                <div key={r.id} className="group relative mb-3 flex gap-2.5">
                  <ChatAvatar name={nameOf(r.fromId, r)} avatarUrl={avatarOf(r.fromId, r)} size={28} />
                  <div className="min-w-0 flex-1">
                    <span className="flex items-baseline gap-2">
                      <span className="text-sm text-text-primary">{nameOf(r.fromId, r)}</span>
                      <span className="text-xs text-text-secondary" title={stampOf(r.createdAt)}>
                        {timeOf(r.createdAt)}
                      </span>
                    </span>
                    <MessageText msg={r} meId={myId} />
                    <MessageMarks
                      msg={r}
                      onReact={toggleReaction}
                      onOpenThread={() => undefined}
                      nameOf={nameOf}
                    />
                    <HoverActions
                      msg={r}
                      onReact={toggleReaction}
                      onOpenThread={() => undefined}
                      pickerOpen={pickerFor === r.id}
                      onTogglePicker={() => setPickerFor((c) => (c === r.id ? null : r.id))}
                    />
                  </div>
                </div>
              ))}
              {!replies.length ? (
                <p className="n-p2 text-text-secondary">No replies yet. Yours starts the thread.</p>
              ) : null}
            </div>
            <div className="flex items-end gap-2 border-t border-white/10 p-3" style={composeInset}>
              <textarea
                rows={1}
                value={replyDraft}
                className="max-h-28 min-h-[38px] flex-1 resize-none rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-sm text-text-primary outline-none placeholder:text-text-muted"
                onChange={(e) => setReplyDraft(withEmoji(e.target.value))}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    void sendReply();
                  }
                }}
                placeholder="Reply…"
              />
              <button
                type="button"
                onClick={() => void sendReply()}
                disabled={!replyDraft.trim()}
                className="grid h-9 w-9 place-items-center rounded-xl border border-white/10 text-text-primary disabled:opacity-40"
              >
                <SendIcon size={14} />
              </button>
            </div>
          </div>
        ) : null}

        {membersOpen ? (
          <div className="absolute inset-y-0 right-0 z-30 flex w-[380px] flex-col border-l border-white/10 bg-background">
            <div className="flex items-center justify-between border-b border-white/10 px-4 py-3">
              <strong className="text-sm text-text-primary">
                Members{members ? ` · ${members.length}` : ''}
              </strong>
              <button
                type="button"
                aria-label="Close members"
                onClick={() => setMembersOpen(false)}
                className="rounded-md p-1 text-text-muted hover:bg-white/10 hover:text-text-primary"
              >
                <XIcon size={14} />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto px-2 py-2">
              {members === null ? (
                <p className="n-p2 px-2 text-text-secondary">Loading…</p>
              ) : members.length === 0 ? (
                <p className="n-p2 px-2 text-text-secondary">No one to show here yet.</p>
              ) : (
                members.map((m) => (
                  <div
                    key={m.userId}
                    className="flex items-center gap-2.5 rounded-lg px-2 py-1.5 hover:bg-white/[0.03]"
                  >
                    <span className="relative inline-flex shrink-0">
                      <ChatAvatar name={m.name} avatarUrl={m.avatarUrl} size={28} />
                      {online.has(m.userId) ? (
                        <span
                          className="absolute -bottom-0.5 -right-0.5 h-2 w-2 rounded-full border border-background bg-emerald-500"
                          title="Online now"
                        />
                      ) : null}
                    </span>
                    <span className="min-w-0 flex-1 truncate text-sm text-text-primary">
                      {m.userId === myId ? `${m.name} (you)` : m.name}
                    </span>
                    {m.role === 'owner' || m.role === 'admin' ? (
                      <span className="shrink-0 rounded-full bg-white/10 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-text-secondary">
                        {m.role === 'owner' ? 'Owner' : 'Admin'}
                      </span>
                    ) : null}
                  </div>
                ))
              )}
            </div>
          </div>
        ) : null}

        {error ? <p className="px-5 pb-2 text-xs text-text-secondary">{error}</p> : null}

        {mentionable.length > 0 ? (
          <div className="mx-3 mb-1 overflow-hidden rounded-xl border border-white/10 bg-white/[0.03]">
            {mentionable.map((p, i) => (
              <button
                key={p.userId}
                type="button"
                onMouseDown={(e) => {
                  // mousedown, not click: the textarea blurs on click and the
                  // caret position we need would already be gone.
                  e.preventDefault();
                  pickMention(p.name, p.userId);
                }}
                className={
                  'flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm ' +
                  (i === 0 ? 'bg-white/5' : 'hover:bg-white/5')
                }
              >
                <ChatAvatar name={p.name} avatarUrl={p.avatarUrl} size={18} />
                <span className="text-text-primary">{p.name}</span>
                {i === 0 ? <span className="ml-auto text-[10px] text-text-muted">enter</span> : null}
              </button>
            ))}
          </div>
        ) : null}

        {Object.keys(typists).length > 0 ? (
          <p className="px-5 pb-1 text-xs italic text-text-muted">
            {Object.keys(typists)
              .map((id) => nameOf(id))
              .join(', ')}{' '}
            {Object.keys(typists).length === 1 ? 'is' : 'are'} typing…
          </p>
        ) : null}

        <div className="flex items-end gap-2 border-t border-white/10 p-3" style={composeInset}>
          <textarea
            value={draft}
            ref={composerRef}
            disabled={Boolean(off)}
            className="flex-1 resize-none rounded-xl border border-white/10 bg-transparent px-3 py-2 text-sm text-text-primary outline-none"
            onChange={(e) => {
              setDraft(withEmoji(e.target.value));
              setMentionQuery(activeMentionQuery(e.target.value, e.target.selectionStart ?? 0));
              // Throttled: a keystroke is not an event worth a round trip.
              const now = Date.now();
              if (e.target.value && now - lastTypingPing.current > TYPING_PING_MS) {
                lastTypingPing.current = now;
                ds.typing?.(active);
              }
            }}
            onKeyDown={(e) => {
              if (mentionable.length > 0 && (e.key === 'Enter' || e.key === 'Tab')) {
                // The picker owns Enter while it is open — otherwise the
                // first @ would send a half-typed name instead of choosing.
                e.preventDefault();
                pickMention(mentionable[0].name, mentionable[0].userId);
                return;
              }
              if (e.key === 'Escape') {
                setMentionQuery(null);
                return;
              }
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void send();
              }
            }}
            rows={2}
            placeholder={off ? off.short : `Message ${activeLabel}`}
          />
          <span className="relative inline-flex">
            <button
              type="button"
              onClick={() => setComposeEmoji((v) => !v)}
              title="Emoji"
              disabled={Boolean(off)}
              className="grid h-9 w-9 place-items-center rounded-xl text-text-muted transition hover:bg-white/10 hover:text-text-primary disabled:opacity-40"
            >
              <SmilePlusIcon size={16} />
            </button>
            {composeEmoji ? (
              <>
                <span className="fixed inset-0 z-40" onClick={() => setComposeEmoji(false)} />
                <span className="absolute bottom-full right-0 z-50 mb-2 grid w-[292px] grid-cols-8 gap-0.5 rounded-xl border border-white/10 bg-background p-1.5 shadow-xl">
                  {COMPOSE_EMOJI.map((e) => (
                    <button
                      key={e}
                      type="button"
                      className="rounded-lg p-1 text-[19px] leading-none hover:bg-white/10"
                      onClick={() => {
                        setDraft((d) => `${d}${e}`);
                        setComposeEmoji(false);
                        composerRef.current?.focus();
                      }}
                    >
                      {e}
                    </button>
                  ))}
                </span>
              </>
            ) : null}
          </span>
          <button
            type="button"
            onClick={() => void send()}
            disabled={!draft.trim() || sending || Boolean(off)}
            className="flex items-center gap-1.5 rounded-xl border border-white/10 px-3 py-2 text-sm text-text-primary disabled:opacity-40"
          >
            <SendIcon size={14} /> Send
          </button>
        </div>
      </section>
    </div>
  );
}
