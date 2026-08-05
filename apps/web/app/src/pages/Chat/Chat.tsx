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
import { useAppDispatch, useAppSelector } from '@store/store';
import { fetchRoster, selectRoster } from '@store/slices/teamsSlice';
import { selectCurrentUser } from '@store/slices/userSlice';
import { chatApi, chatCursorOf, type ApiChatDirectory, type ApiChatMessage } from '@services/api';

const THREAD_POLL_MS = 8_000;
const INBOX_POLL_MS = 30_000;

const EMPTY_DIRECTORY: ApiChatDirectory = { channels: [], people: [], sessions: [] };

const initialsOf = (name: string): string =>
  name
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0])
    .join('')
    .toUpperCase();

/** Channel keys the server provisions for every org. */
const ORG_CHANNEL = 'channel:org';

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
  const listRef = useRef<HTMLDivElement | null>(null);
  // Mirrors `active` for async callbacks that must not act on a stale thread.
  const activeRef = useRef<string>(ORG_CHANNEL);

  // react-router already decodes the path segment; decoding again would throw
  // a URIError on a malformed link and take the whole app down (no boundary).
  const active = routeKey || ORG_CHANNEL;

  const nameOf = useCallback(
    (userId: string): string => {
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
    timer = window.setInterval(() => tail(false), THREAD_POLL_MS);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [active]);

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

  const activeLabel = useMemo(() => {
    const ch = dir.channels.find((c) => c.threadKey === active);
    if (ch) return `# ${ch.name}`;
    const person = dir.people.find((p) => p.threadKey === active);
    if (person) return person.name;
    if (active.startsWith('session:')) return 'Shared session';
    return 'Chat';
  }, [dir, active]);

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-1">
        <p className="eyebrow">Chat</p>
        <h1 className="h-title text-text-primary">Where the work gets talked about.</h1>
        <p className="n-p2 mt-1 text-text-secondary">
          Channels, direct messages, and the sessions your teammates have shared.
        </p>
      </div>

      <div className="grid gap-4 lg:grid-cols-[260px_1fr]">
        <aside className="glass flex max-h-[70vh] flex-col gap-1 overflow-y-auto rounded-2xl p-3">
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
              <span className="grid h-5 w-5 shrink-0 place-items-center rounded bg-white/10 text-[9px] font-semibold">
                {initialsOf(p.name)}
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

        <section className="glass flex max-h-[70vh] min-h-[420px] flex-col rounded-2xl">
          <header className="border-b border-white/10 px-5 py-3">
            <p className="text-sm text-text-primary">{activeLabel}</p>
          </header>

          <div ref={listRef} className="flex-1 overflow-y-auto px-5 py-4">
            {messages.length === 0 && !error ? (
              <p className="n-p2 text-text-secondary">Nothing here yet — say the first thing.</p>
            ) : null}
            {messages.map((m) => (
              <div key={m.id} className="mb-3 flex flex-col">
                <span className="flex items-baseline gap-2">
                  <span className="text-sm text-text-primary">{nameOf(m.fromId)}</span>
                  <span className="text-xs text-text-secondary">{timeOf(m.createdAt)}</span>
                </span>
                <span className="whitespace-pre-wrap text-sm text-text-secondary">{m.text}</span>
              </div>
            ))}
          </div>

          {error ? <p className="px-5 pb-2 text-xs text-text-secondary">{error}</p> : null}

          <div className="flex items-end gap-2 border-t border-white/10 p-3">
            <textarea
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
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
    </div>
  );
}

export default Chat;
