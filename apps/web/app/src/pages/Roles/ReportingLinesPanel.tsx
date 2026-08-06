import React, { useMemo } from 'react';
import { UserAvatar } from '@components/UserAvatar';
import { ReportsToSelect } from './ReportsToSelect';
import type { OrgNode } from '@data/orgHierarchy';

/**
 * Everyone already placed in the tree, with their line editable.
 *
 * UnassignedPanel covers the opposite case and only that one: it lists people
 * with no manager, so assigning one removes them from it. Between them, the two
 * panels meant a reporting line could be set exactly once and never revised —
 * and the section itself was hidden whenever nobody was unassigned, so a fully
 * placed org had no reporting-line UI at all.
 *
 * Placed people are shown grouped under their manager, because the question
 * being answered here is "is this line right?", and that reads far better as a
 * manager and their reports than as an alphabetical list repeating the same name
 * down a column.
 */
export interface ReportingLinesPanelProps {
  /** Everyone in the org. */
  nodes: OrgNode[];
  /** Only admins may change reporting lines. */
  canEdit: boolean;
}

export const ReportingLinesPanel: React.FC<ReportingLinesPanelProps> = ({ nodes, canEdit }) => {
  const byManager = useMemo(() => {
    const nameOf = new Map(nodes.map((n) => [n.id, n.name]));
    const groups = new Map<string, OrgNode[]>();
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
                    <UserAvatar name={p.name} avatarUrl={p.avatarUrl} size={32} />
                    <span className="truncate text-sm font-medium text-text-primary">{p.name}</span>
                  </div>
                  {canEdit ? (
                    <ReportsToSelect personId={p.id} nodes={nodes} />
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
