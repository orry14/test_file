/**
 * Chat — team channels, direct messages, and the threads of sessions teammates
 * have shared. Same data and same server-side door as the web.
 *
 * IPC contract (electron/sync.cjs via preload):
 *   window.tokenAPI.chatDirectory() -> { channels[], people[], sessions[] }
 *   window.tokenAPI.chatThread({ threadKey, after }) -> [message]
 *   window.tokenAPI.chatPost({ threadKey, text }) -> message
 *   window.tokenAPI.chatMarkRead({ threadKey })
 *
 * The DIRECTORY is what makes this usable: channels come from the teams you are
 * on and people from who you may message, so both lists are populated before
 * anyone has posted anything. An inbox alone would show an empty app forever.
 *
 * Poll cadences match the web: 8s on the open thread, 30s on the directory.
 *
 * Usage: <Chat initialArg={nav.arg} />
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Hash, Send, Terminal, Search } from 'lucide-react';
import { openChatSocket } from '../lib/chatSocket.js';
import { activeMentionQuery, applyMention, splitMentions } from '../lib/mentions.js';

/** Safety net only — the socket is the delivery path. */
// The chat avatar. `.ch-avatar` and its `sm` / `ghost` variants were already in
// the stylesheet — the component that renders them was not, so every screen
// that showed a person crashed with "Avatar is not defined". Kept local rather
// than shared with People.jsx: that one is initials-only on `.tms-avatar`, a
// different CSS contract, and merging them would restyle the roster.
// What to say when the directory could not be read. Each cause has a different
// answer for the member, and "not switched on yet" was true for none of them.
const OFF_COPY = {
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
const offCopy = (state) => OFF_COPY[state] || null;

function Avatar({ name, avatarUrl, small, className }) {
  const cls = `ch-avatar${small ? ' sm' : ''}${className ? ` ${className}` : ''}`;
  if (avatarUrl) return <img className={cls} src={avatarUrl} alt="" />;
  return <span className={cls}>{initialsOf(name)}</span>;
}

const STREAM_FALLBACK_MS = 60000;
/** A typing bubble fades on its own; no 'stopped' signal is trusted. */
const TYPING_TTL_MS = 4000;
const TYPING_PING_MS = 2500;
const DIRECTORY_POLL_MS = 30000;
/** Consecutive messages from one person within this window share a header. */
const GROUP_WINDOW_MS = 5 * 60 * 1000;

const cursorOf = (m) => `${m.createdAt}|${m.id}`;

const initialsOf = (name) =>
  String(name || '?')
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0])
    .join('')
    .toUpperCase();

function timeOf(iso) {
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? ''
    : d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

function dayOf(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const today = new Date();
  const isToday = d.toDateString() === today.toDateString();
  const yest = new Date(today);
  yest.setDate(today.getDate() - 1);
  if (isToday) return 'Today';
  if (d.toDateString() === yest.toDateString()) return 'Yesterday';
  return d.toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' });
}

/** One sidebar row — a channel, a person, or a shared session. */
function Row({ icon, label, preview, unread, active, onClick }) {
  return (
    <button type="button" className={`ch-row${active ? ' on' : ''}`} onClick={onClick}>
      <span className="ch-row-icon">{icon}</span>
      <span className="ch-row-body">
        <span className={`ch-row-label${unread ? ' unread' : ''}`}>{label}</span>
        {preview ? <span className="ch-row-preview">{preview}</span> : null}
      </span>
      {unread ? <span className="ch-row-dot" /> : null}
    </button>
  );
}

export default function Chat({ initialArg }) {
  const [dir, setDir] = useState({ channels: [], people: [], sessions: [], me: null });
  // No hardcoded channel key: reserved channels are namespaced per org
  // (`channel:<orgId>:org`), so a constant here would name another tenant's
  // channel or none at all. The directory supplies the default.
  const [active, setActive] = useState(initialArg || '');
  // loading -> ready | outdated | not-connected | unreachable. Every one of
  // these used to be 'off', which rendered as "chat is not switched on yet" —
  // copy describing a switch nobody can flip, when the answer is usually
  // "update the app" or "connect this app to your team".
  const [dirState, setDirState] = useState('loading');
  const [typists, setTypists] = useState({});
  const [online, setOnline] = useState(new Set());
  const socketRef = useRef(null);
  const lastTypingPing = useRef(0);
  const [mentionQuery, setMentionQuery] = useState(null);
  const composerRef = useRef(null);
  const [messages, setMessages] = useState([]);
  const [draft, setDraft] = useState('');
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const [filter, setFilter] = useState('');
  const [me, setMe] = useState(null);
  const cursorRef = useRef(undefined);
  const listRef = useRef(null);
  const activeRef = useRef(active);

  useEffect(() => {
    activeRef.current = active;
  }, [active]);

  // Who am I — so my own messages can read as mine.
  useEffect(() => {
    if (!window.tokenAPI || !window.tokenAPI.syncStatus) return undefined;
    let alive = true;
    window.tokenAPI
      .syncStatus()
      .then((s) => {
        if (alive && s && s.memberId) setMe(s.memberId);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    // An older build has no chat IPC at all — the member needs a new version,
    // not an administrator.
    if (!window.tokenAPI || !window.tokenAPI.chatDirectory) {
      setDirState('outdated');
      return undefined;
    }
    let alive = true;
    const load = () => {
      window.tokenAPI
        .chatDirectory()
        .then((d) => {
          if (!alive) return;
          // A directory we could actually read always carries the arrays. Null
          // or a shapeless answer means we could not reach it — which must not
          // render as "you have no channels", the one reading that is false.
          if (d && d.unavailable === 'not-connected') {
            setDirState('not-connected');
            return;
          }
          if (!d || !Array.isArray(d.channels)) {
            setDirState('unreachable');
            return;
          }
          setDirState('ready');
          setActive((cur) => cur || d.channels[0]?.threadKey || '');
          setDir({
            channels: d.channels,
            people: Array.isArray(d.people) ? d.people : [],
            sessions: Array.isArray(d.sessions) ? d.sessions : [],
            me: d.me || null,
          });
        })
        .catch(() => {
          if (alive) setDirState('off');
        });
    };
    load();
    const id = setInterval(load, DIRECTORY_POLL_MS);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, []);

  useEffect(() => {
    if (!active) return undefined;
    if (!window.tokenAPI || !window.tokenAPI.chatThread) return undefined;
    let alive = true;
    let timer = 0;
    cursorRef.current = undefined;
    setMessages([]);
    setError('');
    // A draft belongs to the thread it was typed in.
    setDraft('');

    const tail = (first) => {
      window.tokenAPI
        .chatThread({ threadKey: active, after: cursorRef.current })
        .then((rows) => {
          if (!alive || !Array.isArray(rows) || rows.length === 0) return;
          cursorRef.current = cursorOf(rows[rows.length - 1]);
          if (!first) window.tokenAPI.chatMarkRead?.({ threadKey: active });
          setMessages((prev) => {
            const seen = new Set(prev.map((m) => m.id));
            return [...prev, ...rows.filter((m) => !seen.has(m.id))].sort((a, b) =>
              a.createdAt === b.createdAt
                ? a.id.localeCompare(b.id)
                : a.createdAt.localeCompare(b.createdAt),
            );
          });
        })
        .catch(() => {
          if (alive) clearInterval(timer);
        });
    };

    tail(true);
    window.tokenAPI.chatMarkRead?.({ threadKey: active });

    // Live, not polled. The socket says WHEN to read; the cursor read above is
    // still what fetches, so a dropped frame costs nothing. The slow interval
    // is a safety net for a socket that dies quietly, not the delivery path.
    const socket = openChatSocket({
      onReady: () => tail(false),
      onMessage: (threadKey) => {
        if (threadKey === activeRef.current) tail(false);
      },
      onAgentAsked: (message) => {
        // Only MY machine answers MY question — every teammate sees the same
        // message, and if each answered we would get N answers on N people's
        // tokens. main no-ops unless fromId is me.
        window.tokenAPI?.chatAgentAnswer?.({ message })?.catch?.(() => {});
      },
      onTyping: (threadKey, userId) => {
        if (threadKey !== activeRef.current) return;
        setTypists((prev) => ({ ...prev, [userId]: Date.now() }));
      },
      onPresence: (ids) => setOnline(new Set(ids)),
    });
    socketRef.current = socket;
    timer = setInterval(() => tail(false), STREAM_FALLBACK_MS);
    return () => {
      alive = false;
      clearInterval(timer);
      socketRef.current = null;
      socket.close();
    };
  }, [active]);

  // A typing bubble is only true for a moment; expire it rather than trust a
  // 'stopped typing' signal that may never arrive from a closed window.
  useEffect(() => {
    const id = setInterval(() => {
      setTypists((prev) => {
        const cutoff = Date.now() - TYPING_TTL_MS;
        const next = Object.fromEntries(Object.entries(prev).filter(([, at]) => at > cutoff));
        return Object.keys(next).length === Object.keys(prev).length ? prev : next;
      });
    }, 1000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages.length]);

  const send = useCallback(async () => {
    const text = draft.trim();
    if (!text || sending || !window.tokenAPI?.chatPost) return;
    setSending(true);
    const sentTo = active;
    const res = await window.tokenAPI.chatPost({ threadKey: sentTo, text });
    setSending(false);
    if (!res || res.error) {
      setError((res && res.error) || 'That message did not send.');
      return;
    }
    if (activeRef.current !== sentTo) return;
    setMessages((prev) => (prev.some((m) => m.id === res.id) ? prev : [...prev, res]));
    setDraft('');
    setError('');
  }, [draft, active, sending]);

  // An agent is not on the roster; looking it up there would render its id.
  const AGENT_PREFIX = 'agent:';
  const mentionable = useMemo(() => {
    if (mentionQuery === null) return [];
    const q = mentionQuery.toLowerCase();
    return dir.people.filter((p) => !q || p.name.toLowerCase().includes(q)).slice(0, 6);
  }, [dir.people, mentionQuery]);

  const pickMention = useCallback(
    (name, userId) => {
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

  // `people` excludes the reader — you cannot DM yourself — so your own photo
  // is not in there and your messages rendered as the initial of "You".
  const avatarOf = useCallback(
    (userId) => {
      if (dir.me && userId === dir.me.userId) return dir.me.avatarUrl || '';
      return dir.people.find((p) => p.userId === userId)?.avatarUrl || '';
    },
    [dir.people, dir.me],
  );

  const nameOf = useCallback(
    (userId) => {
      if (userId.startsWith(AGENT_PREFIX)) return 'Ropeteam';
      if (me && userId === me) return 'You';
      if (dir.me && userId === dir.me.userId) return 'You';
      return dir.people.find((p) => p.userId === userId)?.name || 'Someone';
    },
    [dir.people, me],
  );

  const q = filter.trim().toLowerCase();
  const channels = useMemo(
    () => dir.channels.filter((c) => !q || c.name.toLowerCase().includes(q)),
    [dir.channels, q],
  );
  const people = useMemo(
    () => dir.people.filter((p) => !q || p.name.toLowerCase().includes(q)),
    [dir.people, q],
  );

  const activePerson = useMemo(
    () => dir.people.find((p) => p.threadKey === active) || null,
    [dir, active],
  );

  const activeTitle = useMemo(() => {
    const ch = dir.channels.find((c) => c.threadKey === active);
    if (ch) return `# ${ch.name}`;
    const person = dir.people.find((p) => p.threadKey === active);
    if (person) return person.name;
    if (active.startsWith('session:')) return 'Shared session';
    return 'Chat';
  }, [dir, active]);

  // Group consecutive messages from one person so the transcript reads as a
  // conversation rather than a stack of identical rows.
  const grouped = useMemo(() => {
    const out = [];
    let lastDay = '';
    messages.forEach((m, i) => {
      const day = dayOf(m.createdAt);
      if (day !== lastDay) {
        out.push({ kind: 'day', id: `d-${m.id}`, label: day });
        lastDay = day;
      }
      const prev = messages[i - 1];
      const sameAuthor = prev && prev.fromId === m.fromId;
      const close =
        prev && Math.abs(Date.parse(m.createdAt) - Date.parse(prev.createdAt)) < GROUP_WINDOW_MS;
      out.push({ kind: 'msg', id: m.id, msg: m, head: !(sameAuthor && close && day === lastDay) });
    });
    return out;
  }, [messages]);

  return (
    <section className="chat-page">
      <aside className="ch-side">
        <div className="ch-search">
          <Search size={13} strokeWidth={2} />
          <input
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="Find a channel or person"
          />
        </div>

        <p className="ch-group">Channels</p>
        {dirState === 'loading' ? <p className="ch-empty-note">Loading…</p> : null}
        {offCopy(dirState) ? (
          <p className="ch-empty-note">{offCopy(dirState).short}</p>
        ) : null}
        {dirState === 'ready' && channels.length === 0 ? (
          <p className="ch-empty-note">No channels</p>
        ) : null}
        {channels.map((c) => (
          <Row
            key={c.threadKey}
            icon={<Hash size={14} strokeWidth={2} />}
            label={c.name}
            preview={c.preview}
            unread={c.unread}
            active={c.threadKey === active}
            onClick={() => setActive(c.threadKey)}
          />
        ))}

        <p className="ch-group">Direct messages</p>
        {dirState === 'ready' && people.length === 0 ? (
          <p className="ch-empty-note">No teammates yet</p>
        ) : null}
        {people.map((p) => (
          <Row
            key={p.threadKey}
            icon={
              <span className="ch-avatar-wrap">
                <Avatar name={p.name} avatarUrl={p.avatarUrl} small />
                {online.has(p.userId) ? <span className="ch-online" title="Online now" /> : null}
              </span>
            }
            label={p.name}
            preview={p.preview}
            unread={p.unread}
            active={p.threadKey === active}
            onClick={() => setActive(p.threadKey)}
          />
        ))}

        {dir.sessions.length > 0 ? (
          <>
            <p className="ch-group">Shared sessions</p>
            {dir.sessions.map((s) => (
              <Row
                key={s.threadKey}
                icon={<Terminal size={14} strokeWidth={2} />}
                label="Shared session"
                preview={s.preview}
                unread={s.unread}
                active={s.threadKey === active}
                onClick={() => setActive(s.threadKey)}
              />
            ))}
          </>
        ) : null}
      </aside>

      <div className="ch-main">
        <header className="ch-head">
          {activePerson ? (
            <span className="ch-head-who">
              <span className="ch-avatar-wrap">
                <Avatar name={activePerson.name} avatarUrl={activePerson.avatarUrl} small />
                {online.has(activePerson.userId) ? <span className="ch-online" /> : null}
              </span>
              <h2>{activeTitle}</h2>
              {/* The dot alone is a 7px cue nobody finds. Say the word too. */}
              {online.has(activePerson.userId) ? (
                <span className="ch-head-status">Online</span>
              ) : null}
            </span>
          ) : (
            <h2>{activeTitle}</h2>
          )}
        </header>

        <div className="ch-messages" ref={listRef}>
          {offCopy(dirState) ? (
            <div className="ch-empty">
              <p className="ch-empty-title">{offCopy(dirState).title}</p>
              <p className="ch-empty-sub">{offCopy(dirState).sub}</p>
            </div>
          ) : null}
          {dirState === 'ready' && grouped.length === 0 && !error ? (
            <div className="ch-empty">
              {/* No title here: the header already says who this is with, and
                  printing it again read as a bug. */}
              <p className="ch-empty-sub">
                This is the beginning of the conversation. Say the first thing.
              </p>
            </div>
          ) : null}

          {grouped.map((row) =>
            row.kind === 'day' ? (
              <div key={row.id} className="ch-day">
                <span>{row.label}</span>
              </div>
            ) : (
              <div key={row.id} className={`ch-msg${row.head ? ' head' : ''}`}>
                {row.head ? (
                  <Avatar
                    name={nameOf(row.msg.fromId)}
                    avatarUrl={avatarOf(row.msg.fromId)}
                  />
                ) : (
                  <span className="ch-avatar ghost" />
                )}
                <span className="ch-msg-body">
                  {row.head ? (
                    <span className="ch-msg-meta">
                      <span className="ch-msg-who">{nameOf(row.msg.fromId)}</span>
                      {row.msg.fromId.startsWith(AGENT_PREFIX) ? (
                        <span className="ch-agent">agent</span>
                      ) : null}
                      <span className="ch-msg-time">{timeOf(row.msg.createdAt)}</span>
                    </span>
                  ) : null}
                  <span className="ch-msg-text">
                    {splitMentions(row.msg.text).map((part, i) =>
                      part.kind === 'mention' ? (
                        <span
                          key={i}
                          className={`ch-mention${part.userId === me ? ' me' : ''}`}
                        >
                          {part.text}
                        </span>
                      ) : (
                        <React.Fragment key={i}>{part.text}</React.Fragment>
                      ),
                    )}
                  </span>
                </span>
              </div>
            ),
          )}
        </div>

        {error ? <div className="ps-error ch-error">{error}</div> : null}

        {mentionable.length > 0 ? (
          <div className="ch-mentionbox">
            {mentionable.map((p, i) => (
              <button
                key={p.userId}
                type="button"
                className={`ch-mentionrow${i === 0 ? ' on' : ''}`}
                onMouseDown={(e) => {
                  // mousedown, not click: the textarea blurs first on click and
                  // the caret we need is already gone by then.
                  e.preventDefault();
                  pickMention(p.name, p.userId);
                }}
              >
                <Avatar name={p.name} avatarUrl={p.avatarUrl} small />
                <span>{p.name}</span>
                {i === 0 ? <span className="ch-mentionhint">enter</span> : null}
              </button>
            ))}
          </div>
        ) : null}

        {Object.keys(typists).length > 0 ? (
          <p className="ch-typing">
            {Object.keys(typists).map((id) => nameOf(id)).join(', ')}{' '}
            {Object.keys(typists).length === 1 ? 'is' : 'are'} typing…
          </p>
        ) : null}

        <div className="ch-compose">
          <textarea
            value={draft}
            ref={composerRef}
            onChange={(e) => {
              setDraft(e.target.value);
              setMentionQuery(activeMentionQuery(e.target.value, e.target.selectionStart ?? 0));
              // Throttled: a keystroke is not worth a frame each.
              const now = Date.now();
              if (e.target.value && now - lastTypingPing.current > TYPING_PING_MS) {
                lastTypingPing.current = now;
                socketRef.current?.typing(active);
              }
            }}
            rows={1}
            placeholder={offCopy(dirState) ? offCopy(dirState).short : `Message ${activeTitle}`}
            disabled={Boolean(offCopy(dirState))}
            onKeyDown={(e) => {
              if (mentionable.length > 0 && (e.key === 'Enter' || e.key === 'Tab')) {
                // The picker owns Enter while open, or the first @ would send
                // a half-typed name instead of choosing someone.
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
                send();
              }
            }}
          />
          <button
            type="button"
            className="ch-send"
            onClick={send}
            disabled={!draft.trim() || sending || Boolean(offCopy(dirState))}
          >
            <Send size={14} strokeWidth={2} />
          </button>
        </div>
      </div>
    </section>
  );
}
