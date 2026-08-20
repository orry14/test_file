import React, { useEffect, useState } from 'react';
import { Mail } from 'lucide-react';
import { ropeteamApi, type ApiProjectAccess } from '@services/api';
import { useToast } from '@components/Feedback/ToastProvider';

/**
 * "You were invited to a project" — the accept surface.
 *
 * Renders nothing when there is nothing pending, so it costs a signed-in member
 * who has no invitations exactly one request and no screen space.
 */
export const PendingInvitations: React.FC<{ onChanged?: () => void }> = ({ onChanged }) => {
  const toast = useToast();
  const [pending, setPending] = useState<ApiProjectAccess[]>([]);
  const [busy, setBusy] = useState(false);

  const load = React.useCallback(() => {
    void ropeteamApi
      .projectAccess()
      .then((r) => setPending(r.mine.filter((g) => g.status === 'pending')))
      .catch(() => setPending([]));
  }, []);

  useEffect(load, [load]);

  const respond = async (g: ApiProjectAccess, accept: boolean) => {
    setBusy(true);
    try {
      await ropeteamApi.respondCollaborator(g.projectKey, accept);
      toast.success(
        accept
          ? `You can now read ${g.projectName ?? g.projectKey}'s decisions.`
          : 'Invitation declined.',
      );
      load();
      onChanged?.();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not respond.');
    } finally {
      setBusy(false);
    }
  };

  if (!pending.length) return null;

  return (
    <section className="glass mb-4 rounded-2xl border border-amber-400/30 bg-amber-400/[0.06] p-4">
      <header className="mb-2 flex items-center gap-2">
        <Mail className="h-4 w-4 text-amber-300" />
        <h3 className="text-sm font-semibold">Project invitations</h3>
      </header>
      <ul className="flex flex-col gap-2">
        {pending.map((g) => (
          <li key={g.id} className="flex flex-wrap items-center justify-between gap-2 text-sm">
            <span>
              You were invited to read{' '}
              <strong>{g.projectName ?? g.projectKey}</strong>&rsquo;s decisions and specs.
              {g.note ? <em className="ml-1 text-text-muted">“{g.note}”</em> : null}
            </span>
            <span className="flex gap-2">
              <button
                type="button"
                onClick={() => respond(g, true)}
                disabled={busy}
                className="rounded-xl border border-white/10 bg-white/10 px-3 py-1.5 text-text-primary hover:bg-white/15 disabled:opacity-40"
              >
                Accept
              </button>
              <button
                type="button"
                onClick={() => respond(g, false)}
                disabled={busy}
                className="rounded-xl border border-white/10 px-3 py-1.5 text-text-secondary hover:text-text-primary disabled:opacity-40"
              >
                Decline
              </button>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
};

export default PendingInvitations;
