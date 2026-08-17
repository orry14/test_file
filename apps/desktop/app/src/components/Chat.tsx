/**
 * Chat — thin shell over the shared page in @ropeteam/ui. The adapter maps the
 * page's DataSource onto the tokenAPI IPC bridge and the app's one shared
 * socket; nav state owns which thread is open.
 *
 * Desktop-only sides live here, not in the package: the read event the shell's
 * badge listens for, answering an agent ask on MY machine only, and the 92px
 * composer inset that keeps the Edo launcher off the send button. The chime
 * for arriving messages is the shell's (App.jsx) — it fires whether or not
 * this screen is open.
 *
 * Usage: <Chat initialArg={nav.arg} />
 */

import React, { useEffect, useState } from 'react';
import { ChatPage, type ChatDataSource, type TimelineFilter } from '@ropeteam/ui';
import '@ropeteam/ui/styles/chat.css';
import { subscribeChat, chatTyping } from '../lib/chatSocket';

/** Told to the shell so the dock and rail badges drop at the same moment. */
const READ_EVENT = 'ropeteam:chat-read';

const ipcResult = (res: any, fallback: string) => {
  if (!res || res.error) throw new Error((res && res.error) || fallback);
  return res;
};

const dataSource: ChatDataSource = {
  // An older build has no chat IPC at all — the member needs a new version,
  // not an administrator. Null or a shapeless answer means we could not reach
  // it, which must not render as "you have no channels".
  directory: async () => {
    if (!window.tokenAPI?.chatDirectory) return { unavailable: 'outdated' };
    const d = await window.tokenAPI.chatDirectory().catch(() => null);
    if (d?.unavailable === 'not-connected') return { unavailable: 'not-connected' };
    if (!d || !Array.isArray(d.channels)) return { unavailable: 'unreachable' };
    return {
      channels: d.channels,
      people: Array.isArray(d.people) ? d.people : [],
      sessions: Array.isArray(d.sessions) ? d.sessions : [],
      me: d.me || undefined,
    };
  },
  inbox: async () => {
    const rows = await window.tokenAPI?.chatInbox?.();
    return Array.isArray(rows) ? rows : [];
  },
  getMember: async (memberId: string) => {
    const snap = await window.tokenAPI?.syncMemberSnapshot?.(memberId).catch(() => null);
    return snap && snap.id ? snap : null;
  },
  getProjectWork: async (projectKey: string) => {
    if (!window.tokenAPI?.chatProjectWork) return []; // older build — rooms stay chat-only
    const res = await window.tokenAPI.chatProjectWork({ projectKey }).catch(() => null);
    return res && Array.isArray(res.items) ? res.items : [];
  },
  // Docs are conditional-capability like members/search: absent on an older
  // bridge, so the tab simply never renders there.
  ...(window.tokenAPI?.chatProjectDocs
    ? {
        getProjectDocs: async (projectKey: string) => {
          const res = await window.tokenAPI.chatProjectDocs({ projectKey }).catch(() => null);
          return res && !res.error
            ? { prd: res.prd ?? null, decisions: res.decisions ?? null }
            : { prd: null, decisions: null };
        },
      }
    : {}),
  ...(window.tokenAPI?.docsGenerateNow
    ? {
        // Refresh here runs on THIS member's own CLI and resolves when the
        // write lands — the panel's "Writing…" is honest progress, not a spinner.
        refreshProjectDoc: async (projectKey: string, kind: 'prd' | 'decisions') => {
          const res = await window.tokenAPI.docsGenerateNow({ projectKey, kind }).catch(() => null);
          if (res && res.error) throw new Error(res.error);
        },
      }
    : {}),
  ...(window.tokenAPI?.chatDocReview
    ? {
        setDocReviewed: async (projectKey: string, kind: 'prd' | 'decisions', reviewed: boolean) => {
          const res = await window.tokenAPI
            .chatDocReview({ projectKey, kind, reviewed })
            .catch(() => null);
          return res && !res.error ? res : null;
        },
      }
    : {}),
  // An older bridge has no search door — the member absent entirely is what
  // keeps ChatPage from rendering an "In conversations" section that can
  // only ever say "No matches". Preload runs before any renderer script.
  ...(window.tokenAPI?.chatSearch
    ? {
        search: async (q: string) => {
          const res = await window.tokenAPI.chatSearch({ q }).catch(() => null);
          return res && Array.isArray(res.results) ? res.results : [];
        },
      }
    : {}),
  getTranscript: async (memberId: string, sessionId: string) => {
    if (!window.tokenAPI?.chatTranscript) return null; // older build — cards stay Tier-1
    const res = await window.tokenAPI.chatTranscript({ memberId, sessionId }).catch(() => null);
    return res && Array.isArray(res.turns)
      ? { turns: res.turns, omittedTurns: Number(res.omittedTurns) || 0 }
      : null;
  },
  thread: async (threadKey: string, after?: string) => {
    if (!window.tokenAPI?.chatThread) throw new Error('Update the app to use chat.');
    const rows = await window.tokenAPI.chatThread({ threadKey, after });
    return Array.isArray(rows) ? rows : [];
  },
  // Absent on an older bridge, and defined-or-not is what hides the header
  // control — same conditional-capability shape as `search` below, so the
  // members button never renders against a build that can't answer it.
  ...(window.tokenAPI?.chatMembers
    ? {
        getChannelMembers: async (threadKey: string) => {
          const rows = await window.tokenAPI.chatMembers({ threadKey }).catch(() => null);
          return Array.isArray(rows) ? rows : [];
        },
      }
    : {}),
  post: async (threadKey: string, text: string, replyTo?: any) => {
    if (!window.tokenAPI?.chatPost) throw new Error('Update the app to use chat.');
    const res = await window.tokenAPI
      .chatPost(replyTo ? { threadKey, text, replyTo } : { threadKey, text })
      .catch(() => null);
    return ipcResult(res, 'That message did not send.');
  },
  replies: async (threadKey: string, parentId: string) => {
    const rows = await window.tokenAPI?.chatReplies?.({ threadKey, parentId });
    return Array.isArray(rows) ? rows : [];
  },
  react: async (threadKey: string, messageId: string, emoji: string) => {
    // Returning quietly on an old bridge is indistinguishable from a broken
    // button — name the actual reason.
    if (!window.tokenAPI?.chatReact) {
      throw new Error('Reactions need a newer version of Ropeteam — update the app.');
    }
    const res = await window.tokenAPI.chatReact({ threadKey, messageId, emoji }).catch(() => null);
    if (!res || !Array.isArray(res.reactions)) {
      throw new Error((res && res.error) || 'That reaction did not stick.');
    }
    return res.reactions;
  },
  edit: async (threadKey: string, messageId: string, text: string) => {
    const res = await window.tokenAPI?.chatEdit?.({ threadKey, messageId, text }).catch(() => null);
    return ipcResult(res, 'That edit did not save.');
  },
  remove: async (threadKey: string, messageId: string) => {
    const res = await window.tokenAPI?.chatDelete?.({ threadKey, messageId }).catch(() => null);
    return ipcResult(res, 'That message was not deleted.');
  },
  markRead: (threadKey: string) => {
    window.tokenAPI?.chatMarkRead?.({ threadKey });
    // The shell drops this thread from its badge without a refetch.
    window.dispatchEvent(new CustomEvent(READ_EVENT, { detail: { threadKey } }));
  },
  typing: (threadKey: string) => chatTyping(threadKey),
  subscribe: (handlers: any) =>
    subscribeChat({
      ...handlers,
      // Only MY machine answers MY question — every teammate sees the same
      // message, and if each answered we would get N answers on N people's
      // tokens. main no-ops unless fromId is me.
      onAgentAsked: (message: any) => {
        window.tokenAPI?.chatAgentAnswer?.({ message })?.catch?.(() => {});
      },
    }),
};

/** A deep link is a bare thread key, or `{ threadKey, tab }` for a room tab
 *  (the Workbench/Projects "Docs" buttons). */
type ChatArg = string | { threadKey?: string; tab?: string } | null | undefined;

const threadOf = (arg: ChatArg): string => (typeof arg === 'string' ? arg : arg?.threadKey || '');
const tabOf = (arg: ChatArg): TimelineFilter | undefined => {
  const t = typeof arg === 'object' && arg ? arg.tab : undefined;
  return t === 'docs' || t === 'work' || t === 'chat' || t === 'all' ? t : undefined;
};

export default function Chat({ initialArg }: { initialArg?: ChatArg }) {
  const [active, setActive] = useState(threadOf(initialArg));
  const [meId, setMeId] = useState('');

  // A goto that lands while chat is already open retargets it — nav re-renders
  // this component with a new arg but never remounts it.
  useEffect(() => {
    const key = threadOf(initialArg);
    if (key) setActive(key);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialArg]);

  // Who am I — so my own messages can read as mine.
  useEffect(() => {
    if (!window.tokenAPI?.syncStatus) return undefined;
    let alive = true;
    window.tokenAPI
      .syncStatus()
      .then((s) => {
        if (alive && s && s.memberId) setMeId(s.memberId);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  return (
    <ChatPage
      dataSource={dataSource}
      threadKey={active}
      onThreadChange={setActive}
      meId={meId || undefined}
      composerInsetRight={92}
      initialTab={tabOf(initialArg)}
    />
  );
}
