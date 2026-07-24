import React, { useEffect, useMemo, useState } from 'react';
import clsx from 'clsx';
import { Check, ChevronDown, Loader2, Trash2, Video, VideoOff } from 'lucide-react';
import { useAppDispatch, useAppSelector } from '@store/store';
import { selectCurrentUser } from '@store/slices/userSlice';
import { fetchRoster, selectRoster } from '@store/slices/teamsSlice';
import {
  twinApi,
  type ApiAgentOption,
  type ApiTwinStatus,
} from '@services/api';
import { UserAvatar } from '@components/UserAvatar';
import ConfirmDialog from '@components/Feedback/ConfirmDialog';

/**
 * "Set up a digital twin" — assign an existing Omniagent agent (a companion
 * with a photo avatar, built in the Omniagent dashboard) to a person. You
 * manage your own; admins can manage anyone's via the person picker. A twin
 * with an avatar is video-callable; without one it's chat-only.
 */
export const TwinSetup: React.FC = () => {
  const dispatch = useAppDispatch();
  const me = useAppSelector(selectCurrentUser);
  const roster = useAppSelector(selectRoster);
  const isAdmin = me?.role === 'admin';

  const [targetId, setTargetId] = useState<string>(me?.id ?? '');
  const [agents, setAgents] = useState<ApiAgentOption[]>();
  const [status, setStatus] = useState<ApiTwinStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showClear, setShowClear] = useState(false);

  useEffect(() => {
    if (isAdmin) dispatch(fetchRoster());
    twinApi
      .agents()
      .then(setAgents)
      .catch((err) => setError(err instanceof Error ? err.message : 'Could not load agents'));
  }, [dispatch, isAdmin]);

  useEffect(() => {
    if (!targetId) return;
    setStatus(null);
    twinApi.statusFor(targetId).then(setStatus).catch(() => setStatus(null));
  }, [targetId]);

  const targetName = useMemo(
    () => roster.find((m) => m.id === targetId)?.name ?? (targetId === me?.id ? 'you' : targetId),
    [roster, targetId, me],
  );

  const assign = async (agentId: string) => {
    setBusy(true);
    setError(null);
    try {
      setStatus(await twinApi.setFor(targetId, agentId));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not set the twin');
    } finally {
      setBusy(false);
    }
  };

  const clear = async () => {
    setBusy(true);
    try {
      setStatus(await twinApi.unsetFor(targetId));
      setShowClear(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not clear the twin');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-4 rounded-2xl border border-white/10 bg-white/5 p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="n-h4 text-text-primary">Digital twin setup</h2>
          <p className="n-label-regular text-text-muted">
            {isAdmin
              ? 'Assign a twin to yourself or anyone. Avatars are built in the Omniagent dashboard.'
              : 'Pick your twin. Avatars are built in the Omniagent dashboard.'}
          </p>
        </div>
        {/* Admin: whose twin am I managing? */}
        {isAdmin && (
          <div className="relative">
            <select
              value={targetId}
              onChange={(e) => setTargetId(e.target.value)}
              className="appearance-none rounded-xl border border-white/10 bg-white/5 py-2 pl-3 pr-9 n-p3-medium text-text-primary focus:border-primary-border focus:outline-none"
            >
              <option value={me?.id} className="bg-card-elevated">
                Me
              </option>
              {[...roster]
                .filter((m) => m.id !== me?.id)
                .sort((a, b) => a.name.localeCompare(b.name))
                .map((m) => (
                  <option key={m.id} value={m.id} className="bg-card-elevated">
                    {m.name}
                  </option>
                ))}
            </select>
            <ChevronDown
              size={14}
              className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-text-muted"
            />
          </div>
        )}
      </div>

      {/* Current status */}
      {status && (
        <div className="flex items-center gap-3 rounded-xl border border-white/[0.06] bg-white/[0.03] px-3 py-2.5">
          {status.previewUrl ? (
            <img src={status.previewUrl} alt="" className="h-10 w-10 rounded-full object-cover" />
          ) : (
            <span className="grid h-10 w-10 place-items-center rounded-full bg-white/5 text-text-muted">
              <VideoOff size={16} />
            </span>
          )}
          <div className="min-w-0 flex-1">
            <p className="n-p3-medium text-text-primary">
              {status.configured
                ? status.hasAvatar
                  ? `${targetName === 'you' ? 'Your' : targetName + '’s'} twin is video-ready`
                  : 'Twin set — chat only (no avatar)'
                : 'No twin set yet'}
            </p>
            <p className="flex items-center gap-1.5 n-label-regular text-text-muted">
              {status.hasAvatar ? (
                <>
                  <Video size={11} className="text-success" /> Video calls enabled
                </>
              ) : status.configured ? (
                <>
                  <VideoOff size={11} /> Video not enabled — set up an avatar in the Omniagent
                  dashboard
                </>
              ) : (
                'Assign an agent below to enable chat (and video, if it has an avatar)'
              )}
            </p>
          </div>
          {/* Arms the confirmation — clears nothing on its own. */}
          {status.configured && (
            <button
              type="button"
              onClick={() => setShowClear(true)}
              disabled={busy}
              className="grid h-8 w-8 place-items-center rounded-lg text-text-muted transition-colors hover:bg-error-bg hover:text-error"
              aria-label="Clear twin"
              title="Clear twin"
            >
              <Trash2 size={15} />
            </button>
          )}
        </div>
      )}

      {error && <p className="n-label-medium text-error">{error}</p>}

      {/*
        The "create a new twin from a photo" wizard lived here, rendered by
        @napster/digital-twin-sdk. That package was a private, vendored
        experiment (never published; its author confirmed it was a prototype)
        and it shipped Napster tenant ids and back-end hosts inside a
        standalone Ropeteam bundle, so it was removed with the spin-out.

        Assigning an existing agent — the block below — is unaffected and is
        how a twin gets attached today. The API still exposes an SDK-free
        creation path (`POST /api/twin/for/:userId/create`, already wrapped by
        `twinApi.createFor`), so replacing the wizard is a photo-upload form
        against that endpoint, not new back-end work.
      */}

      {/* Choose an existing agent */}
      <div>
        <p className="mb-2 n-label-semibold uppercase tracking-wide text-text-muted">
          Or choose an existing agent
        </p>
        {!agents ? (
          <p className="flex items-center gap-2 n-p3 text-text-secondary">
            <Loader2 size={14} className="animate-spin" /> Loading agents…
          </p>
        ) : agents.length === 0 ? (
          <div className="rounded-xl border border-dashed border-white/10 bg-white/[0.02] px-4 py-6 text-center">
            <p className="n-p3 text-text-secondary">No twins exist in your org yet.</p>
            <p className="mt-1 n-label-regular text-text-muted">
              Create one in the Omniagent dashboard (upload a photo → generate the avatar → pick a
              voice), then it’ll appear here to assign.
            </p>
          </div>
        ) : (
          <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {agents.map((a) => {
              const selected = status?.agentId === a.id;
              return (
                <li key={a.id}>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => assign(a.id)}
                    className={clsx(
                      'flex w-full items-center gap-3 rounded-xl border px-3 py-2.5 text-left transition-colors',
                      selected
                        ? 'border-primary-border bg-primary-bg'
                        : 'border-white/[0.06] bg-white/[0.03] hover:bg-white/5',
                    )}
                  >
                    {a.previewUrl ? (
                      <img src={a.previewUrl} alt="" className="h-9 w-9 rounded-full object-cover" />
                    ) : (
                      <UserAvatar name={a.name ?? 'Agent'} size={36} />
                    )}
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate n-p3-medium text-text-primary">
                        {a.name ?? 'Unnamed agent'}
                      </span>
                      <span className="flex items-center gap-1 n-label-regular text-text-muted">
                        {a.previewUrl ? (
                          <>
                            <Video size={10} className="text-success" /> video-ready
                          </>
                        ) : (
                          <>
                            <VideoOff size={10} /> chat only
                          </>
                        )}
                      </span>
                    </span>
                    {selected && <Check size={16} className="shrink-0 text-primary-light" />}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {/* Clear-twin confirmation */}
      {showClear && (
        <ConfirmDialog
          title="Clear twin"
          message={
            <>
              Clear{' '}
              <span className="n-p3-medium text-text-primary">
                {targetName === 'you' ? 'your' : `${targetName}’s`}
              </span>{' '}
              twin? Chat and video calls stop working until an agent is assigned again. The agent
              itself isn’t deleted.
            </>
          }
          confirmLabel="Clear twin"
          busyLabel="Clearing…"
          busy={busy}
          onClose={() => setShowClear(false)}
          onConfirm={clear}
        />
      )}
    </div>
  );
};
