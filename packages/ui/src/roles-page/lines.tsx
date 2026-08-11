import React, { useMemo, useState } from 'react';
import { PersonAvatar } from '../overview/avatar.js';
import { RoleSelect, type RoleOption } from '../teams-page/bits.js';
import type { RolesOrgNode } from './types.js';

/** The web Select's resting look — the reporting-line pickers wear it. */
const TRIGGER =
  'rounded-xl border border-white/10 bg-white/5 py-2.5 pl-4 pr-9 n-p3-medium text-text-primary transition-all hover:bg-white/[0.08] focus:border-primary-border focus:outline-none';

export type SetManager = (personId: string, managerId: string | null) => Promise<unknown>;

/**
 * Change or clear one person's reporting line.
 *
 * Clearing is a real choice, not a mistake to guard against — a manager who
 * leaves should not stay on the org chart because the UI has no way to undo
 * the assignment. It returns the person to the unassigned list, which is the
 * honest state rather than a stale one.
 */
export const ReportsToSelect: React.FC<{
  personId: string;
  /** Everyone in the org — the candidate managers, and the source of the current line. */
  nodes: RolesOrgNode[];
  setManager: SetManager;
  disabled?: boolean;
}> = ({ personId, nodes, setManager, disabled }) => {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const current = nodes.find((n) => n.id === personId)?.parentId ?? '';

  // Self is excluded here; the server rejects cycles, and its message names the
  // person in the loop, which is more use than anything we could infer.
  const options = useMemo<RoleOption[]>(
    () => [
      { value: '', label: 'No manager' },
      ...nodes
        .filter((n) => n.id !== personId)
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((n) => ({ value: n.id, label: n.name })),
    ],
    [nodes, personId],
  );

  const save = async (managerId: string): Promise<void> => {
    if (managerId === current) return;
    setSaving(true);
    setError(null);
    try {
      // The source re-reads rather than patching locally: the tree is derived
      // from the saved rows, and a rejected write must not leave the UI
      // showing a line that was never stored.
      await setManager(personId, managerId || null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save that reporting line');
    } finally {
      setSaving(false);
    }
  };

  const locked = disabled || saving;

  return (
    <div className="flex flex-col items-start gap-1 sm:items-end">
      <div className="flex items-center gap-2">
        <span className="text-xs text-text-muted">Reports to</span>
        <div className={locked ? 'pointer-events-none opacity-50' : undefined}>
          <RoleSelect
            value={current}
            onChange={(v) => void save(v)}
            options={options}
            ariaLabel="Reports to"
            triggerClassName={`w-[170px] ${TRIGGER}`}
          />
        </div>
      </div>
      {error && <span className="text-xs text-tag-red">{error}</span>}
    </div>
  );
};

/**
 * Everyone already placed in the tree, with their line editable. Placed people
 * are grouped under their manager, because the question being answered is
 * "is this line right?", and that reads far better as a manager and their
 * reports than as an alphabetical list repeating the same name down a column.
 */
export const ReportingLinesPanel: React.FC<{
  /** Everyone in the org. */
  nodes: RolesOrgNode[];
  /** Only admins may change reporting lines. */
  canEdit: boolean;
  setManager: SetManager;
}> = ({ nodes, canEdit, setManager }) => {
  const byManager = useMemo(() => {
    const nameOf = new Map(nodes.map((n) => [n.id, n.name]));
    const groups = new Map<string, RolesOrgNode[]>();
    for (const n of nodes) {
      if (!n.parentId) continue;
      const list = groups.get(n.parentId) ?? [];
      list.push(n);
      groups.set(n.parentId, list);
    }
    return [...groups.entries()]
      .map(([managerId, reports]) => ({
        managerId,
        // A manager who was removed from the org leaves their reports pointing at
        // a name we no longer have; saying so is more useful than an empty header.
        managerName: nameOf.get(managerId) ?? 'Someone no longer in the org',
        reports: [...reports].sort((a, b) => a.name.localeCompare(b.name)),
      }))
      .sort((a, b) => a.managerName.localeCompare(b.managerName));
  }, [nodes]);

  if (byManager.length === 0) return null;

  return (
    <section className="glass flex flex-col gap-4 rounded-2xl p-4 sm:p-5">
      <div className="flex flex-col gap-1">
        <p className="n-p2 text-text-secondary">Reporting lines</p>
        <p className="n-p3 text-text-muted">
          {canEdit
            ? 'Who reports to whom. Change a line here, or clear it to move someone back to unassigned.'
            : 'Who reports to whom. Only an admin can change these.'}
        </p>
      </div>

      <div className="flex flex-col gap-5">
        {byManager.map(({ managerId, managerName, reports }) => (
          <div key={managerId} className="flex flex-col gap-2">
            <p className="n-label-semibold uppercase tracking-wide text-text-muted">{managerName}</p>
            <ul className="flex flex-col gap-2">
              {reports.map((p) => (
                <li
                  key={p.id}
                  className="flex flex-col gap-3 rounded-xl border border-white/[0.06] bg-white/[0.03] px-3 py-2.5 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <PersonAvatar name={p.name} avatarUrl={p.avatarUrl ?? undefined} size={32} />
                    <span className="truncate text-sm font-medium text-text-primary">{p.name}</span>
                  </div>
                  {canEdit ? (
                    <ReportsToSelect personId={p.id} nodes={nodes} setManager={setManager} />
                  ) : (
                    <span className="shrink-0 text-xs text-text-muted">Reports to {managerName}</span>
                  )}
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </section>
  );
};

/**
 * The people nobody has placed in the org yet. No guessing, no hiding: the gap
 * is on screen, with the control to close it right there. Assigning a manager
 * writes to the real user row, and the person moves out of this list and into
 * the tree on the next render.
 */
export interface UnassignedPanelProps {
  /** People with no manager set. */
  people: RolesOrgNode[];
  /** Everyone — the candidate managers to choose from. */
  nodes: RolesOrgNode[];
  /** Only admins may set reporting lines; everyone else sees a read-only list. */
  canEdit: boolean;
  setManager: SetManager;
  emptyHeadline?: string;
  emptyBody?: string;
}

export const UnassignedPanel: React.FC<UnassignedPanelProps> = ({
  people,
  nodes,
  canEdit,
  setManager,
  emptyHeadline = 'Unassigned',
  emptyBody = "These people don't have a manager set, so they aren't in the tree above.",
}) => {
  const [saving, setSaving] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const candidates = useMemo(
    () => [...nodes].sort((a, b) => a.name.localeCompare(b.name)),
    [nodes],
  );

  const assign = async (personId: string, managerId: string): Promise<void> => {
    if (!managerId) return;
    setSaving(personId);
    setError(null);
    try {
      await setManager(personId, managerId);
    } catch (e) {
      // The API rejects cycles and self-management — surface its reason verbatim
      // rather than a generic failure, because the reason is the useful part.
      setError(e instanceof Error ? e.message : 'Could not set the manager.');
    } finally {
      setSaving(null);
    }
  };

  if (people.length === 0) return null;

  return (
    <section className="rounded-2xl border border-white/10 bg-white/5 flex flex-col gap-4 p-5">
      <div className="flex flex-col gap-1">
        <div className="flex items-center gap-2">
          <h2 className="n-h4 text-text-primary">{emptyHeadline}</h2>
          <span className="rounded-full bg-white/10 px-2 py-0.5 text-xs text-text-secondary">
            {people.length}
          </span>
        </div>
        <p className="n-p3 text-text-secondary">{emptyBody}</p>
      </div>

      {error && <p className="n-p2 text-error">{error}</p>}

      <ul className="flex flex-col divide-y divide-border">
        {people.map((p) => {
          // Nobody may be their own manager; the API enforces this too, but
          // offering the option and then erroring is a worse experience than
          // simply not offering it. The leading blank is the resting state.
          const options: RoleOption[] = [
            { value: '', label: saving === p.id ? 'Saving…' : 'Reports to…' },
            ...candidates.filter((c) => c.id !== p.id).map((c) => ({ value: c.id, label: c.name })),
          ];

          return (
            <li
              key={p.id}
              className="flex flex-col gap-3 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4"
            >
              <div className="flex min-w-0 items-center gap-3">
                <PersonAvatar name={p.name} avatarUrl={p.avatarUrl ?? undefined} size={32} />
                <div className="min-w-0">
                  <p className="n-p3-medium truncate text-text-primary">{p.name}</p>
                  <p className="n-label-regular truncate text-text-muted">
                    {p.teams?.length ? p.teams.join(' · ') : 'No team'}
                  </p>
                </div>
              </div>

              {canEdit ? (
                <div className="w-full sm:w-56 sm:shrink-0">
                  <RoleSelect
                    ariaLabel={`Set who ${p.name} reports to`}
                    options={options}
                    value=""
                    onChange={(managerId) => {
                      if (saving) return; // ignore clicks while a save is in flight
                      void assign(p.id, managerId);
                    }}
                    triggerClassName={`w-full ${TRIGGER}`}
                  />
                </div>
              ) : (
                <span className="n-p3 shrink-0 text-text-secondary">No manager set</span>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
};
