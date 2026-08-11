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
import { HashIcon, SearchIcon, SendIcon, SmilePlusIcon, TerminalIcon, XIcon } from './icons.js';
import { activeMentionQuery, applyMention } from './mentions.js';
import { HoverActions, MessageMarks, MessageText } from './message.js';
import {
  chatCursorOf,
  type ChatDataSource,
  type ChatDirectory,
  type ChatMessage,
  type ChatReactionTally,
  type ChatUnavailableKind,
} from './types.js';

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
}

export function ChatPage({
  dataSource,
  threadKey,
  onThreadChange,
  meId,
  roster,
  composerInsetRight,
}: ChatPageProps): React.ReactElement {
  const ds = dataSource;
  const [dir, setDir] = useState<ChatDirectory>(EMPTY_DIRECTORY);
  const [dirState, setDirState] = useState<DirState>('loading');
  const [filter, setFilter] = useState('');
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
    const unread = !mine && key !== activeRef.current;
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

  useEffect(() => {
    // scrollTop on the list itself — scrollIntoView also scrolls every
    // scrollable ancestor, which yanks the page under the reader.
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages.length]);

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
    () => dir.channels.filter((c) => !q || c.name.toLowerCase().includes(q)),
    [dir.channels, q],
  );
  const people = useMemo(
    () => dir.people.filter((p) => !q || p.name.toLowerCase().includes(q)),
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

  const rootStyle = composerInsetRight
    ? ({ '--rt-chat-compose-inset': `${composerInsetRight}px` } as React.CSSProperties)
    : undefined;

  return (
    <div className="rt-chat" style={rootStyle}>
      <aside className="rt-chat-side">
        <label className="rt-chat-search">
          <SearchIcon size={13} className="rt-chat-search-icon" />
          <input
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="Find a channel or person"
          />
        </label>

        <p className="rt-chat-group">Channels</p>
        {dirState === 'loading' ? <p className="rt-chat-note">Loading…</p> : null}
        {off ? <p className="rt-chat-note">{off.short}</p> : null}
        {dirState === 'ready' && channels.length === 0 ? (
          <p className="rt-chat-note">No channels</p>
        ) : null}
        {channels.map((c) => (
          <button
            key={c.threadKey}
            type="button"
            onClick={() => select(c.threadKey)}
            className={`rt-chat-row${c.threadKey === active ? ' on' : ''}`}
          >
            <HashIcon size={14} className="rt-chat-row-glyph" />
            <span className="rt-chat-row-body">
              <span className={`rt-chat-row-name${c.unread ? ' unread' : ''}`}>{c.name}</span>
              {c.preview ? <span className="rt-chat-row-preview">{c.preview}</span> : null}
            </span>
            {c.unread ? <span className="rt-chat-dot" /> : null}
          </button>
        ))}

        <p className="rt-chat-group gap">Direct messages</p>
        {dirState === 'ready' && people.length === 0 ? (
          <p className="rt-chat-note">No teammates yet</p>
        ) : null}
        {people.map((p) => (
          <button
            key={p.threadKey}
            type="button"
            onClick={() => select(p.threadKey)}
            className={`rt-chat-row${p.threadKey === active ? ' on' : ''}`}
          >
            <span className="rt-chat-avatar-wrap">
              <ChatAvatar name={p.name} avatarUrl={p.avatarUrl} size={20} />
              {online.has(p.userId) ? <span className="rt-chat-online" title="Online now" /> : null}
            </span>
            <span className="rt-chat-row-body">
              <span className={`rt-chat-row-name${p.unread ? ' unread' : ''}`}>{p.name}</span>
              {p.preview ? <span className="rt-chat-row-preview">{p.preview}</span> : null}
            </span>
            {p.unread ? <span className="rt-chat-dot" /> : null}
          </button>
        ))}

        {dir.sessions.length > 0 ? (
          <>
            <p className="rt-chat-group gap">Shared sessions</p>
            {dir.sessions.map((sn) => (
              <button
                key={sn.threadKey}
                type="button"
                onClick={() => select(sn.threadKey)}
                className={`rt-chat-row${sn.threadKey === active ? ' on' : ''}`}
              >
                <TerminalIcon size={14} className="rt-chat-row-glyph" />
                <span className="rt-chat-row-body">
                  <span className="rt-chat-row-name">Shared session</span>
                  <span className="rt-chat-row-preview">{sn.preview}</span>
                </span>
              </button>
            ))}
          </>
        ) : null}
      </aside>

      <section className="rt-chat-main">
        <header className="rt-chat-head">
          {activePerson ? (
            <span className="rt-chat-head-who">
              <span className="rt-chat-avatar-wrap">
                <ChatAvatar name={activePerson.name} avatarUrl={activePerson.avatarUrl} size={22} />
                {online.has(activePerson.userId) ? <span className="rt-chat-online" /> : null}
              </span>
              <p className="rt-chat-head-title">{activeLabel}</p>
              {/* The dot alone is an 8px cue nobody finds. Say the word too. */}
              {online.has(activePerson.userId) ? (
                <span className="rt-chat-head-status">Online</span>
              ) : null}
            </span>
          ) : (
            <p className="rt-chat-head-title">{activeLabel}</p>
          )}
        </header>

        <div ref={listRef} className="rt-chat-list">
          {off ? (
            <div className="rt-chat-empty">
              <p className="rt-chat-empty-title">{off.title}</p>
              <p className="rt-chat-empty-sub">{off.sub}</p>
            </div>
          ) : null}
          {threadLoading && messages.length === 0 ? (
            <p className="rt-chat-blank">Loading…</p>
          ) : null}
          {!threadLoading && dirState === 'ready' && messages.length === 0 && !error ? (
            <p className="rt-chat-blank">Nothing here yet — say the first thing.</p>
          ) : null}
          {messages
            .filter((m) => !m.replyTo)
            .map((m) => (
              <div key={m.id} className="rt-chat-msg">
                <ChatAvatar
                  name={nameOf(m.fromId, m)}
                  avatarUrl={avatarOf(m.fromId, m)}
                  size={28}
                  className="rt-chat-msg-avatar"
                />
                <div className="rt-chat-msg-body">
                  <span className="rt-chat-msg-meta">
                    <span className="rt-chat-msg-name">{nameOf(m.fromId, m)}</span>
                    {m.fromId.startsWith(AGENT_PREFIX) ? (
                      <span className="rt-chat-agent">agent</span>
                    ) : null}
                    <span className="rt-chat-msg-time">{timeOf(m.createdAt)}</span>
                  </span>
                  {m.deletedAt ? (
                    <span className="rt-chat-deleted">This message was deleted</span>
                  ) : editingId === m.id ? (
                    <span className="rt-chat-edit">
                      <textarea
                        rows={1}
                        autoFocus
                        value={editDraft}
                        ref={sizeEditBox}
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
                      <span className="rt-chat-edit-hint">Enter to save · Esc to cancel</span>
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
            ))}
        </div>

        {threadParent ? (
          <div className="rt-chat-thread">
            <div className="rt-chat-thread-head">
              <strong>Thread</strong>
              <button
                type="button"
                aria-label="Close thread"
                onClick={() => {
                  setThreadParent(null);
                  setReplies([]);
                }}
                className="rt-chat-thread-close"
              >
                <XIcon size={14} />
              </button>
            </div>
            <div className="rt-chat-thread-body">
              <div className="rt-chat-msg bare rt-chat-thread-parent">
                <ChatAvatar
                  name={nameOf(threadParent.fromId, threadParent)}
                  avatarUrl={avatarOf(threadParent.fromId, threadParent)}
                  size={28}
                />
                <div className="rt-chat-msg-body">
                  <span className="rt-chat-msg-meta">
                    <span className="rt-chat-msg-name">{nameOf(threadParent.fromId, threadParent)}</span>
                    <span className="rt-chat-msg-time">{timeOf(threadParent.createdAt)}</span>
                  </span>
                  <span className="rt-chat-msg-text">{threadParent.text}</span>
                </div>
              </div>
              {replies.map((r) => (
                <div key={r.id} className="rt-chat-msg bare">
                  <ChatAvatar name={nameOf(r.fromId, r)} avatarUrl={avatarOf(r.fromId, r)} size={28} />
                  <div className="rt-chat-msg-body">
                    <span className="rt-chat-msg-meta">
                      <span className="rt-chat-msg-name">{nameOf(r.fromId, r)}</span>
                      <span className="rt-chat-msg-time">{timeOf(r.createdAt)}</span>
                    </span>
                    <span className="rt-chat-msg-text">{r.text}</span>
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
                <p className="rt-chat-blank">No replies yet. Yours starts the thread.</p>
              ) : null}
            </div>
            <div className="rt-chat-thread-compose">
              <textarea
                rows={1}
                value={replyDraft}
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
                className="rt-chat-send square"
              >
                <SendIcon size={14} />
              </button>
            </div>
          </div>
        ) : null}

        {error ? <p className="rt-chat-error">{error}</p> : null}

        {mentionable.length > 0 ? (
          <div className="rt-chat-mentionbox">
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
                className={`rt-chat-mentionrow${i === 0 ? ' on' : ''}`}
              >
                <ChatAvatar name={p.name} avatarUrl={p.avatarUrl} size={18} />
                <span className="rt-chat-mentionname">{p.name}</span>
                {i === 0 ? <span className="rt-chat-mentionhint">enter</span> : null}
              </button>
            ))}
          </div>
        ) : null}

        {Object.keys(typists).length > 0 ? (
          <p className="rt-chat-typing">
            {Object.keys(typists)
              .map((id) => nameOf(id))
              .join(', ')}{' '}
            {Object.keys(typists).length === 1 ? 'is' : 'are'} typing…
          </p>
        ) : null}

        <div className="rt-chat-compose">
          <textarea
            value={draft}
            ref={composerRef}
            disabled={Boolean(off)}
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
          <span className="rt-chat-emoji-wrap">
            <button
              type="button"
              onClick={() => setComposeEmoji((v) => !v)}
              title="Emoji"
              disabled={Boolean(off)}
              className="rt-chat-emoji-btn"
            >
              <SmilePlusIcon size={16} />
            </button>
            {composeEmoji ? (
              <>
                <span className="rt-chat-scrim" onClick={() => setComposeEmoji(false)} />
                <span className="rt-chat-emoji-grid">
                  {COMPOSE_EMOJI.map((e) => (
                    <button
                      key={e}
                      type="button"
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
            className="rt-chat-send"
          >
            <SendIcon size={14} /> Send
          </button>
        </div>
      </section>
    </div>
  );
}
