/**
 * Chat — thin shell over the shared page in @ropeteam/ui. The route owns which
 * thread is open, redux supplies identity and the roster, and the adapter maps
 * the page's DataSource onto chatApi and the app's one shared socket.
 */

import React, { useEffect, useMemo } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  ChatPage,
  type ChatDataSource,
  type ChatDirectoryResult,
  type TimelineFilter,
} from '@ropeteam/ui';
import '@ropeteam/ui/styles/chat.css';
import { useAppDispatch, useAppSelector } from '@store/store';
import { fetchRoster, selectRoster } from '@store/slices/teamsSlice';
import { selectCurrentUser } from '@store/slices/userSlice';
import { subscribeChat, chatTyping } from '@services/chatSocket';
import { ropeteamApi, chatApi } from '@services/api';

const UNREACHABLE: ChatDirectoryResult = { unavailable: 'unreachable' };

const dataSource: ChatDataSource = {
  directory: () =>
    chatApi
      .directory()
      .then((d): ChatDirectoryResult => d ?? UNREACHABLE)
      .catch(() => UNREACHABLE),
  inbox: () => chatApi.inbox(),
  thread: (threadKey, after) => chatApi.threadMessages(threadKey, after),
  post: (threadKey, text, replyTo) => chatApi.postToThread(threadKey, text, replyTo),
  replies: (threadKey, parentId) => chatApi.threadReplies(threadKey, parentId),
  react: (threadKey, messageId, emoji) =>
    chatApi.react(threadKey, messageId, emoji).then((r) => r.reactions),
  edit: (threadKey, messageId, text) => chatApi.editMessage(threadKey, messageId, text),
  remove: (threadKey, messageId) => chatApi.deleteMessage(threadKey, messageId),
  markRead: (threadKey) => chatApi.markThreadRead(threadKey),
  typing: (threadKey) => chatTyping(threadKey),
  promoteToTask: (messageId, body) => chatApi.toTask(messageId, body),
  subscribe: (handlers) => subscribeChat(handlers),
  // The snapshot door is narrower than the DM door (staff DMs) — null means
  // the timeline quietly degrades to messages only.
  getMember: (memberId) => ropeteamApi.member(memberId).catch(() => null),
  getProjectWork: (projectKey) =>
    ropeteamApi.projectWork(projectKey).then((r) => (r?.items ?? []) as never),
  getProjectDocs: (projectKey) => ropeteamApi.projectDocs(projectKey),
  refreshProjectDoc: (projectKey, kind) => ropeteamApi.refreshProjectDoc(projectKey, kind),
  setDocReviewed: (projectKey, kind, reviewed) =>
    ropeteamApi.reviewProjectDoc(projectKey, kind, reviewed).catch(() => null),
  getChannelMembers: (threadKey) => chatApi.channelMembers(threadKey).catch(() => []),
  getTranscript: (memberId, sessionId) =>
    ropeteamApi.transcript(memberId, sessionId).then((r) => (r ? { turns: r.turns, omittedTurns: r.omittedTurns } : null)),
  search: (q) => chatApi.search(q).then((r) => r?.results ?? []),
};

export function Chat(): React.ReactElement {
  const dispatch = useAppDispatch();
  const navigate = useNavigate();
  // react-router already decodes the path segment; decoding again would throw
  // a URIError on a malformed link and take the whole app down (no boundary).
  const { threadKey: routeKey } = useParams<{ threadKey?: string }>();
  const [searchParams] = useSearchParams();
  const roster = useAppSelector(selectRoster);
  const me = useAppSelector(selectCurrentUser);
  // A `?tab=docs` deep link (Projects page, Workbench) opens the room on that
  // tab; anything unrecognised is ignored rather than trusted.
  const tabParam = searchParams.get('tab');
  const initialTab: TimelineFilter | undefined =
    tabParam === 'docs' || tabParam === 'work' || tabParam === 'chat' || tabParam === 'all'
      ? tabParam
      : undefined;

  useEffect(() => {
    dispatch(fetchRoster());
  }, [dispatch]);

  const names = useMemo(() => roster.map((m) => ({ id: m.id, name: m.name })), [roster]);

  return (
    <ChatPage
      dataSource={dataSource}
      threadKey={routeKey}
      onThreadChange={(key) => navigate(`/chat/${encodeURIComponent(key)}`)}
      meId={me?.id}
      roster={names}
      initialTab={initialTab}
    />
  );
}

export default Chat;
