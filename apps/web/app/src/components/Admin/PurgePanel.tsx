import React, { useEffect, useMemo, useState } from 'react';
import { Trash2, X } from 'lucide-react';
import { useAppSelector } from '@store/store';
import { selectIsAdmin } from '@store/slices/userSlice';
import { selectRoster } from '@store/slices/teamsSlice';
import { ropeteamApi } from '@services/api';

/** Cmd/Ctrl + Shift + K. Deliberately absent from the nav — a maintenance tool,
 *  not a feature. Not a security boundary either: the endpoint is admin-only
 *  server-side, which is what actually protects it. */
const SHORTCUT_HINT = '⌘⇧K';

/**
 * Delete synced activity for one member — a project, a date range, or both.
 * Exists for the stretch before launch where test data needs to disappear from
 * everyone else's dashboards without waiting on a rebuild.
 *
 * Mounts only for admins and opens only via the shortcut above.
 */
export const PurgePanel: React.FC = () => {
  const isAdmin = useAppSelector(selectIsAdmin);
  const roster = useAppSelector(selectRoster);
  const [open, setOpen] = useState(false);
  const [memberId, setMemberId] = useState('');
  const [project, setProject] = useState('');
  const [before, setBefore] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isAdmin) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setOpen((v) => !v);
      }
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [isAdmin]);

  const people = useMemo(
    () => [...roster].sort((a, b) => a.name.localeCompare(b.name)),
    [roster],
  );

  if (!isAdmin || !open) return null;

  const run = async () => {
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const r = await ropeteamApi.purge({
        memberId,
        project: project.trim() || undefined,
        // A date input gives a local calendar day; send the instant it starts.
        before: before ? new Date(`${before}T00:00:00`).toISOString() : undefined,
      });
      setResult(
        `Removed ${r.removed.sessions} sessions, ${r.removed.checkins} check-ins, ` +
          `${r.removed.trail} trail points.` +
          (r.excludedProjects.length
            ? ` Excluded from future syncs: ${r.excludedProjects.join(', ')}.`
            : '') +
          (r.windowsStale
            ? " KPI totals are device-computed and will catch up on that member's next sync."
            : ''),
      );
      setProject('');
      setBefore('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Purge failed');
    } finally {
      setBusy(false);
    }
  };

  const ready = Boolean(memberId) && Boolean(project.trim() || before);

  return (
    <div
      className="fixed inset-0 z-[60] grid place-items-center bg-black/60 p-4 backdrop-blur-sm"
      onClick={() => !busy && setOpen(false)}
      role="presentation"
    >
      <div
        className="flex w-full max-w-lg flex-col gap-4 rounded-2xl border border-white/10 bg-card-elevated p-6 shadow-[0_24px_60px_rgba(0,0,0,0.55)]"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="Purge member data"
      >
        <div className="flex items-start justify-between gap-4">
          <div>
            <p className="eyebrow">Maintenance · {SHORTCUT_HINT}</p>
            <h2 className="n-h4 text-text-primary">Purge synced data</h2>
            <p className="n-label-regular mt-0.5 text-text-muted">
              Deletes activity from everyone's view. A project also stops syncing.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setOpen(false)}
            aria-label="Close"
            className="grid h-8 w-8 shrink-0 place-items-center rounded-full border border-white/10 bg-white/5 text-text-secondary transition-colors hover:text-text-primary"
          >
            <X size={15} />
          </button>
        </div>

        <label className="flex flex-col gap-1.5">
          <span className="n-label-medium text-text-secondary">Member</span>
          <select
            value={memberId}
            onChange={(e) => setMemberId(e.target.value)}
            className="rounded-xl border border-white/10 bg-white/5 px-3 py-2 n-p3 text-text-primary focus:outline-none"
          >
            <option value="" className="bg-card-elevated">
              Pick a member…
            </option>
            {people.map((m) => (
              <option key={m.id} value={m.id} className="bg-card-elevated">
                {m.name} · {m.email}
              </option>
            ))}
          </select>
        </label>

        <label className="flex flex-col gap-1.5">
          <span className="n-label-medium text-text-secondary">Project name</span>
          <input
            value={project}
            onChange={(e) => setProject(e.target.value)}
            placeholder="e.g. scratch-repo"
            className="rounded-xl border border-white/10 bg-white/5 px-3 py-2 n-p3 text-text-primary placeholder-text-dim focus:outline-none"
          />
        </label>

        <label className="flex flex-col gap-1.5">
          <span className="n-label-medium text-text-secondary">Delete activity before</span>
          <input
            type="date"
            value={before}
            onChange={(e) => setBefore(e.target.value)}
            className="rounded-xl border border-white/10 bg-white/5 px-3 py-2 n-p3 text-text-primary focus:outline-none"
          />
        </label>

        {error && <p className="n-label-medium text-error">{error}</p>}
        {result && <p className="n-label-regular text-text-secondary">{result}</p>}

        <button
          type="button"
          onClick={run}
          disabled={busy || !ready}
          className="flex items-center justify-center gap-2 rounded-lg bg-error px-4 py-2.5 n-p3-medium text-white transition-[filter] hover:brightness-110 disabled:opacity-50"
        >
          <Trash2 size={14} /> {busy ? 'Purging…' : 'Delete permanently'}
        </button>
      </div>
    </div>
  );
};

export default PurgePanel;
