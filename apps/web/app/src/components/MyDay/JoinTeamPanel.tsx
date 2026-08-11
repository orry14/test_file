import React, { useState } from 'react';
import { Users2, Clock, Send } from 'lucide-react';
import { useAppDispatch, useAppSelector } from '@store/store';
import { selectCurrentUser } from '@store/slices/userSlice';
import { selectTeams } from '@store/slices/teamsSlice';
import { requestToJoin, selectMyJoinRequest } from '@store/slices/joinRequestsSlice';

/**
 * Shown on My Day when the signed-in member belongs to no team. Lets them pick
 * a team and request to join; an admin approves it on the Teams page. UI-only
 * mock for the demo — the request lives in the joinRequests slice.
 */
export const JoinTeamPanel: React.FC = () => {
  const dispatch = useAppDispatch();
  const user = useAppSelector(selectCurrentUser);
  const teams = useAppSelector(selectTeams);
  const myRequest = useAppSelector(selectMyJoinRequest(user?.id));
  const [teamId, setTeamId] = useState('');
  const [note, setNote] = useState('');

  if (!user) return null;

  // Already asked — show the pending state instead of the form.
  if (myRequest) {
    return (
      <div className="flex flex-col gap-3 rounded-2xl border border-primary-border bg-primary-bg p-5 md:p-6">
        <div className="flex items-center gap-2 text-primary-light">
          <Clock size={16} />
          <span className="n-label-semibold uppercase tracking-wide">Request pending</span>
        </div>
        <p className="n-p2 text-text-primary">
          Your request to join <span className="text-primary-light">{myRequest.teamName}</span> is
          waiting for an admin to approve it. You’ll land on the team once they do.
        </p>
      </div>
    );
  }

  const submit = () => {
    const team = teams.find((t) => t.id === teamId);
    if (!team) return;
    dispatch(
      requestToJoin({
        userId: user.id,
        userName: user.name,
        userEmail: user.email,
        teamId: team.id,
        teamName: team.name,
        note: note.trim() || undefined,
      }),
    );
    setNote('');
  };

  return (
    <div className="flex flex-col gap-4 rounded-2xl border border-white/10 bg-white/5 p-5 md:p-6">
      <div className="flex items-start gap-3">
        <div className="grid h-11 w-11 place-items-center rounded-2xl border border-primary-border bg-primary-bg text-primary-light">
          <Users2 size={20} />
        </div>
        <div className="flex flex-col gap-1">
          <h2 className="n-h4 text-text-primary">You’re not on a team yet</h2>
          <p className="n-p3 text-text-secondary">
            Request to join a team and an admin will add you. Your day fills in once you’re on one.
          </p>
        </div>
      </div>

      <div className="flex flex-col gap-2">
        <label className="n-label-medium text-text-secondary" htmlFor="join-team-select">
          Team
        </label>
        <select
          id="join-team-select"
          value={teamId}
          onChange={(e) => setTeamId(e.target.value)}
          className="n-input w-full rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-text-primary"
        >
          <option value="" className="bg-card-elevated text-text-muted">
            {teams.length ? 'Select a team…' : 'No teams available yet'}
          </option>
          {teams.map((t) => (
            <option key={t.id} value={t.id} className="bg-card-elevated text-text-primary">
              {t.name}
            </option>
          ))}
        </select>
      </div>

      <div className="flex flex-col gap-2">
        <label className="n-label-medium text-text-secondary" htmlFor="join-team-note">
          Note <span className="text-text-muted">(optional)</span>
        </label>
        <textarea
          id="join-team-note"
          value={note}
          onChange={(e) => setNote(e.target.value)}
          rows={2}
          placeholder="Anything the admin should know…"
          className="n-input w-full resize-none rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-text-primary placeholder:text-text-muted"
        />
      </div>

      <button
        type="button"
        onClick={submit}
        disabled={!teamId}
        className="inline-flex h-11 w-full items-center justify-center rounded-xl bg-primary px-4 text-sm font-semibold text-[var(--on-accent)] transition-[filter] hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-60"
      >
        <Send size={15} className="mr-2" />
        Request to join
      </button>
    </div>
  );
};

export default JoinTeamPanel;
