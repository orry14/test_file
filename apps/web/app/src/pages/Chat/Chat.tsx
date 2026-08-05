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
import { Hash, Send, Users2, Terminal } from 'lucide-react';
import { useAppDispatch, useAppSelector } from '@store/store';
import { fetchRoster, selectRoster } from '@store/slices/teamsSlice';
import { selectCurrentUser } from '@store/slices/userSlice';
import {
  chatApi,
  chatCursorOf,
  type ApiChatMessage,
  type ApiThreadInboxRow,
  type ApiThreadKind,
} from '@services/api';

const THREAD_POLL_MS = 8_000;
const INBOX_POLL_MS = 30_000;

const KIND_ICON: Record<ApiThreadKind, typeof Hash> = {
  channel: Hash,
  dm: Users2,
  session: Terminal,
};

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

  const [inbox, setInbox] = useState<ApiThreadInboxRow[]>([]);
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

  const labelOf = useCallback(
    (row: ApiThreadInboxRow): string => {
      if (row.threadKind === 'dm') return row.peerId ? nameOf(row.peerId) : 'Direct message';
      if (row.threadKey === ORG_CHANNEL) return 'General';
      if (row.threadKind === 'session') return 'Shared session';
      return row.threadKey.replace(/^channel:/, '');
    },
    [nameOf],
  );

  useEffect(() => {
    dispatch(fetchRoster());
  }, [dispatch]);

  // Inbox — slow poll, runs regardless of which thread is open.
  useEffect(() => {
    let alive = true;
    const load = () => {
      chatApi
        .inbox()
        .then((rows) => {
          if (alive) setInbox(rows);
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

  const activeRow = useMemo(
    () => inbox.find((r) => r.threadKey === active),
    [inbox, active],
  );
  const activeLabel = activeRow ? labelOf(activeRow) : active === ORG_CHANNEL ? 'General' : active;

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
          {inbox.length === 0 ? (
            <p className="n-p2 p-2 text-text-secondary">No conversations yet.</p>
          ) : null}
          {inbox.map((row) => {
            const Icon = KIND_ICON[row.threadKind] ?? Hash;
            return (
              <button
                key={row.threadKey}
                type="button"
                onClick={() => navigate(`/chat/${encodeURIComponent(row.threadKey)}`)}
                className={clsx(
                  'flex w-full items-start gap-2 rounded-xl px-3 py-2 text-left transition',
                  row.threadKey === active ? 'bg-white/10' : 'hover:bg-white/5',
                )}
              >
                <Icon size={15} className="mt-0.5 shrink-0 opacity-70" />
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-2">
                    <span className="truncate text-sm text-text-primary">{labelOf(row)}</span>
                    {row.unread ? (
                      <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-current opacity-80" />
                    ) : null}
                  </span>
                  <span className="block truncate text-xs text-text-secondary">{row.preview}</span>
                </span>
              </button>
            );
          })}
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
