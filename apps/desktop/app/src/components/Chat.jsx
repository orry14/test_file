/**
 * Chat — the desktop half of the workspace: team channels, DMs, and the threads
 * of sessions teammates have shared. Same data and same server-side door as the
 * web; only the transport differs (device signature, not a JWT).
 *
 * IPC contract (electron/sync.cjs via preload):
 *   window.tokenAPI.chatInbox() -> [{ threadKey, threadKind, preview, unread, peerId? }]
 *   window.tokenAPI.chatThread({ threadKey, after }) -> [message]
 *   window.tokenAPI.chatPost({ threadKey, text }) -> message
 *   window.tokenAPI.chatMarkRead({ threadKey })
 *
 * Poll cadences match the web: 8s on the open thread, 30s on the inbox.
 *
 * Usage: <Chat initialArg={nav.arg} />
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Hash, Users2, Terminal, Send } from 'lucide-react';
import { WinHeader } from './WinChrome.jsx';

const THREAD_POLL_MS = 8000;
const INBOX_POLL_MS = 30000;
const ORG_CHANNEL = 'channel:org';

const cursorOf = (m) => `${m.createdAt}|${m.id}`;

function KindIcon({ kind }) {
  if (kind === 'dm') return <Users2 size={14} strokeWidth={2} />;
  if (kind === 'session') return <Terminal size={14} strokeWidth={2} />;
  return <Hash size={14} strokeWidth={2} />;
}

function labelOf(row) {
  if (row.threadKey === ORG_CHANNEL) return 'General';
  if (row.threadKind === 'dm') return 'Direct message';
  if (row.threadKind === 'session') return 'Shared session';
  return row.threadKey.replace(/^channel:/, '');
}

export default function Chat({ initialArg }) {
  const [inbox, setInbox] = useState([]);
  const [active, setActive] = useState(initialArg || ORG_CHANNEL);
  const [messages, setMessages] = useState([]);
  const [draft, setDraft] = useState('');
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const [names, setNames] = useState({});
  const cursorRef = useRef(undefined);
  const bottomRef = useRef(null);

  // Names for message authors. Ids are unreadable, and the members list is
  // already a device read every other screen makes.
  useEffect(() => {
    if (!window.tokenAPI || !window.tokenAPI.syncMembersList) return undefined;
    let alive = true;
    window.tokenAPI
      .syncMembersList()
      .then((res) => {
        if (!alive || !res || !Array.isArray(res.members)) return;
        const map = {};
        for (const m of res.members) if (m && m.id) map[m.id] = m.name || m.email || 'Someone';
        setNames(map);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    if (!window.tokenAPI || !window.tokenAPI.chatInbox) return undefined;
    let alive = true;
    const load = () => {
      window.tokenAPI
        .chatInbox()
        .then((rows) => {
          if (alive && Array.isArray(rows)) setInbox(rows);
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
    if (!window.tokenAPI || !window.tokenAPI.chatThread) return undefined;
    let alive = true;
    cursorRef.current = undefined;
    setMessages([]);
    setError('');

    const tail = () => {
      window.tokenAPI
        .chatThread({ threadKey: active, after: cursorRef.current })
        .then((rows) => {
          if (!alive || !Array.isArray(rows) || rows.length === 0) return;
          cursorRef.current = cursorOf(rows[rows.length - 1]);
          setMessages((prev) => {
            const seen = new Set(prev.map((m) => m.id));
            return [...prev, ...rows.filter((m) => !seen.has(m.id))];
          });
        })
        .catch(() => {});
    };

    tail();
    window.tokenAPI.chatMarkRead?.({ threadKey: active });
    const id = setInterval(tail, THREAD_POLL_MS);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [active]);

  useEffect(() => {
    const el = bottomRef.current;
    if (el) el.scrollIntoView({ block: 'end' });
  }, [messages.length]);

  const send = useCallback(async () => {
    const text = draft.trim();
    if (!text || sending || !window.tokenAPI?.chatPost) return;
    setSending(true);
    const res = await window.tokenAPI.chatPost({ threadKey: active, text });
    setSending(false);
    if (!res || res.error) {
      setError((res && res.error) || 'That message did not send.');
      return;
    }
    setMessages((prev) => (prev.some((m) => m.id === res.id) ? prev : [...prev, res]));
    setDraft('');
    setError('');
  }, [draft, active, sending]);

  const activeRow = inbox.find((r) => r.threadKey === active);
  const activeLabel = activeRow ? labelOf(activeRow) : active === ORG_CHANNEL ? 'General' : active;

  return (
    <section className="card chat-win">
      <WinHeader title="Chat" subtitle={activeLabel} eyebrow="Your team" />

      <div className="ch-body">
        <aside className="ch-list">
          {inbox.length === 0 ? <p className="panel-sub">No conversations yet.</p> : null}
          {inbox.map((row) => (
            <button
              key={row.threadKey}
              type="button"
              className={`ch-item${row.threadKey === active ? ' on' : ''}`}
              onClick={() => setActive(row.threadKey)}
            >
              <KindIcon kind={row.threadKind} />
              <span className="ch-item-body">
                <span className="ch-item-title">
                  {labelOf(row)}
                  {row.unread ? <span className="ch-dot" /> : null}
                </span>
                <span className="ch-item-preview">{row.preview}</span>
              </span>
            </button>
          ))}
        </aside>

        <div className="ch-thread">
          <div className="ch-messages">
            {messages.length === 0 && !error ? (
              <p className="panel-sub">Nothing here yet — say the first thing.</p>
            ) : null}
            {messages.map((m) => (
              <div key={m.id} className="ch-msg">
                <span className="ch-msg-who">{names[m.fromId] || 'Someone'}</span>
                <span className="ch-msg-text">{m.text}</span>
              </div>
            ))}
            <div ref={bottomRef} />
          </div>

          {error ? <div className="ps-error ch-error">{error}</div> : null}

          <div className="ch-compose">
            <textarea
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              rows={2}
              placeholder={`Message ${activeLabel}`}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  send();
                }
              }}
            />
            <button type="button" className="ch-send" onClick={send} disabled={!draft.trim() || sending}>
              <Send size={14} strokeWidth={2} /> Send
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}
