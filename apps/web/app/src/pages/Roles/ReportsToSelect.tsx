import React, { useMemo, useState } from 'react';
import { useAppDispatch } from '@store/store';
import { fetchRoster } from '@store/slices/teamsSlice';
import { usersApi } from '@services/api';
import { Select, type SelectOption } from '@components/Select';
import type { OrgNode } from '@data/orgHierarchy';

/**
 * Change or clear one person's reporting line.
 *
 * UnassignedPanel could only ever set a line, never revise one: it renders
 * `org.unassigned`, and the moment someone is given a manager they leave that
 * list and the control goes with them. A first guess at a reporting line is the
 * one most likely to be wrong, so the editable version has to live on the
 * roster, where every person is listed whether they are placed or not.
 *
 * Clearing is a real choice, not a mistake to guard against — a manager who
 * leaves should not stay on the org chart because the UI has no way to undo the
 * assignment. It returns the person to the unassigned list, which is the honest
 * state rather than a stale one.
 */
export interface ReportsToSelectProps {
  personId: string;
  /** Everyone in the org — the candidate managers, and the source of the current line. */
  nodes: OrgNode[];
  disabled?: boolean;
}

export const ReportsToSelect: React.FC<ReportsToSelectProps> = ({ personId, nodes, disabled }) => {
  const dispatch = useAppDispatch();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const current = nodes.find((n) => n.id === personId)?.parentId ?? '';

  // Self is excluded here; the server rejects cycles, and its message names the
  // person in the loop, which is more use than anything we could infer.
  const options = useMemo<SelectOption[]>(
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
      await usersApi.setManager(personId, managerId || null);
      // Re-read rather than patch locally: the tree is derived from the saved
      // rows, and a rejected write must not leave the UI showing a line that
      // was never stored.
      await dispatch(fetchRoster());
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save that reporting line');
    } finally {
      setSaving(false);
    }
  };

  // Select has no disabled prop, so the wrapper owns that state rather than
  // passing one that would be silently ignored.
  const locked = disabled || saving;

  return (
    <div className="flex flex-col items-start gap-1 sm:items-end">
      <div className="flex items-center gap-2">
        <span className="text-xs text-text-muted">Reports to</span>
        <div className={locked ? 'pointer-events-none opacity-50' : undefined}>
          <Select
            value={current}
            onChange={(v) => void save(v)}
            options={options}
            ariaLabel="Reports to"
            className="w-[170px]"
          />
        </div>
      </div>
      {error && <span className="text-xs text-tag-red">{error}</span>}
    </div>
  );
};
