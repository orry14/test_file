/**
 * Chat — every thread on one substrate: team channels, DMs, and the threads of
 * sessions teammates have chosen to share.
 *
 * The server owns visibility (one membership door) and ordering (server-stamped
 * timestamps, composite `<createdAt>|<id>` cursors), so this page only renders
 * and polls. Poll cadences match the widget that came before it: 8s on the open
 * thread, 30s on the inbox.
 *
 * Deliberately absent: presence dots beyond the product's existing live-sitting
 * signal, typing indicators, and read receipts shown to anyone but you.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import clsx from 'clsx';
import { Hash, Send, Terminal, Search, SmilePlus, X, MessageSquare, Pencil, Trash2 } from 'lucide-react';
import { UserAvatar } from '@components/UserAvatar';
import { useAppDispatch, useAppSelector } from '@store/store';
import { fetchRoster, selectRoster } from '@store/slices/teamsSlice';
import { selectCurrentUser } from '@store/slices/userSlice';
import { subscribeChat, chatTyping } from '@services/chatSocket';
import { activeMentionQuery, applyMention, splitMentions } from '@services/mentions';
import { chatApi, chatCursorOf, type ApiChatDirectory, type ApiChatMessage } from '@services/api';

/** Safety net only — the stream is the delivery path. */
const STREAM_FALLBACK_MS = 60_000;
/** A typing bubble fades on its own; no "stopped" signal is trusted. */
const TYPING_TTL_MS = 4_000;
/** At most one typing ping per this interval, however fast someone types. */
const TYPING_PING_MS = 2_500;
/** The stream patches the sidebar now; this only catches a silent stream death. */
const INBOX_POLL_MS = 300_000;

const EMPTY_DIRECTORY: ApiChatDirectory = { channels: [], people: [], sessions: [] };

function timeOf(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? ''
    : d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

/** The same eight as the desktop — a work team's actual vocabulary. */
// Typed shortcuts, converted as you type. Short and unambiguous on purpose.
const EMOTICONS: [string, string][] = [
  [':)', '\u{1F642}'], [':-)', '\u{1F642}'], [':D', '\u{1F604}'], [':-D', '\u{1F604}'],
  [';)', '\u{1F609}'], [';-)', '\u{1F609}'], [':(', '\u{1F641}'], [':-(', '\u{1F641}'],
  ['<3', '\u2764\uFE0F'], [':+1:', '\u{1F44D}'], [':tada:', '\u{1F389}'], [':fire:', '\u{1F525}'],
];

function withEmoji(text: string): string {
  let out = text;
  for (const [from, to] of EMOTICONS) {
    out = out.split(` ${from}`).join(` ${to}`);
    if (out.startsWith(from)) out = to + out.slice(from.length);
  }
  return out;
}

// The edit box opens with the full message already in it, so it has to be
// sized on mount, not just while typing. Cap matches max-h-32.
function sizeEditBox(el: HTMLTextAreaElement | null): void {
  if (!el) return;
  el.style.height = 'auto';
  el.style.height = `${Math.min(el.scrollHeight, 128)}px`;
}

const COMPOSE_EMOJI = [
  '\u{1F642}', '\u{1F604}', '\u{1F609}', '\u{1F605}', '\u{1F641}', '\u{1F62E}', '\u{1F622}', '\u{1F914}',
  '\u{1F44D}', '\u{1F64F}', '\u{1F44F}', '\u{1F389}', '\u{1F525}', '\u{1F680}', '\u2705', '\u274C',
  '\u2764\uFE0F', '\u{1F440}', '\u{1F4A1}', '\u26A0\uFE0F', '\u{1F4CC}', '\u23F0', '\u2615', '\u{1F41B}',
];

const QUICK_EMOJI = ['\u{1F44D}', '\u{1F389}', '\u2705', '\u{1F440}', '\u{1F64F}', '\u{1F604}', '\u{1F680}', '\u2764\uFE0F'];

/**
 * Slack's shape, and it is the right one: the ACTIONS live in a toolbar that
 * appears on hover at the top-right of the message, and only the reaction
 * PILLS sit under the text. Putting "Reply" permanently below every message —
 * which is what this did first — puts a control where content belongs and
 * doubles the height of a one-word message.
 */
const HoverActions: React.FC<{
  msg: ApiChatMessage;
  onReact: (id: string, emoji: string) => void;
  onOpenThread: (m: ApiChatMessage) => void;
  pickerOpen: boolean;
  onTogglePicker: () => void;
  mine?: boolean;
  onEdit?: (m: ApiChatMessage) => void;
  onDelete?: (m: ApiChatMessage) => void;
}> = ({ msg, onReact, onOpenThread, pickerOpen, onTogglePicker, mine, onEdit, onDelete }) => (
  <span className="absolute -top-3 right-2 z-20 hidden items-center gap-0.5 rounded-lg border border-white/10 bg-bg-primary p-0.5 shadow-lg group-hover:flex">
    {QUICK_EMOJI.slice(0, 3).map((e) => (
      <button
        key={e}
        type="button"
        title={`React ${e}`}
        onClick={() => onReact(msg.id, e)}
        className="rounded px-1.5 py-1 text-[15px] leading-none hover:bg-white/10"
      >
        {e}
      </button>
    ))}
    <span className="relative inline-flex">
      <button
        type="button"
        title="React"
        onClick={onTogglePicker}
        className="grid h-7 w-7 place-items-center rounded text-text-muted hover:bg-white/10 hover:text-text-primary"
      >
        <SmilePlus size={15} />
      </button>
      {pickerOpen ? (
        <>
          <span className="fixed inset-0 z-40" onClick={onTogglePicker} />
          <span className="absolute right-0 top-full z-50 mt-1 flex gap-0.5 rounded-xl border border-white/10 bg-bg-primary p-1.5 shadow-xl">
            {QUICK_EMOJI.map((e) => (
              <button
                key={e}
                type="button"
                onClick={() => onReact(msg.id, e)}
                className="rounded-lg px-1.5 py-1 text-[17px] leading-none hover:bg-white/10"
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
      title="Reply in thread"
      onClick={() => onOpenThread(msg)}
      className="grid h-7 w-7 place-items-center rounded text-text-muted hover:bg-white/10 hover:text-text-primary"
    >
      <MessageSquare size={15} />
    </button>
    {/* Yours only. The server checks the stored author too. */}
    {mine ? (
      <>
        <button
          type="button"
          title="Edit"
          onClick={() => onEdit?.(msg)}
          className="grid h-7 w-7 place-items-center rounded text-text-muted hover:bg-white/10 hover:text-text-primary"
        >
          <Pencil size={14} />
        </button>
        <button
          type="button"
          title="Delete"
          onClick={() => onDelete?.(msg)}
          className="grid h-7 w-7 place-items-center rounded text-text-muted hover:bg-white/10 hover:text-text-primary"
        >
          <Trash2 size={14} />
        </button>
      </>
    ) : null}
  </span>
);

/** Pills and the reply count — content, so always visible when they exist. */
const MessageMarks: React.FC<{
  msg: ApiChatMessage;
  onReact: (id: string, emoji: string) => void;
  onOpenThread: (m: ApiChatMessage) => void;
  nameOf: (userId: string) => string;
}> = ({ msg, onReact, onOpenThread, nameOf }) => {
  const reactions = msg.reactions ?? [];
  if (!reactions.length && !msg.replyCount) return null;
  return (
    <span className="mt-1 flex flex-wrap items-center gap-1.5">
      {reactions.map((r) => (
        <button
          key={r.emoji}
          type="button"
          onClick={() => onReact(msg.id, r.emoji)}
          title={(r.userIds ?? []).map(nameOf).join(', ') || 'React'}
          className={clsx(
            'inline-flex h-[22px] items-center gap-1 rounded-full border px-2 text-[11px] tabular-nums transition',
            r.mine
              ? 'border-primary/45 bg-primary/15 text-primary'
              : 'border-white/10 bg-white/5 text-text-secondary hover:bg-white/10',
          )}
        >
          <span className="text-xs leading-none">{r.emoji}</span>
          {r.count}
        </button>
      ))}
      {msg.replyCount ? (
        <button
          type="button"
          onClick={() => onOpenThread(msg)}
          className="inline-flex h-[22px] items-center rounded-full px-2 text-[11px] text-primary hover:bg-white/10"
        >
          {msg.replyCount} {msg.replyCount === 1 ? 'reply' : 'replies'}
        </button>
      ) : null}
    </span>
  );
};

export function Chat(): React.ReactElement {
  const dispatch = useAppDispatch();
  const navigate = useNavigate();
  const { threadKey: routeKey } = useParams<{ threadKey?: string }>();
  const roster = useAppSelector(selectRoster);
  const me = useAppSelector(selectCurrentUser);

  const [dir, setDir] = useState<ApiChatDirectory>(EMPTY_DIRECTORY);
  const [filter, setFilter] = useState('');
  const [messages, setMessages] = useState<ApiChatMessage[]>([]);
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

  /**
   * Clear the dot NOW. It is fed by the directory, which only refreshes on its
   * timer — so opening a thread left the dot sitting there and it read as the
   * click not registering.
   */
  const markRead = useCallback((threadKey: string) => {
    void chatApi.markThreadRead(threadKey).catch(() => {});
    setDir((prev) => ({
      ...prev,
      channels: prev.channels.map((c) =>
        c.threadKey === threadKey ? { ...c, unread: false } : c,
      ),
      people: prev.people.map((p) => (p.threadKey === threadKey ? { ...p, unread: false } : p)),
    }));
  }, []);
  const dirReloadRef = useRef<(() => void) | null>(null);
  // Mirrors for socket callbacks that must not act on stale state.
  const dirRef = useRef(dir);
  dirRef.current = dir;
  const meIdRef = useRef<string | undefined>(undefined);
  meIdRef.current = dir.me?.userId ?? me?.id;

  /**
   * The stream carries the message, so the sidebar patches itself instead of
   * re-fetching the whole directory (avatars and all) on every arrival. The
   * preview mirrors the server's cut. A thread the directory has no row for
   * yet still needs the full fetch.
   */
  const patchDirectory = useCallback((threadKey: string, message: ApiChatMessage) => {
    // Edits and delete-tombstones are republished as 'message' but never move
    // the thread header server-side — they are not new activity, and treating
    // them as such flips read threads back to unread.
    if (message.editedAt || message.deletedAt) return;
    const cur = dirRef.current;
    const known =
      cur.channels.some((c) => c.threadKey === threadKey) ||
      cur.people.some((p) => p.threadKey === threadKey) ||
      cur.sessions.some((s) => s.threadKey === threadKey);
    if (!known) {
      dirReloadRef.current?.();
      return;
    }
    const mine = !!meIdRef.current && message.fromId === meIdRef.current;
    const unread = !mine && threadKey !== activeRef.current;
    const preview = (message.text || '').slice(0, 140);
    const at = message.createdAt;
    setDir((prev) => ({
      ...prev,
      channels: prev.channels.map((c) =>
        c.threadKey === threadKey ? { ...c, unread, preview, lastMessageAt: at } : c,
      ),
      // Most recent first, mirroring the server's sort — the conversation you
      // are having floats up the moment the message lands, like the full
      // fetch used to make it.
      people: prev.people
        .map((p) => (p.threadKey === threadKey ? { ...p, unread, preview, lastMessageAt: at } : p))
        .sort((a, b) => {
          if (a.lastMessageAt && b.lastMessageAt) {
            return b.lastMessageAt.localeCompare(a.lastMessageAt);
          }
          if (a.lastMessageAt) return -1;
          if (b.lastMessageAt) return 1;
          return a.name.localeCompare(b.name);
        }),
      // Session rows keep their unread flag: nothing clears it locally, so
      // setting it here would light a dot that never goes out.
      sessions: prev.sessions.map((s) =>
        s.threadKey === threadKey
          ? { ...s, preview, lastMessageAt: at, lastMessageFrom: message.fromId }
          : s,
      ),
    }));
  }, []);

  // Read through a ref so the socket effect does not resubscribe whenever a
  // thread opens.
  const threadParentRef = useRef<ApiChatMessage | null>(null);
  const [threadParent, setThreadParent] = useState<ApiChatMessage | null>(null);
  const [replies, setReplies] = useState<ApiChatMessage[]>([]);
  const lastTypingPing = useRef(0);
  // The `@partial` being typed, or null when the picker should be closed.
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  // Mirrors `active` for async callbacks that must not act on a stale thread.
  const activeRef = useRef<string>('');

  // react-router already decodes the path segment; decoding again would throw
  // a URIError on a malformed link and take the whole app down (no boundary).
  //
  // The default comes from the DIRECTORY, never a hardcoded key. Reserved
  // channels are namespaced per org now (`channel:<orgId>:org`), so a constant
  // in the client would be a different tenant's channel — or nobody's.
  const active = routeKey || dir.channels[0]?.threadKey || '';

  // An agent is not on the roster and must never be looked up there — a miss
  // would render its id, or worse, a stranger's name if ids ever collided.
  const AGENT_PREFIX = 'agent:';
  // `people` excludes the reader — you cannot DM yourself — so their own photo
  // comes from `me`, which the directory now carries for exactly this.
  const avatarOf = useCallback(
    (userId: string, msg?: ApiChatMessage): string | undefined => {
      if (dir.me && userId === dir.me.userId) return dir.me.avatarUrl;
      return dir.people.find((p) => p.userId === userId)?.avatarUrl ?? msg?.fromAvatarUrl;
    },
    [dir],
  );

  const nameOf = useCallback(
    (userId: string, msg?: ApiChatMessage): string => {
      if (userId.startsWith(AGENT_PREFIX)) return 'Ropeteam';
      if (me && userId === me.id) return 'You';
      return roster.find((m) => m.id === userId)?.name ?? msg?.fromName ?? 'Someone';
    },
    [roster, me],
  );

  useEffect(() => {
    dispatch(fetchRoster());
  }, [dispatch]);

  const applyTally = useCallback(
    (messageId: string, tally: { emoji: string; count: number }[]) => {
      const patch = (list: ApiChatMessage[]): ApiChatMessage[] =>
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
    },
    [],
  );

  const toggleReaction = useCallback(
    async (messageId: string, emoji: string) => {
      setPickerFor(null);
      if (!active) return;
      try {
        const res = await chatApi.react(active, messageId, emoji);
        const put = (list: ApiChatMessage[]): ApiChatMessage[] =>
          list.map((m) => (m.id === messageId ? { ...m, reactions: res.reactions } : m));
        setMessages(put);
        setReplies(put);
      } catch {
        /* a reaction that will not stick is not worth an error banner */
      }
    },
    [active],
  );

  const sendReply = useCallback(async () => {
    const text = replyDraft.trim();
    if (!text || !active || !threadParent) return;
    try {
      const msg = await chatApi.postToThread(active, text, threadParent.id);
      setReplies((prev) => (prev.some((m) => m.id === msg.id) ? prev : [...prev, msg]));
      // The count is the server's to know, but showing it move now beats
      // waiting a poll to learn what we just did.
      setMessages((prev) =>
        prev.map((m) =>
          m.id === threadParent.id ? { ...m, replyCount: (m.replyCount ?? 0) + 1 } : m,
        ),
      );
      setReplyDraft('');
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'That reply did not send.');
    }
  }, [replyDraft, active, threadParent]);

  const patchMessage = useCallback((updated: ApiChatMessage) => {
    const put = (list: ApiChatMessage[]): ApiChatMessage[] =>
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
      patchMessage(await chatApi.editMessage(active, id, text));
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'That edit did not save.');
    }
  }, [editDraft, editingId, active, patchMessage]);

  const removeMessage = useCallback(
    async (id: string) => {
      if (!active) return;
      try {
        patchMessage(await chatApi.deleteMessage(active, id));
      } catch (e: unknown) {
        setError(e instanceof Error ? e.message : 'That message was not deleted.');
      }
    },
    [active, patchMessage],
  );

  const openThread = useCallback(
    async (parent: ApiChatMessage) => {
      setThreadParent(parent);
      setReplies([]);
      if (!active) return;
      try {
        setReplies(await chatApi.threadReplies(active, parent.id));
      } catch {
        setReplies([]);
      }
    },
    [active],
  );

  // Directory — what I can OPEN, not just what already has messages.
  useEffect(() => {
    let alive = true;
    const load = () => {
      chatApi
        .directory()
        .then((d) => {
          if (alive && d) setDir(d);
        })
        .catch(() => {});
    };
    dirReloadRef.current = load;
    load();
    const id = setInterval(load, INBOX_POLL_MS);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, []);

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
    const tail = (first: boolean) => {
      chatApi
        .threadMessages(active, first ? undefined : cursor)
        .then((rows) => {
          if (first) setThreadLoading(false);
          if (!alive || rows.length === 0) return;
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
          // 403 every 8 seconds for a whole workday helps nobody.
          window.clearInterval(timer);
          if (first) setError(e instanceof Error ? e.message : 'Cannot open that thread.');
        });
    };

    let timer = 0;
    tail(true);
    markRead(active);

    // Live, not polled. The stream says WHEN to read; the cursor read above is
    // still what actually fetches, so a dropped frame costs nothing — the next
    // event or reconnect picks it up. The slow interval underneath is a safety
    // net for a stream that dies without telling us, not the delivery path.
    const unsubscribe = subscribeChat({
      // Reconnect means missed events — re-read the thread AND the sidebar.
      onReady: () => {
        tail(false);
        dirReloadRef.current?.();
      },
      onMessage: (threadKey, message) => {
        if (threadKey === activeRef.current) tail(false);
        // The event carries the message, so unread dots, previews and
        // timestamps patch in place — the full directory fetch is only for
        // older servers that send the key alone.
        if (message) patchDirectory(threadKey, message);
        else dirReloadRef.current?.();
        // A reply lands in the pane, not the main list, so the tail above will
        // not surface it. Re-read the open thread.
        const parent = threadParentRef.current;
        if (parent && threadKey === activeRef.current) {
          chatApi
            .threadReplies(threadKey, parent.id)
            .then(setReplies)
            .catch(() => {});
        }
      },
      // I read it somewhere else (other tab, the desktop app) — drop the dot.
      onRead: (threadKey) => {
        setDir((prev) => ({
          ...prev,
          channels: prev.channels.map((c) =>
            c.threadKey === threadKey ? { ...c, unread: false } : c,
          ),
          people: prev.people.map((p) =>
            p.threadKey === threadKey ? { ...p, unread: false } : p,
          ),
        }));
      },
      onTyping: (threadKey, userId) => {
        if (threadKey !== activeRef.current) return;
        setTypists((prev) => ({ ...prev, [userId]: Date.now() }));
      },
      onPresence: (ids) => setOnline(new Set(ids)),
      onReaction: (threadKey, messageId, tally) => {
        if (threadKey === activeRef.current) applyTally(messageId, tally);
      },
    });
    timer = window.setInterval(() => tail(false), STREAM_FALLBACK_MS);
    return () => {
      alive = false;
      window.clearInterval(timer);
      // Unsubscribe, never close: the connection belongs to the app. Closing
      // it here is what made presence mean "is on the Chat page".
      unsubscribe();
    };
  }, [active]);

  // A typing bubble is only true for a moment; expire it rather than trust a
  // "stopped typing" signal that may never arrive (closed tab, dropped stream).
  useEffect(() => {
    const id = window.setInterval(() => {
      setTypists((prev) => {
        const cutoff = Date.now() - TYPING_TTL_MS;
        const next = Object.fromEntries(Object.entries(prev).filter(([, at]) => at > cutoff));
        return Object.keys(next).length === Object.keys(prev).length ? prev : next;
      });
    }, 1_000);
    return () => window.clearInterval(id);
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
      const msg = await chatApi.postToThread(sentTo, text);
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
  }, [draft, active, sending]);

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
    const q = mentionQuery.toLowerCase();
    return dir.people.filter((p) => !q || p.name.toLowerCase().includes(q)).slice(0, 6);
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

  return (
    <div className="grid min-h-0 flex-1 overflow-hidden max-lg:grid-rows-[minmax(160px,34vh)_minmax(0,1fr)] lg:grid-cols-[232px_1fr]">
      <aside className="flex min-h-0 flex-col gap-1 overflow-y-auto border-b border-white/10 bg-white/[0.03] p-3 lg:border-b-0 lg:border-r">
          <label className="mb-2 flex items-center gap-2 rounded-lg border border-white/10 px-2 py-1.5">
            <Search size={13} className="opacity-60" />
            <input
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder="Find a channel or person"
              className="min-w-0 flex-1 bg-transparent text-xs text-text-primary outline-none"
            />
          </label>

          <p className="px-2 pb-1 pt-2 text-[10px] font-semibold uppercase tracking-wide text-text-muted">
            Channels
          </p>
          {channels.length === 0 ? (
            <p className="px-2 text-xs text-text-muted">No channels</p>
          ) : null}
          {channels.map((c) => (
            <button
              key={c.threadKey}
              type="button"
              onClick={() => navigate(`/chat/${encodeURIComponent(c.threadKey)}`)}
              className={clsx(
                'flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left transition',
                c.threadKey === active ? 'bg-white/10' : 'hover:bg-white/5',
              )}
            >
              <Hash size={14} className="shrink-0 opacity-60" />
              <span className="min-w-0 flex-1">
                <span
                  className={clsx(
                    'block truncate text-sm text-text-primary',
                    c.unread && 'font-semibold',
                  )}
                >
                  {c.name}
                </span>
                {c.preview ? (
                  <span className="block truncate text-[11px] text-text-muted">{c.preview}</span>
                ) : null}
              </span>
              {c.unread ? <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-primary" /> : null}
            </button>
          ))}

          <p className="px-2 pb-1 pt-4 text-[10px] font-semibold uppercase tracking-wide text-text-muted">
            Direct messages
          </p>
          {people.length === 0 ? (
            <p className="px-2 text-xs text-text-muted">No teammates yet</p>
          ) : null}
          {people.map((p) => (
            <button
              key={p.threadKey}
              type="button"
              onClick={() => navigate(`/chat/${encodeURIComponent(p.threadKey)}`)}
              className={clsx(
                'flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left transition',
                p.threadKey === active ? 'bg-white/10' : 'hover:bg-white/5',
              )}
            >
              <span className="relative shrink-0">
                <UserAvatar name={p.name} avatarUrl={p.avatarUrl} size={20} />
                {online.has(p.userId) ? (
                  <span
                    title="Online now"
                    className="absolute -bottom-0.5 -right-0.5 h-2 w-2 rounded-full border border-bg-primary bg-emerald-500"
                  />
                ) : null}
              </span>
              <span className="min-w-0 flex-1">
                <span
                  className={clsx(
                    'block truncate text-sm text-text-primary',
                    p.unread && 'font-semibold',
                  )}
                >
                  {p.name}
                </span>
                {p.preview ? (
                  <span className="block truncate text-[11px] text-text-muted">{p.preview}</span>
                ) : null}
              </span>
              {p.unread ? <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-primary" /> : null}
            </button>
          ))}

          {dir.sessions.length > 0 ? (
            <>
              <p className="px-2 pb-1 pt-4 text-[10px] font-semibold uppercase tracking-wide text-text-muted">
                Shared sessions
              </p>
              {dir.sessions.map((sn) => (
                <button
                  key={sn.threadKey}
                  type="button"
                  onClick={() => navigate(`/chat/${encodeURIComponent(sn.threadKey)}`)}
                  className={clsx(
                    'flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left transition',
                    sn.threadKey === active ? 'bg-white/10' : 'hover:bg-white/5',
                  )}
                >
                  <Terminal size={14} className="shrink-0 opacity-60" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm text-text-primary">Shared session</span>
                    <span className="block truncate text-[11px] text-text-muted">{sn.preview}</span>
                  </span>
                </button>
              ))}
            </>
          ) : null}
        </aside>

      <section className="relative flex min-h-0 flex-col">
          <header className="border-b border-white/10 px-5 py-3">
            {activePerson ? (
              <span className="flex min-w-0 items-center gap-2">
                <span className="relative shrink-0">
                  <UserAvatar name={activePerson.name} avatarUrl={activePerson.avatarUrl} size={22} />
                  {online.has(activePerson.userId) ? (
                    <span className="absolute -bottom-0.5 -right-0.5 h-2 w-2 rounded-full border border-bg-primary bg-emerald-500" />
                  ) : null}
                </span>
                <p className="truncate text-sm text-text-primary">{activeLabel}</p>
                {/* The dot alone is an 8px cue nobody finds. Say the word too. */}
                {online.has(activePerson.userId) ? (
                  <span className="shrink-0 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-semibold text-emerald-500">
                    Online
                  </span>
                ) : null}
              </span>
            ) : (
              <p className="text-sm text-text-primary">{activeLabel}</p>
            )}
          </header>

          <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
            {threadLoading && messages.length === 0 ? (
              <p className="n-p2 text-text-secondary">Loading…</p>
            ) : null}
            {!threadLoading && messages.length === 0 && !error ? (
              <p className="n-p2 text-text-secondary">Nothing here yet — say the first thing.</p>
            ) : null}
            {messages
              .filter((m) => !m.replyTo)
              .map((m) => (
              <div key={m.id} className="group relative mb-3 flex gap-2.5 rounded-lg px-1 py-0.5 hover:bg-white/[0.03]">
                <UserAvatar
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
                  <span className="text-xs text-text-secondary">{timeOf(m.createdAt)}</span>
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
                      onInput={(e) => sizeEditBox(e.currentTarget)}
                      onChange={(e) => setEditDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.shiftKey) {
                          e.preventDefault();
                          void saveEdit();
                        }
                        if (e.key === 'Escape') setEditingId(null);
                      }}
                      className="max-h-32 w-full resize-none rounded-lg border border-primary bg-white/5 px-2.5 py-1.5 text-sm text-text-primary outline-none"
                    />
                    <span className="text-[10.5px] text-text-muted">
                      Enter to save · Esc to cancel
                    </span>
                  </span>
                ) : (
                <span className="whitespace-pre-wrap text-sm text-text-secondary">
                  {splitMentions(m.text).map((part, i) =>
                    part.kind === 'mention' ? (
                      <span
                        key={i}
                        className={clsx(
                          'rounded px-1 font-medium',
                          part.userId === me?.id
                            ? 'bg-primary/20 text-primary'
                            : 'bg-white/10 text-text-primary',
                        )}
                      >
                        {part.text}
                      </span>
                    ) : (
                      <React.Fragment key={i}>{part.text}</React.Fragment>
                    ),
                  )}
                  {m.editedAt ? (
                    <span className="text-[11px] text-text-muted opacity-60"> (edited)</span>
                  ) : null}
                </span>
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
                    mine={m.fromId === (dir.me?.userId ?? me?.id)}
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
            <div className="absolute inset-y-0 right-0 z-30 flex w-[380px] flex-col border-l border-white/10 bg-bg-primary">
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
                  <X size={14} />
                </button>
              </div>
              <div className="flex-1 overflow-y-auto px-4 py-3">
                <div className="mb-3 flex gap-2.5 border-b border-white/10 pb-3">
                  <UserAvatar
                    name={nameOf(threadParent.fromId, threadParent)}
                    avatarUrl={avatarOf(threadParent.fromId, threadParent)}
                    size={28}
                  />
                  <div className="min-w-0 flex-1">
                    <span className="flex items-baseline gap-2">
                      <span className="text-sm text-text-primary">
                        {nameOf(threadParent.fromId, threadParent)}
                      </span>
                      <span className="text-xs text-text-secondary">
                        {timeOf(threadParent.createdAt)}
                      </span>
                    </span>
                    <span className="whitespace-pre-wrap text-sm text-text-secondary">
                      {threadParent.text}
                    </span>
                  </div>
                </div>
                {replies.map((r) => (
                  <div key={r.id} className="group relative mb-3 flex gap-2.5">
                    <UserAvatar name={nameOf(r.fromId, r)} avatarUrl={avatarOf(r.fromId, r)} size={28} />
                    <div className="min-w-0 flex-1">
                      <span className="flex items-baseline gap-2">
                        <span className="text-sm text-text-primary">{nameOf(r.fromId, r)}</span>
                        <span className="text-xs text-text-secondary">{timeOf(r.createdAt)}</span>
                      </span>
                      <span className="whitespace-pre-wrap text-sm text-text-secondary">
                        {r.text}
                      </span>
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
                  <p className="n-p2 text-text-secondary">
                    No replies yet. Yours starts the thread.
                  </p>
                ) : null}
              </div>
              <div className="flex items-end gap-2 border-t border-white/10 p-3">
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
                  className="max-h-28 min-h-[38px] flex-1 resize-none rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-sm text-text-primary outline-none placeholder:text-text-muted"
                />
                <button
                  type="button"
                  onClick={() => void sendReply()}
                  disabled={!replyDraft.trim()}
                  className="grid h-9 w-9 place-items-center rounded-xl border border-white/10 text-text-primary disabled:opacity-40"
                >
                  <Send size={14} />
                </button>
              </div>
            </div>
          ) : null}

          {error ? <p className="px-5 pb-2 text-xs text-text-secondary">{error}</p> : null}

          {mentionable.length > 0 ? (
            <div className="mx-3 mb-1 overflow-hidden rounded-xl border border-white/10 bg-bg-elev">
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
                  className={clsx(
                    'flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm',
                    i === 0 ? 'bg-white/5' : 'hover:bg-white/5',
                  )}
                >
                  <UserAvatar name={p.name} avatarUrl={p.avatarUrl} size={18} />
                  <span className="text-text-primary">{p.name}</span>
                  {i === 0 ? (
                    <span className="ml-auto text-[10px] text-text-muted">enter</span>
                  ) : null}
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

          <div className="flex items-end gap-2 border-t border-white/10 p-3">
            <textarea
              value={draft}
              ref={composerRef}
              onChange={(e) => {
                setDraft(withEmoji(e.target.value));
                setMentionQuery(activeMentionQuery(e.target.value, e.target.selectionStart ?? 0));
                // Throttled: a keystroke is not an event worth a round trip.
                const now = Date.now();
                if (e.target.value && now - lastTypingPing.current > TYPING_PING_MS) {
                  lastTypingPing.current = now;
                  chatTyping(active);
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
              placeholder={`Message ${activeLabel}`}
              className="flex-1 resize-none rounded-xl border border-white/10 bg-transparent px-3 py-2 text-sm text-text-primary outline-none"
            />
            <span className="relative inline-flex">
              <button
                type="button"
                onClick={() => setComposeEmoji((v) => !v)}
                title="Emoji"
                className="grid h-9 w-9 place-items-center rounded-xl text-text-muted transition hover:bg-white/10 hover:text-text-primary"
              >
                <SmilePlus size={16} />
              </button>
              {composeEmoji ? (
                <>
                  <span className="fixed inset-0 z-40" onClick={() => setComposeEmoji(false)} />
                  <span className="absolute bottom-full right-0 z-50 mb-2 grid w-[292px] grid-cols-8 gap-0.5 rounded-xl border border-white/10 bg-bg-primary p-1.5 shadow-xl">
                    {COMPOSE_EMOJI.map((e) => (
                      <button
                        key={e}
                        type="button"
                        onClick={() => {
                          setDraft((d) => `${d}${e}`);
                          setComposeEmoji(false);
                        }}
                        className="rounded-lg p-1 text-[19px] leading-none hover:bg-white/10"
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
              disabled={!draft.trim() || sending}
              className="flex items-center gap-1.5 rounded-xl border border-white/10 px-3 py-2 text-sm text-text-primary disabled:opacity-40"
            >
              <Send size={14} /> Send
            </button>
          </div>
      </section>
    </div>
  );
}

export default Chat;
