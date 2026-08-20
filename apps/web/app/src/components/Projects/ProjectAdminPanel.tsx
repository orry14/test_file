import React, { useEffect, useState } from 'react';
import { Crown, Eye, EyeOff, Loader2, ShieldCheck } from 'lucide-react';
import { ropeteamApi, type ApiProjectAdminView } from '@services/api';
import { loadActiveOrg } from '@services/authStorage';
import { useToast } from '@components/Feedback/ToastProvider';

/**
 * Owner/admin controls for the two project settings that gate authorization:
 * the FOUNDER (who holds native read access) and DISCOVERABILITY (whether
 * non-members can find and request the project).
 *
 * This panel renders only for org owners/admins, and the server enforces the
 * same rule regardless — the client gate is convenience, not the boundary.
 * Changing the founder requires an explicit confirmation and states plainly
 * what native access means, because it grants read access to a real person.
 */
export const ProjectAdminPanel: React.FC<{ projectKey: string }> = ({ projectKey }) => {
  const toast = useToast();
  const role = loadActiveOrg()?.role;
  const isStaff = role === 'owner' || role === 'admin';

  const [view, setView] = useState<ApiProjectAdminView | null>(null);
  const [busy, setBusy] = useState(false);
  const [pick, setPick] = useState('');
  const [confirming, setConfirming] = useState(false);

  const load = React.useCallback(() => {
    if (!isStaff) return;
    void ropeteamApi
      .projectAdmin(projectKey)
      .then((v) => {
        setView(v);
        setPick(v.founder?.memberId ?? '');
      })
      .catch(() => setView(null));
  }, [projectKey, isStaff]);

  useEffect(() => {
    setConfirming(false);
    load();
  }, [load]);

  if (!isStaff) return null;

  const toggleDiscoverable = async () => {
    if (!view) return;
    setBusy(true);
    try {
      const next = await ropeteamApi.setProjectDiscoverable(projectKey, !view.discoverable);
      setView(next);
      toast.success(
        next.discoverable
          ? 'Discovery on — members outside the project can now find it and request access.'
          : 'Discovery off — the project is hidden from non-members again.',
      );
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not change discovery.');
    } finally {
      setBusy(false);
    }
  };

  const applyFounder = async () => {
    if (!view || !pick || pick === view.founder?.memberId) return;
    setBusy(true);
    try {
      // The confirmation token: what we believe the current founder is. If it
      // changed under us the server refuses, and we reload.
      const next = await ropeteamApi.setProjectFounder(
        projectKey,
        pick,
        view.founder?.memberId ?? null,
      );
      setView(next);
      setConfirming(false);
      toast.success(`Founder set to ${next.founder?.name ?? pick}. They now have native access.`);
    } catch (e) {
      setConfirming(false);
      toast.error(e instanceof Error ? e.message : 'Could not set the founder.');
      load();
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="mt-4 rounded-2xl border border-amber-500/20 bg-amber-500/[0.03] p-4">
      <h3 className="mb-1 flex items-center gap-2 text-sm font-semibold">
        <ShieldCheck className="h-4 w-4 text-amber-300" /> Project settings (owner/admin)
      </h3>
      <p className="mb-3 n-p3 text-text-muted">
        These two settings control access. The <strong>founder</strong> is the one member with
        native read access without a grant; <strong>discovery</strong> controls whether people
        outside the project can find and request it.
      </p>

      {view === null ? (
        <p className="text-sm text-text-muted">
          <Loader2 className="mr-1 inline h-3.5 w-3.5 animate-spin" /> Loading settings…
        </p>
      ) : (
        <div className="flex flex-col gap-4">
          {/* Discoverability */}
          <div className="flex items-center justify-between gap-3">
            <div className="text-sm">
              <span className="flex items-center gap-2 font-medium">
                {view.discoverable ? (
                  <Eye className="h-4 w-4 text-emerald-300" />
                ) : (
                  <EyeOff className="h-4 w-4 text-text-muted" />
                )}
                Discovery is {view.discoverable ? 'ON' : 'OFF'}
              </span>
              <span className="text-text-muted">
                {view.discoverable
                  ? 'Non-members can see this project by name and request access. No context is exposed until you approve.'
                  : 'Hidden from non-members. Only granted members, the founder and org staff can see it.'}
              </span>
            </div>
            <button
              type="button"
              onClick={() => void toggleDiscoverable()}
              disabled={busy}
              className="shrink-0 rounded-xl border border-white/10 px-3 py-1.5 text-sm hover:bg-white/10 disabled:opacity-40"
            >
              {view.discoverable ? 'Turn off' : 'Turn on'}
            </button>
          </div>

          {/* Founder */}
          <div className="border-t border-white/10 pt-3">
            <span className="mb-1 flex items-center gap-2 text-sm font-medium">
              <Crown className="h-4 w-4 text-amber-300" /> Founder
              <span className="text-text-muted">
                {view.founder ? `— currently ${view.founder.name}` : '— not set (legacy project)'}
              </span>
            </span>
            <p className="mb-2 n-p3 text-text-muted">
              The founder has native read access to this project without a grant. Choose someone who
              genuinely worked on it. Everyone else uses explicit grants.
            </p>
            <div className="flex items-center gap-2">
              <select
                value={pick}
                onChange={(e) => {
                  setPick(e.target.value);
                  setConfirming(false);
                }}
                className="w-full rounded-xl border border-white/10 bg-white/5 px-3 py-1.5 text-sm outline-none"
              >
                <option value="">Select a member…</option>
                {view.members.map((m) => (
                  <option key={m.memberId} value={m.memberId}>
                    {m.name}
                    {m.isFounder ? ' (current founder)' : ''}
                  </option>
                ))}
              </select>
              {confirming ? (
                <button
                  type="button"
                  onClick={() => void applyFounder()}
                  disabled={busy}
                  className="shrink-0 rounded-xl bg-amber-500/20 px-3 py-1.5 text-sm text-amber-200 hover:bg-amber-500/30 disabled:opacity-40"
                >
                  Confirm change
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirming(true)}
                  disabled={busy || !pick || pick === view.founder?.memberId}
                  className="shrink-0 rounded-xl border border-white/10 px-3 py-1.5 text-sm hover:bg-white/10 disabled:opacity-40"
                >
                  Set founder
                </button>
              )}
            </div>
            {confirming && (
              <p className="mt-2 n-p3 text-amber-300/90">
                This gives {view.members.find((m) => m.memberId === pick)?.name ?? 'this member'}{' '}
                native read access to the project. Confirm to apply.
              </p>
            )}
          </div>
        </div>
      )}
    </section>
  );
};

export default ProjectAdminPanel;
