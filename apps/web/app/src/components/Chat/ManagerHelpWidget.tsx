import React, { useEffect, useMemo, useRef, useState } from 'react';
import clsx from 'clsx';
import {
  Check,
  ChevronLeft,
  Crown,
  ListPlus,
  MessageCircle,
  Send,
  ShieldCheck,
  Video,
  X,
} from 'lucide-react';
import { useAppDispatch, useAppSelector } from '@store/store';
import { selectCurrentUser, selectIsAdmin } from '@store/slices/userSlice';
import {
  fetchRoster,
  fetchTeams,
  selectRoster,
  selectSelectedTeam,
} from '@store/slices/teamsSlice';
import {
  backToContacts,
  convertMessageToTask,
  fetchMessages,
  fetchThreads,
  markThreadRead,
  openThread,
  selectActivePeerId,
  selectChatOpen,
  selectMessagesFor,
  selectThreads,
  selectUnreadTotal,
  sendMessage,
  toggleChat,
} from '@store/slices/chatSlice';
import { startTwinCallWith } from '@store/slices/callSlice';
import { UserAvatar } from '@components/UserAvatar';
import { twinApi, type ApiTwinStatus } from '@services/api';
import type { TeamMember } from '@appTypes/models';

const THREAD_POLL_MS = 8_000;
const BADGE_POLL_MS = 30_000;

/**
 * "Talk to your manager" — the fixed bottom-right help widget from the comms
 * plan. Mounted in the app shell OUTSIDE the router outlet, with all state in
 * the chat slice, so an open conversation survives page navigation.
 *
 * Contacts are scoped to the selected team: managers & platform admins are
 * pinned on top (the "help" audience), teammates below. The call button is
 * the Phase-4 seam — twin voice/video mounts there.
 */
export const ManagerHelpWidget: React.FC = () => {
  const dispatch = useAppDispatch();
  const me = useAppSelector(selectCurrentUser);
  const open = useAppSelector(selectChatOpen);
  const activePeerId = useAppSelector(selectActivePeerId);
  const unread = useAppSelector(selectUnreadTotal);

  // Unread badge — poll threads even while closed.
  useEffect(() => {
    dispatch(fetchThreads());
    const id = setInterval(() => dispatch(fetchThreads()), BADGE_POLL_MS);
    return () => clearInterval(id);
  }, [dispatch]);

  if (!me) return null;

  return (
    <>
      {/* Launcher */}
      <button
        type="button"
        onClick={() => dispatch(toggleChat())}
        aria-label={open ? 'Close chat' : 'Talk to your manager'}
        title="Talk to your manager"
        className={clsx(
          'fixed bottom-6 right-6 z-50 grid h-14 w-14 place-items-center rounded-full',
          'border border-primary-border bg-primary text-[var(--on-accent)] shadow-lg transition-transform',
          'hover:scale-105 active:scale-95',
        )}
      >
        {open ? <X size={22} /> : <MessageCircle size={22} />}
        {!open && unread > 0 && (
          <span className="absolute -right-0.5 -top-0.5 grid h-5 min-w-5 place-items-center rounded-full bg-error px-1 n-label-semibold text-white">
            {unread > 9 ? '9+' : unread}
          </span>
        )}
      </button>

      {/* Panel */}
      {open && (
        <div className="glass-dropdown fixed bottom-24 right-6 z-50 flex h-[540px] w-[380px] max-w-[calc(100vw-2rem)] flex-col overflow-hidden rounded-2xl">
          {activePeerId ? <ThreadView meId={me.id} peerId={activePeerId} /> : <ContactsView meId={me.id} />}
        </div>
      )}
    </>
  );
};

/* ------------------------------------------------------------- contacts ---- */

const ContactsView: React.FC<{ meId: string }> = ({ meId }) => {
  const dispatch = useAppDispatch();
  const roster = useAppSelector(selectRoster);
  const selectedTeam = useAppSelector(selectSelectedTeam);
  const threads = useAppSelector(selectThreads);

  useEffect(() => {
    dispatch(fetchTeams());
    dispatch(fetchRoster());
  }, [dispatch]);

  // Managers of the selected team + platform admins — the "help" audience.
  const helpContacts = useMemo(() => {
    const managerIds = new Set(
      (selectedTeam?.members ?? []).filter((m) => m.role === 'manager').map((m) => m.userId),
    );
    return roster
      .filter((p) => p.id !== meId && (managerIds.has(p.id) || p.role === 'Admin'))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [roster, selectedTeam, meId]);

  // The rest of the selected team.
  const teammates = useMemo(() => {
    const ids = new Set(selectedTeam?.memberIds ?? []);
    const help = new Set(helpContacts.map((p) => p.id));
    return roster
      .filter((p) => p.id !== meId && ids.has(p.id) && !help.has(p.id))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [roster, selectedTeam, helpContacts, meId]);

  const unreadFor = (peerId: string) => threads.find((t) => t.peerId === peerId)?.unread ?? 0;

  const Row: React.FC<{ person: TeamMember; badge?: React.ReactNode }> = ({ person, badge }) => (
    <button
      type="button"
      onClick={() => dispatch(openThread(person.id))}
      className="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition-colors hover:bg-white/5"
    >
      <PersonAvatar person={person} />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex items-center gap-1.5">
          <span className="truncate n-p3-medium text-text-primary">{person.name}</span>
          {badge}
        </span>
        <span className="truncate n-label-regular text-text-muted">{person.email}</span>
      </span>
      {unreadFor(person.id) > 0 && (
        <span className="grid h-5 min-w-5 place-items-center rounded-full bg-primary px-1 n-label-semibold text-[var(--on-accent)]">
          {unreadFor(person.id)}
        </span>
      )}
    </button>
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="border-b border-white/[0.08] px-4 py-3.5">
        <h3 className="n-p2 font-medium text-text-primary">Talk to your team</h3>
        <p className="n-label-regular text-text-muted">
          {selectedTeam ? `Scoped to ${selectedTeam.name}` : 'No team selected'}
        </p>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        {helpContacts.length > 0 && (
          <>
            <p className="px-3 pb-1 pt-2 n-label-regular uppercase tracking-wide text-text-muted">
              Managers & admins
            </p>
            {helpContacts.map((p) => (
              <Row
                key={p.id}
                person={p}
                badge={
                  p.role === 'Admin' ? (
                    <ShieldCheck size={12} className="shrink-0 text-primary-light" />
                  ) : (
                    <Crown size={12} className="shrink-0 text-accent-amber" />
                  )
                }
              />
            ))}
          </>
        )}

        {teammates.length > 0 && (
          <>
            <p className="px-3 pb-1 pt-3 n-label-regular uppercase tracking-wide text-text-muted">
              Teammates
            </p>
            {teammates.map((p) => (
              <Row key={p.id} person={p} />
            ))}
          </>
        )}

        {helpContacts.length === 0 && teammates.length === 0 && (
          <p className="px-4 py-8 text-center n-p3 text-text-secondary">
            No one to message yet — join a team first.
          </p>
        )}
      </div>
    </div>
  );
};

/* --------------------------------------------------------------- thread ---- */

const ThreadView: React.FC<{ meId: string; peerId: string }> = ({ meId, peerId }) => {
  const dispatch = useAppDispatch();
  const roster = useAppSelector(selectRoster);
  // Twin calls are for team members — admins never see the launcher (chat stays).
  const isAdmin = useAppSelector(selectIsAdmin);
  const messages = useAppSelector(useMemo(() => selectMessagesFor(peerId), [peerId]));
  const [draft, setDraft] = useState('');
  const [twinStatus, setTwinStatus] = useState<ApiTwinStatus | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const peer = roster.find((m) => m.id === peerId);

  // Is this person's twin video-callable? Drives call-vs-chat-only gating.
  useEffect(() => {
    setTwinStatus(null);
    twinApi.statusFor(peerId).then(setTwinStatus).catch(() => setTwinStatus(null));
  }, [peerId]);
  const canCall = Boolean(twinStatus?.hasAvatar);

  // Initial load + read receipt, then poll for new messages while open.
  useEffect(() => {
    dispatch(fetchMessages({ peerId }));
    dispatch(markThreadRead(peerId));
    const id = setInterval(() => {
      // Poll only the tail — `after` the newest message we have.
      dispatch((_, getState) => {
        const list = (getState() as { chat: { messagesByPeer: Record<string, { createdAt: string }[]> } })
          .chat.messagesByPeer[peerId];
        const after = list?.[list.length - 1]?.createdAt;
        void dispatch(fetchMessages({ peerId, after }));
      });
    }, THREAD_POLL_MS);
    return () => clearInterval(id);
  }, [dispatch, peerId]);

  // New content → stick to the bottom; also mark it read while we're looking.
  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: 'end' });
    if (messages.some((m) => m.toId === meId && !m.readAt)) {
      dispatch(markThreadRead(peerId));
      dispatch(fetchThreads());
    }
  }, [messages, dispatch, meId, peerId]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const text = draft.trim();
    if (!text) return;
    setDraft('');
    await dispatch(sendMessage({ peerId, text }));
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* Header */}
      <div className="flex items-center gap-2 border-b border-white/[0.08] px-3 py-3">
        <button
          type="button"
          onClick={() => dispatch(backToContacts())}
          aria-label="Back to contacts"
          className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-text-muted transition-colors hover:bg-white/5 hover:text-text-primary"
        >
          <ChevronLeft size={16} />
        </button>
        {peer && <PersonAvatar person={peer} />}
        <div className="min-w-0 flex-1">
          <p className="truncate n-p3-medium text-text-primary">{peer?.name ?? '…'}</p>
          <p className="truncate n-label-regular text-text-muted">{peer?.email}</p>
        </div>
        {/* Video-call this person's twin — members only (admins never see it);
            enabled only when their twin has an avatar, otherwise it's chat-only
            and the button explains why. */}
        {!isAdmin && (
          <button
            type="button"
            disabled={!canCall}
            onClick={() =>
              canCall &&
              peer &&
              dispatch(startTwinCallWith({ peerId, peerName: peer.name }))
            }
            title={
              canCall
                ? `Video-call ${peer?.name ?? 'their'} twin`
                : twinStatus?.configured
                  ? 'Video not enabled for this twin — chat only'
                  : 'No twin set up yet — chat only'
            }
            aria-label="Video call twin"
            className={clsx(
              'grid h-8 w-8 shrink-0 place-items-center rounded-lg transition-colors',
              canCall
                ? 'text-text-muted hover:bg-white/5 hover:text-primary-light'
                : 'cursor-not-allowed text-text-dim',
            )}
          >
            <Video size={15} />
          </button>
        )}
      </div>

      {/* Messages */}
      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-3">
        {messages.length === 0 ? (
          <p className="px-2 py-8 text-center n-p3 text-text-secondary">
            Say hello — updates you send here can become tasks with one click.
          </p>
        ) : (
          <div className="flex flex-col gap-2">
            {messages.map((m) => {
              const mine = m.fromId === meId;
              return (
                <div key={m.id} className={clsx('group flex', mine ? 'justify-end' : 'justify-start')}>
                  <div
                    className={clsx(
                      'relative max-w-[80%] rounded-2xl px-3.5 py-2',
                      mine
                        ? 'rounded-br-md border border-primary-border bg-primary-bg'
                        : 'rounded-bl-md border border-white/[0.08] bg-white/[0.05]',
                    )}
                  >
                    <p className="whitespace-pre-wrap break-words n-p3 text-text-primary">{m.text}</p>
                    <div className="mt-1 flex items-center justify-between gap-3">
                      <span className="n-label-regular text-text-dim">
                        {new Date(m.createdAt).toLocaleTimeString('en-GB', {
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </span>
                      {m.taskId ? (
                        <span className="flex items-center gap-1 n-label-regular text-success">
                          <Check size={11} />
                          Task
                        </span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => dispatch(convertMessageToTask({ messageId: m.id, peerId }))}
                          title="Add as task"
                          className="flex items-center gap-1 n-label-regular text-text-dim opacity-0 transition-opacity hover:text-primary-light group-hover:opacity-100"
                        >
                          <ListPlus size={11} />
                          Task
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
            <div ref={bottomRef} />
          </div>
        )}
      </div>

      {/* Composer */}
      <form onSubmit={submit} className="flex items-center gap-2 border-t border-white/[0.08] p-3">
        <input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder="Type an update…"
          className="min-w-0 flex-1 rounded-xl border border-white/10 bg-white/5 px-3.5 py-2.5 n-p3 text-text-primary placeholder-text-dim transition-all focus:border-primary-border focus:outline-none"
        />
        <button
          type="submit"
          disabled={!draft.trim()}
          aria-label="Send"
          className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-primary text-[var(--on-accent)] transition-opacity disabled:opacity-40"
        >
          <Send size={16} />
        </button>
      </form>
    </div>
  );
};

/* --------------------------------------------------------------- avatar ---- */

const PersonAvatar: React.FC<{ person: TeamMember }> = ({ person }) => (
  <UserAvatar name={person.name} avatarUrl={person.avatarUrl} size={36} />
);
