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
import { Hash, Send, Terminal, Search } from 'lucide-react';
import { UserAvatar } from '@components/UserAvatar';
import { useAppDispatch, useAppSelector } from '@store/store';
import { fetchRoster, selectRoster } from '@store/slices/teamsSlice';
import { selectCurrentUser } from '@store/slices/userSlice';
import { openChatSocket, type ChatSocket } from '@services/chatSocket';
import { activeMentionQuery, applyMention, splitMentions } from '@services/mentions';
import { chatApi, chatCursorOf, type ApiChatDirectory, type ApiChatMessage } from '@services/api';

/** Safety net only — the stream is the delivery path. */
const STREAM_FALLBACK_MS = 60_000;
/** A typing bubble fades on its own; no "stopped" signal is trusted. */
const TYPING_TTL_MS = 4_000;
/** At most one typing ping per this interval, however fast someone types. */
const TYPING_PING_MS = 2_500;
const INBOX_POLL_MS = 30_000;

const EMPTY_DIRECTORY: ApiChatDirectory = { channels: [], people: [], sessions: [] };

function timeOf(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? ''
    : d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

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
  const lastTypingPing = useRef(0);
  // The `@partial` being typed, or null when the picker should be closed.
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const socketRef = useRef<ChatSocket | null>(null);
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
  const nameOf = useCallback(
    (userId: string): string => {
      if (userId.startsWith(AGENT_PREFIX)) return 'Ropeteam';
      if (me && userId === me.id) return 'You';
      return roster.find((m) => m.id === userId)?.name ?? 'Someone';
    },
    [roster, me],
  );

  useEffect(() => {
    dispatch(fetchRoster());
  }, [dispatch]);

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

    const tail = (first: boolean) => {
      chatApi
        .threadMessages(active, first ? undefined : cursor)
        .then((rows) => {
          if (!alive || rows.length === 0) return;
          cursor = chatCursorOf(rows[rows.length - 1]);
          // Keep the server cursor moving while the thread is on screen, or
          // the row you are reading stays marked unread in your own inbox.
          if (!first) chatApi.markThreadRead(active).catch(() => {});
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
    chatApi.markThreadRead(active).catch(() => {});

    // Live, not polled. The stream says WHEN to read; the cursor read above is
    // still what actually fetches, so a dropped frame costs nothing — the next
    // event or reconnect picks it up. The slow interval underneath is a safety
    // net for a stream that dies without telling us, not the delivery path.
    const socket = openChatSocket({
      onReady: () => tail(false),
      onMessage: (threadKey) => {
        if (threadKey === activeRef.current) tail(false);
      },
      onTyping: (threadKey, userId) => {
        if (threadKey !== activeRef.current) return;
        setTypists((prev) => ({ ...prev, [userId]: Date.now() }));
      },
      onPresence: (ids) => setOnline(new Set(ids)),
    });
    socketRef.current = socket;
    timer = window.setInterval(() => tail(false), STREAM_FALLBACK_MS);
    return () => {
      alive = false;
      window.clearInterval(timer);
      socketRef.current = null;
      socket.close();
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

      <section className="flex min-h-0 flex-col">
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

          <div ref={listRef} className="flex-1 overflow-y-auto px-5 py-4">
            {messages.length === 0 && !error ? (
              <p className="n-p2 text-text-secondary">Nothing here yet — say the first thing.</p>
            ) : null}
            {messages.map((m) => (
              <div key={m.id} className="mb-3 flex flex-col">
                <span className="flex items-baseline gap-2">
                  <span className="text-sm text-text-primary">{nameOf(m.fromId)}</span>
                  {m.fromId.startsWith(AGENT_PREFIX) ? (
                    <span className="rounded bg-primary/15 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-primary">
                      agent
                    </span>
                  ) : null}
                  <span className="text-xs text-text-secondary">{timeOf(m.createdAt)}</span>
                </span>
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
                </span>
              </div>
            ))}
          </div>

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
                setDraft(e.target.value);
                setMentionQuery(activeMentionQuery(e.target.value, e.target.selectionStart ?? 0));
                // Throttled: a keystroke is not an event worth a round trip.
                const now = Date.now();
                if (e.target.value && now - lastTypingPing.current > TYPING_PING_MS) {
                  lastTypingPing.current = now;
                  socketRef.current?.typing(active);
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
