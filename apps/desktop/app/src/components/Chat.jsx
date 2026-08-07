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
 * Delivery is the socket; the thread and directory polls underneath are slow
 * safety nets for a stream that dies quietly, matching the web.
 *
 * Usage: <Chat initialArg={nav.arg} />
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Hash, Send, Terminal, Search, SmilePlus, X, MessageSquare, Pencil, Trash2 } from 'lucide-react';
import { subscribeChat, chatTyping } from '../lib/chatSocket.js';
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

// A short, fixed set. A full emoji keyboard is a different feature; these are
// the ones a team actually uses on a work message, and any of them is one tap.
// Typed shortcuts, converted on the fly the way every chat app does. Kept
// short and unambiguous: ":/" and ":P" are more often punctuation than a face.
const EMOTICONS = [
  [':)', '🙂'], [':-)', '🙂'], [':D', '😄'], [':-D', '😄'],
  [';)', '😉'], [';-)', '😉'], [':(', '🙁'], [':-(', '🙁'],
  [':o', '😮'], [':O', '😮'], [":'(", '😢'], ['<3', '❤️'],
  [':+1:', '👍'], [':thumbsup:', '👍'], [':tada:', '🎉'], [':fire:', '🔥'],
];

/** Convert a trailing emoticon once it is complete and followed by a boundary. */
function withEmoji(text) {
  let out = text;
  for (const [from, to] of EMOTICONS) {
    // Only when it stands alone, so a URL like http://x :) is untouched but
    // "smile:)" does not silently convert either.
    out = out.split(` ${from}`).join(` ${to}`);
    if (out.startsWith(from)) out = to + out.slice(from.length);
  }
  return out;
}

// A picker for the composer, wider than the reaction set — this is for saying
// something, not for tallying.
const COMPOSE_EMOJI = [
  '🙂', '😄', '😉', '😅', '🙁', '😮', '😢', '🤔',
  '👍', '🙏', '👏', '🎉', '🔥', '🚀', '✅', '❌',
  '❤️', '👀', '💡', '⚠️', '📌', '⏰', '☕', '🐛',
];

/**
 * A short chime for an arriving message, synthesised rather than shipped as an
 * asset: two quick notes through WebAudio, no file to bundle or fail to load.
 *
 * Deliberately quiet and deliberately narrow — it fires only for a message from
 * SOMEONE ELSE, and never for your own echo, a reaction, or a backfill on first
 * load. A sound for your own message is the fastest way to get muted forever.
 */
let audioCtx = null;
function chime() {
  try {
    const Ctor = window.AudioContext || window.webkitAudioContext;
    if (!Ctor) return;
    audioCtx = audioCtx || new Ctor();
    if (audioCtx.state === 'suspended') void audioCtx.resume();
    const now = audioCtx.currentTime;
    [880, 1174.7].forEach((freq, i) => {
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      const at = now + i * 0.09;
      gain.gain.setValueAtTime(0, at);
      gain.gain.linearRampToValueAtTime(0.055, at + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.16);
      osc.connect(gain).connect(audioCtx.destination);
      osc.start(at);
      osc.stop(at + 0.18);
    });
  } catch {
    /* no audio device, or the tab has never been interacted with */
  }
}

const QUICK_EMOJI = ['👍', '🎉', '✅', '👀', '🙏', '😄', '🚀', '❤️'];

/**
 * Slack's shape: the ACTIONS are a toolbar that appears on hover at the top
 * right of the message, and only the reaction PILLS sit under the text. A
 * permanent "Reply" under every line puts a control where content belongs and
 * doubles the height of a one-word message.
 */
function HoverActions({ msg, onReact, onOpenThread, pickerOpen, onTogglePicker, mine, onEdit, onDelete }) {
  return (
    <span className="ch-actions">
      {QUICK_EMOJI.slice(0, 3).map((e) => (
        <button key={e} type="button" title={`React ${e}`} onClick={() => onReact(msg.id, e)}>
          {e}
        </button>
      ))}
      <span className="ch-react-wrap">
        <button type="button" title="React" onClick={onTogglePicker}>
          <SmilePlus size={14} strokeWidth={2} />
        </button>
        {pickerOpen ? (
          <>
            <span className="ch-menu-scrim" onClick={onTogglePicker} />
            <span className="ch-emoji-menu below">
              {QUICK_EMOJI.map((e) => (
                <button key={e} type="button" onClick={() => onReact(msg.id, e)}>
                  {e}
                </button>
              ))}
            </span>
          </>
        ) : null}
      </span>
      <button type="button" title="Reply in thread" onClick={() => onOpenThread(msg)}>
        <MessageSquare size={14} strokeWidth={2} />
      </button>
      {/* Yours only. The server checks the stored author too — this just keeps
          the buttons off other people's messages. */}
      {mine ? (
        <>
          <button type="button" title="Edit" onClick={() => onEdit(msg)}>
            <Pencil size={13} strokeWidth={2} />
          </button>
          <button type="button" title="Delete" onClick={() => onDelete(msg)}>
            <Trash2 size={13} strokeWidth={2} />
          </button>
        </>
      ) : null}
    </span>
  );
}

/** Pills and the reply count — content, so shown whenever they exist. */
function MessageMarks({ msg, onReact, onOpenThread, nameOf }) {
  const reactions = msg.reactions || [];
  if (!reactions.length && !msg.replyCount) return null;
  return (
    <span className="ch-msg-foot">
      {reactions.map((r) => (
        <button
          key={r.emoji}
          type="button"
          className={`ch-pill${r.mine ? ' mine' : ''}`}
          onClick={() => onReact(msg.id, r.emoji)}
          title={(r.userIds || []).map((id) => nameOf(id)).join(', ') || 'React'}
        >
          <span className="ch-pill-emoji">{r.emoji}</span>
          {r.count}
        </button>
      ))}
      {msg.replyCount ? (
        <button type="button" className="ch-reply-count" onClick={() => onOpenThread(msg)}>
          {msg.replyCount} {msg.replyCount === 1 ? 'reply' : 'replies'}
        </button>
      ) : null}
    </span>
  );
}

function Avatar({ name, avatarUrl, small, className }) {
  const cls = `ch-avatar${small ? ' sm' : ''}${className ? ` ${className}` : ''}`;
  if (avatarUrl) return <img className={cls} src={avatarUrl} alt="" />;
  return <span className={cls}>{initialsOf(name)}</span>;
}

const STREAM_FALLBACK_MS = 60000;
/** A typing bubble fades on its own; no 'stopped' signal is trusted. */
const TYPING_TTL_MS = 4000;
const TYPING_PING_MS = 2500;
/** The stream patches the sidebar now; this only catches a silent stream death. */
const DIRECTORY_POLL_MS = 300000;
/** Told to the shell so the dock and rail badges drop at the same moment. */
const READ_EVENT = 'ropeteam:chat-read';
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

// The edit box opens with the full message already in it, so it has to be
// sized on mount, not just while typing. Cap matches the CSS max-height.
function sizeEditBox(el) {
  if (!el) return;
  el.style.height = 'auto';
  el.style.height = `${Math.min(el.scrollHeight, 140)}px`;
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
  const lastTypingPing = useRef(0);
  const [mentionQuery, setMentionQuery] = useState(null);
  const composerRef = useRef(null);
  const [messages, setMessages] = useState([]);
  // Which message's emoji picker is open, which message's replies are being
  // read, and those replies. A thread is a view OF the same conversation, so it
  // reuses the door, the socket and the composer rather than owning any.
  const [pickerFor, setPickerFor] = useState(null);
  const [composeEmoji, setComposeEmoji] = useState(false);
  const [replyDraft, setReplyDraft] = useState('');
  const [threadLoading, setThreadLoading] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [editDraft, setEditDraft] = useState('');
  const meRef = useRef('');
  const threadParentRef = useRef(null);
  const dirReloadRef = useRef(null);
  const [threadParent, setThreadParent] = useState(null);
  const [replies, setReplies] = useState([]);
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

  const dirRef = useRef(dir);
  useEffect(() => {
    dirRef.current = dir;
  }, [dir]);

  // The stream carries the message, so the sidebar patches itself instead of
  // re-fetching the whole directory (avatars and all) on every arrival. The
  // preview mirrors the server's cut. A thread the directory has no row for
  // yet still needs the full fetch.
  const patchDirectory = useCallback((threadKey, message) => {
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
    const mine = !!meRef.current && message.fromId === meRef.current;
    const unread = !mine && threadKey !== activeRef.current;
    const preview = String(message.text || '').slice(0, 140);
    const patchRow = (row) =>
      row.threadKey === threadKey
        ? { ...row, unread, preview, lastMessageAt: message.createdAt }
        : row;
    setDir((prev) => ({
      ...prev,
      channels: prev.channels.map(patchRow),
      // Most recent first, mirroring the server's sort — the conversation you
      // are having floats up the moment the message lands.
      people: prev.people.map(patchRow).sort((a, b) => {
        if (a.lastMessageAt && b.lastMessageAt) return b.lastMessageAt.localeCompare(a.lastMessageAt);
        if (a.lastMessageAt) return -1;
        if (b.lastMessageAt) return 1;
        return String(a.name || '').localeCompare(String(b.name || ''));
      }),
      // Session rows keep their unread flag: nothing clears it locally, so
      // setting it here would light a dot that never goes out.
      sessions: prev.sessions.map((s) =>
        s.threadKey === threadKey
          ? { ...s, preview, lastMessageAt: message.createdAt }
          : s,
      ),
    }));
  }, []);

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
    dirReloadRef.current = load;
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

    const markRead = (threadKey) => {
    window.tokenAPI?.chatMarkRead?.({ threadKey });
    // Clear the dot NOW. It is fed by the directory, which only refreshed on
    // its timer — so opening a thread left the dot sitting there and it read
    // as the click not registering.
    setDir((prev) => ({
      ...prev,
      channels: prev.channels.map((c) => (c.threadKey === threadKey ? { ...c, unread: false } : c)),
      people: prev.people.map((p) => (p.threadKey === threadKey ? { ...p, unread: false } : p)),
    }));
    // The shell drops this thread from its badge without a refetch.
    window.dispatchEvent(new CustomEvent(READ_EVENT, { detail: { threadKey } }));
  };

  const tail = (first) => {
      window.tokenAPI
        .chatThread({ threadKey: active, after: cursorRef.current })
        .then((rows) => {
          if (first) setThreadLoading(false);
          if (!alive || !Array.isArray(rows) || rows.length === 0) return;
          cursorRef.current = cursorOf(rows[rows.length - 1]);
          if (!first) markRead(active);
          setMessages((prev) => {
            const seen = new Set(prev.map((m) => m.id));
            const fresh = rows.filter((m) => !seen.has(m.id));
            // Ring only for someone else's message, and never on the first
            // load — a chime for your own echo, or for backfill when you open
            // a thread, is how a sound gets muted forever.
            if (!first && fresh.some((m) => m.fromId !== meRef.current)) chime();
            return [...prev, ...fresh].sort((a, b) =>
              a.createdAt === b.createdAt
                ? a.id.localeCompare(b.id)
                : a.createdAt.localeCompare(b.createdAt),
            );
          });
        })
        .catch(() => {
          if (first) setThreadLoading(false);
          if (alive) clearInterval(timer);
        });
    };

    tail(true);
    markRead(active);

    // Live, not polled. The socket says WHEN to read; the cursor read above is
    // still what fetches, so a dropped frame costs nothing. The slow interval
    // is a safety net for a socket that dies quietly, not the delivery path.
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
          window.tokenAPI
            ?.chatReplies?.({ threadKey, parentId: parent.id })
            .then((rows) => Array.isArray(rows) && setReplies(rows))
            .catch(() => {});
        }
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
      onReaction: (threadKey, messageId, tally) => {
        if (threadKey !== activeRef.current || !messageId) return;
        applyTally(messageId, tally, null);
      },
      // I read it somewhere else (the web, another machine) — drop the dot.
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
    });
    timer = setInterval(() => tail(false), STREAM_FALLBACK_MS);
    return () => {
      alive = false;
      clearInterval(timer);
      // Unsubscribe, never close: the connection belongs to the app, and
      // closing it here is what made presence mean "is on the Chat screen".
      unsubscribe();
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

  // Replies belong to the pane, never the main list — the socket echoes every
  // message on the thread, including ones that name a parent.
  const isTopLevel = useCallback((m) => !m.replyTo, []);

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
  const applyTally = useCallback((messageId, tally, mineDelta) => {
    const patch = (list) =>
      list.map((m) =>
        m.id === messageId
          ? {
              ...m,
              reactions: tally.map((t) => ({
                ...t,
                // The broadcast cannot carry `mine`; keep whatever this client
                // already knew, and trust our own toggle when we made it.
                mine:
                  mineDelta && mineDelta.emoji === t.emoji
                    ? mineDelta.mine
                    : (m.reactions || []).find((r) => r.emoji === t.emoji)?.mine || false,
              })),
            }
          : m,
      );
    setMessages(patch);
    setReplies(patch);
  }, []);

  const toggleReaction = useCallback(
    async (messageId, emoji) => {
      setPickerFor(null);
      if (!active) return;
      // An older build has no bridge for this at all, and returning quietly
      // here is indistinguishable from a broken button — which is how it was
      // reported. Name the actual reason.
      if (!window.tokenAPI?.chatReact) {
        setError('Reactions need a newer version of Ropeteam — update the app.');
        return;
      }
      const res = await window.tokenAPI
        .chatReact({ threadKey: active, messageId, emoji })
        .catch(() => null);
      if (!res || !Array.isArray(res.reactions)) {
        // Swallowing this made a failed reaction indistinguishable from a dead
        // button, which is exactly how it was reported.
        setError(res?.error ? `Reaction failed: ${res.error}` : 'That reaction did not stick.');
        return;
      }
      {
        applyTally(messageId, res.reactions, null);
        // The server already told us whether it is ours now.
        setMessages((list) =>
          list.map((m) => (m.id === messageId ? { ...m, reactions: res.reactions } : m)),
        );
        setReplies((list) =>
          list.map((m) => (m.id === messageId ? { ...m, reactions: res.reactions } : m)),
        );
      }
    },
    [active, applyTally],
  );

  const sendReply = useCallback(async () => {
    const text = replyDraft.trim();
    if (!text || !active || !threadParent || !window.tokenAPI?.chatPost) return;
    const res = await window.tokenAPI
      .chatPost({ threadKey: active, text, replyTo: threadParent.id })
      .catch(() => null);
    if (!res || res.error) {
      setError((res && res.error) || 'That reply did not send.');
      return;
    }
    setReplies((prev) => (prev.some((m) => m.id === res.id) ? prev : [...prev, res]));
    // The count is the server's to know, but showing it move now beats waiting
    // a poll to learn what we just did.
    setMessages((prev) =>
      prev.map((m) =>
        m.id === threadParent.id ? { ...m, replyCount: (m.replyCount || 0) + 1 } : m,
      ),
    );
    setReplyDraft('');
    setError('');
  }, [replyDraft, active, threadParent]);

  const patchMessage = useCallback((updated) => {
    const put = (list) => list.map((m) => (m.id === updated.id ? { ...m, ...updated } : m));
    setMessages(put);
    setReplies(put);
  }, []);

  const saveEdit = useCallback(async () => {
    const text = editDraft.trim();
    const id = editingId;
    if (!id || !text || !active) return;
    setEditingId(null);
    const res = await window.tokenAPI?.chatEdit?.({ threadKey: active, messageId: id, text })
      .catch(() => null);
    if (!res || res.error) {
      setError(res?.error ? `Edit failed: ${res.error}` : 'That edit did not save.');
      return;
    }
    patchMessage(res);
  }, [editDraft, editingId, active, patchMessage]);

  const removeMessage = useCallback(
    async (id) => {
      if (!active) return;
      const res = await window.tokenAPI?.chatDelete?.({ threadKey: active, messageId: id })
        .catch(() => null);
      if (!res || res.error) {
        setError(res?.error ? `Delete failed: ${res.error}` : 'That message was not deleted.');
        return;
      }
      patchMessage(res);
    },
    [active, patchMessage],
  );

  const openThread = useCallback(
    async (parent) => {
      setThreadParent(parent);
      setReplies([]);
      if (!window.tokenAPI?.chatReplies || !active) return;
      const rows = await window.tokenAPI
        .chatReplies({ threadKey: active, parentId: parent.id })
        .catch(() => null);
      setReplies(Array.isArray(rows) ? rows : []);
    },
    [active],
  );

  const avatarOf = useCallback(
    (userId, msg) => {
      if (dir.me && userId === dir.me.userId) return dir.me.avatarUrl || '';
      return dir.people.find((p) => p.userId === userId)?.avatarUrl || msg?.fromAvatarUrl || '';
    },
    [dir.people, dir.me],
  );

  const nameOf = useCallback(
    (userId, msg) => {
      if (userId.startsWith(AGENT_PREFIX)) return 'Ropeteam';
      if (me && userId === me) return 'You';
      if (dir.me && userId === dir.me.userId) return 'You';
      return dir.people.find((p) => p.userId === userId)?.name || msg?.fromName || 'Someone';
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

  // Anything unread anywhere, on the app icon. Recomputed whenever the
  // directory changes, which is the same 30s tick that draws the dots.
  useEffect(() => {
    meRef.current = dir.me?.userId || me || '';
  }, [dir.me, me]);

  // The socket effect must not re-subscribe every time a thread opens, so the
  // open parent is read through a ref rather than closed over.
  useEffect(() => {
    threadParentRef.current = threadParent;
  }, [threadParent]);

  // Clicking a person or channel is the start of typing to them — the cursor
  // should already be there rather than needing a second click.
  useEffect(() => {
    if (active) composerRef.current?.focus();
  }, [active]);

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
    // Replies live in the pane. The stream delivers every message on the
    // thread, so without this a reply would appear twice: once inline and once
    // under its parent.
    const top = messages.filter(isTopLevel);
    top.forEach((m, i) => {
      const day = dayOf(m.createdAt);
      if (day !== lastDay) {
        out.push({ kind: 'day', id: `d-${m.id}`, label: day });
        lastDay = day;
      }
      const prev = top[i - 1];
      const sameAuthor = prev && prev.fromId === m.fromId;
      const close =
        prev && Math.abs(Date.parse(m.createdAt) - Date.parse(prev.createdAt)) < GROUP_WINDOW_MS;
      out.push({ kind: 'msg', id: m.id, msg: m, head: !(sameAuthor && close && day === lastDay) });
    });
    return out;
  }, [messages, isTopLevel]);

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
          {threadLoading && grouped.length === 0 ? (
            <p className="ch-empty-note">Loading…</p>
          ) : null}
          {!threadLoading && dirState === 'ready' && grouped.length === 0 && !error ? (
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
                    name={nameOf(row.msg.fromId, row.msg)}
                    avatarUrl={avatarOf(row.msg.fromId, row.msg)}
                  />
                ) : (
                  <span className="ch-avatar ghost" />
                )}
                <span className="ch-msg-body">
                  {row.head ? (
                    <span className="ch-msg-meta">
                      <span className="ch-msg-who">{nameOf(row.msg.fromId, row.msg)}</span>
                      {row.msg.fromId.startsWith(AGENT_PREFIX) ? (
                        <span className="ch-agent">agent</span>
                      ) : null}
                      <span className="ch-msg-time">{timeOf(row.msg.createdAt)}</span>
                    </span>
                  ) : null}
                  {row.msg.deletedAt ? (
                    <span className="ch-msg-text ch-deleted">This message was deleted</span>
                  ) : editingId === row.msg.id ? (
                    <span className="ch-edit">
                      <textarea
                        rows={1}
                        value={editDraft}
                        autoFocus
                        ref={sizeEditBox}
                        onInput={(e) => sizeEditBox(e.target)}
                        onChange={(e) => setEditDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && !e.shiftKey) {
                            e.preventDefault();
                            saveEdit();
                          }
                          if (e.key === 'Escape') setEditingId(null);
                        }}
                      />
                      <span className="ch-edit-hint">Enter to save · Esc to cancel</span>
                    </span>
                  ) : (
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
                    {row.msg.editedAt ? <span className="ch-edited"> (edited)</span> : null}
                  </span>
                  )}
                  <MessageMarks
                    msg={row.msg}
                    onReact={toggleReaction}
                    onOpenThread={openThread}
                    nameOf={nameOf}
                  />
                </span>
                {row.msg.deletedAt ? null : (
                <HoverActions
                  msg={row.msg}
                  mine={row.msg.fromId === (dir.me?.userId || me)}
                  onEdit={(m) => {
                    setEditingId(m.id);
                    setEditDraft(m.text);
                  }}
                  onDelete={(m) => removeMessage(m.id)}
                  onReact={toggleReaction}
                  onOpenThread={openThread}
                  pickerOpen={pickerFor === row.msg.id}
                  onTogglePicker={() =>
                    setPickerFor((cur) => (cur === row.msg.id ? null : row.msg.id))
                  }
                />
                )}
              </div>
            ),
          )}
        </div>

        {threadParent ? (
          <div className="ch-thread">
            <div className="ch-thread-head">
              <strong>Thread</strong>
              <button
                type="button"
                className="ch-thread-x"
                onClick={() => {
                  setThreadParent(null);
                  setReplies([]);
                }}
                aria-label="Close thread"
              >
                <X size={14} strokeWidth={2} />
              </button>
            </div>
            <div className="ch-thread-body">
              <div className="ch-msg head ch-thread-parent">
                <Avatar
                  name={nameOf(threadParent.fromId, threadParent)}
                  avatarUrl={avatarOf(threadParent.fromId, threadParent)}
                />
                <span className="ch-msg-body">
                  <span className="ch-msg-meta">
                    <span className="ch-msg-who">{nameOf(threadParent.fromId, threadParent)}</span>
                    <span className="ch-msg-time">{timeOf(threadParent.createdAt)}</span>
                  </span>
                  <span className="ch-msg-text">{threadParent.text}</span>
                </span>
              </div>
              {replies.map((r) => (
                <div key={r.id} className="ch-msg head">
                  <Avatar name={nameOf(r.fromId, r)} avatarUrl={avatarOf(r.fromId, r)} />
                  <span className="ch-msg-body">
                    <span className="ch-msg-meta">
                      <span className="ch-msg-who">{nameOf(r.fromId, r)}</span>
                      <span className="ch-msg-time">{timeOf(r.createdAt)}</span>
                    </span>
                    <span className="ch-msg-text">{r.text}</span>
                    <MessageMarks
                      msg={r}
                      onReact={toggleReaction}
                      onOpenThread={() => {}}
                      nameOf={nameOf}
                    />
                    <HoverActions
                      msg={r}
                      onReact={toggleReaction}
                      onOpenThread={() => {}}
                      pickerOpen={pickerFor === r.id}
                      onTogglePicker={() =>
                        setPickerFor((cur) => (cur === r.id ? null : r.id))
                      }
                    />
                  </span>
                </div>
              ))}
              {!replies.length ? (
                <p className="ch-empty-sub ch-thread-empty">
                  No replies yet. Yours starts the thread.
                </p>
              ) : null}
            </div>
            <div className="ch-thread-compose">
              <textarea
                rows={1}
                value={replyDraft}
                onChange={(e) => setReplyDraft(withEmoji(e.target.value))}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    sendReply();
                  }
                }}
                placeholder="Reply…"
              />
              <button
                type="button"
                className="ch-send"
                onClick={sendReply}
                disabled={!replyDraft.trim()}
              >
                <Send size={14} strokeWidth={2} />
              </button>
            </div>
          </div>
        ) : null}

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
              setDraft(withEmoji(e.target.value));
              setMentionQuery(activeMentionQuery(e.target.value, e.target.selectionStart ?? 0));
              // Throttled: a keystroke is not worth a frame each.
              const now = Date.now();
              if (e.target.value && now - lastTypingPing.current > TYPING_PING_MS) {
                lastTypingPing.current = now;
                chatTyping(active);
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
          <span className="ch-emoji-wrap">
            <button
              type="button"
              className="ch-emoji-btn"
              onClick={() => setComposeEmoji((v) => !v)}
              title="Emoji"
              disabled={Boolean(offCopy(dirState))}
            >
              <SmilePlus size={16} strokeWidth={2} />
            </button>
            {composeEmoji ? (
              <>
                <span className="ch-menu-scrim" onClick={() => setComposeEmoji(false)} />
                <span className="ch-emoji-grid">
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
