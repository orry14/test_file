import React, { useEffect, useState } from 'react';
import { Check, Loader2, UserPlus, X } from 'lucide-react';
import {
  ropeteamApi,
  usersApi,
  type ApiProjectCollaborator,
  type ApiUser,
} from '@services/api';
import { useToast } from '@components/Feedback/ToastProvider';

/**
 * Who else can read this project's context.
 *
 * A collaborator is NOT a teammate: the grant opens this project's decisions
 * and specs and nothing else — no transcripts, no screenshots, no other
 * project, and no change to who can see whom anywhere else in Ropeteam. The
 * copy says so, because a permission nobody can describe is one nobody can
 * consent to.
 */
export const CollaboratorsPanel: React.FC<{ projectKey: string; projectName: string }> = ({
  projectKey,
  projectName,
}) => {
  const toast = useToast();
  const [rows, setRows] = useState<ApiProjectCollaborator[] | null>(null);
  const [roster, setRoster] = useState<ApiUser[]>([]);
  const [pick, setPick] = useState('');
  const [busy, setBusy] = useState(false);
  const [denied, setDenied] = useState(false);

  const load = React.useCallback(() => {
    void ropeteamApi
      .projectAccess(projectKey)
      .then((r) => setRows(r.collaborators))
      .catch(() => setDenied(true));
  }, [projectKey]);

  useEffect(() => {
    load();
    void usersApi.list().then(setRoster).catch(() => setRoster([]));
  }, [load]);

  const invite = async () => {
    if (!pick) return;
    setBusy(true);
    try {
      await ropeteamApi.inviteCollaborator(projectKey, pick);
      toast.success('Invitation sent. They read nothing until they accept.');
      setPick('');
      load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not invite them.');
    } finally {
      setBusy(false);
    }
  };

  /**
   * Answer an access REQUEST. The mirror of `invite`: there, the project picks
   * a person; here, a person has already asked and the project answers. A
   * request grants nothing until this runs, so the row sitting at `requested`
   * is a question, not a permission.
   */
  const decide = async (memberId: string, name: string, approve: boolean) => {
    setBusy(true);
    try {
      await ropeteamApi.decideProjectAccess(projectKey, memberId, approve);
      toast.success(
        approve
          ? `${name} can now read this project's decisions and specs.`
          : `Declined ${name}'s request. They still have no access.`,
      );
      load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not answer that request.');
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (memberId: string, name: string) => {
    setBusy(true);
    try {
      await ropeteamApi.revokeCollaborator(projectKey, memberId);
      toast.success(`${name} can no longer read ${projectName}.`);
      load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not revoke access.');
    } finally {
      setBusy(false);
    }
  };

  if (denied) return null;
  if (!rows) {
    return (
      <div className="flex items-center gap-2 text-sm text-text-muted">
        <Loader2 className="h-4 w-4 animate-spin" /> Loading collaborators…
      </div>
    );
  }

  const invitable = roster.filter(
    (u) => u.status !== 'deactivated' && !rows.some((r) => r.memberId === u.id),
  );

  return (
    <section className="glass rounded-2xl border border-white/10 p-4">
      <header className="mb-1 flex items-center gap-2">
        <UserPlus className="h-4 w-4 text-text-muted" />
        <h3 className="text-sm font-semibold">Collaborators</h3>
      </header>
      <p className="mb-3 n-p3 text-text-muted">
        A collaborator can read {projectName}&rsquo;s decisions and specs — through the app and
        through their own Claude. They do not gain access to conversations, screenshots, or any
        other project.
      </p>

      <div className="mb-3 flex gap-2">
        <select
          value={pick}
          onChange={(e) => setPick(e.target.value)}
          className="flex-1 rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-sm text-text-secondary"
          aria-label="Person to invite"
        >
          <option value="">Invite someone…</option>
          {invitable.map((u) => (
            <option key={u.id} value={u.id}>
              {u.name || u.email}
            </option>
          ))}
        </select>
        <button
          type="button"
          onClick={invite}
          disabled={!pick || busy}
          className="rounded-xl border border-white/10 bg-white/10 px-3 py-2 text-sm text-text-primary hover:bg-white/15 disabled:opacity-40"
        >
          Invite
        </button>
      </div>

      {rows.length === 0 ? (
        <p className="text-sm text-text-muted">Nobody outside the project team yet.</p>
      ) : (
        <ul className="flex flex-col gap-1">
          {rows.map((c) => (
            <li
              key={c.memberId}
              className="flex items-center justify-between rounded-xl px-2 py-1.5 text-sm hover:bg-white/5"
            >
              <span className="flex items-center gap-2">
                <span>{c.name}</span>
                <span
                  className={
                    c.status === 'active'
                      ? 'rounded-md bg-emerald-500/15 px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-emerald-300'
                      : c.status === 'requested'
                        ? 'rounded-md bg-sky-500/15 px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-sky-300'
                        : c.status === 'pending'
                          ? 'rounded-md bg-amber-500/15 px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-amber-300'
                          : 'rounded-md bg-white/10 px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-text-muted'
                  }
                >
                  {c.status === 'requested' ? 'asked to join' : c.status}
                </span>
              </span>
              {c.status === 'requested' ? (
                <span className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => decide(c.memberId, c.name, true)}
                    disabled={busy}
                    title="Approve this request"
                    aria-label={`Approve ${c.name}'s access request`}
                    className="rounded-lg p-1 text-emerald-300 hover:bg-emerald-500/15 disabled:opacity-40"
                  >
                    <Check className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => decide(c.memberId, c.name, false)}
                    disabled={busy}
                    title="Decline this request"
                    aria-label={`Decline ${c.name}'s access request`}
                    className="rounded-lg p-1 text-text-muted hover:bg-white/10 hover:text-text-primary disabled:opacity-40"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </span>
              ) : c.status !== 'revoked' && (
                <button
                  type="button"
                  onClick={() => revoke(c.memberId, c.name)}
                  disabled={busy}
                  title="Revoke access"
                  aria-label={`Revoke ${c.name}'s access`}
                  className="rounded-lg p-1 text-text-muted hover:bg-white/10 hover:text-text-primary disabled:opacity-40"
                >
                  <X className="h-4 w-4" />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      <p className="mt-3 n-p3 text-text-muted">
        Revoking stops new access immediately, including access they would otherwise have through
        a shared team. It cannot recall context their Claude has already read.
      </p>
    </section>
  );
};

export default CollaboratorsPanel;
