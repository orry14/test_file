import React, { useMemo, useState } from 'react';
import { useAppDispatch } from '@store/store';
import { fetchRoster } from '@store/slices/teamsSlice';
import { usersApi } from '@services/api';
import { UserAvatar } from '@components/UserAvatar';
import { Select, type SelectOption } from '@components/Select';
import type { OrgNode } from '@data/orgHierarchy';

/**
 * The people nobody has placed in the org yet.
 *
 * This panel is the whole reason the org tree can be honest. The reporting lines
 * for most of the team simply aren't known — and the previous version of this
 * app filled that silence with invented managers (a "Dana Okoye" who doesn't
 * work here) that nobody noticed for months. An unknown that is *visible* gets
 * fixed; an unknown that is papered over does not.
 *
 * So: no guessing, no hiding. The gap is on screen, with the control to close it
 * right there. Assigning a manager writes to the real user row, and the person
 * moves out of this list and into the tree on the next render.
 */
export interface UnassignedPanelProps {
  /** People with no manager set. */
  people: OrgNode[];
  /** Everyone — the candidate managers to choose from. */
  nodes: OrgNode[];
  /** Only admins may set reporting lines; everyone else sees a read-only list. */
  canEdit: boolean;
  emptyHeadline?: string;
  emptyBody?: string;
}

export const UnassignedPanel: React.FC<UnassignedPanelProps> = ({
  people,
  nodes,
  canEdit,
  emptyHeadline = 'Unassigned',
  emptyBody = "These people don't have a manager set, so they aren't in the tree above.",
}) => {
  const dispatch = useAppDispatch();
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
      await usersApi.setManager(personId, managerId);
      // Re-read the roster so the tree above rebuilds from the saved rows rather
      // than from an optimistic guess that might not match what the API stored.
      await dispatch(fetchRoster());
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
          // simply not offering it. The leading blank is the resting state —
          // Select has no placeholder of its own.
          const options: SelectOption[] = [
            { value: '', label: saving === p.id ? 'Saving…' : 'Reports to…' },
            ...candidates.filter((c) => c.id !== p.id).map((c) => ({ value: c.id, label: c.name })),
          ];

          return (
            <li
              key={p.id}
              className="flex flex-col gap-3 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4"
            >
              <div className="flex min-w-0 items-center gap-3">
                <UserAvatar name={p.name} avatarUrl={p.avatarUrl} size={32} />
                <div className="min-w-0">
                  <p className="n-p3-medium truncate text-text-primary">{p.name}</p>
                  <p className="n-label-regular truncate text-text-muted">
                    {p.teams.length ? p.teams.join(' · ') : 'No team'}
                  </p>
                </div>
              </div>

              {canEdit ? (
                <div className="w-full sm:w-56 sm:shrink-0">
                  <Select
                    ariaLabel={`Set who ${p.name} reports to`}
                    options={options}
                    value=""
                    onChange={(managerId) => {
                      if (saving) return; // ignore clicks while a save is in flight
                      void assign(p.id, managerId);
                    }}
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

export default UnassignedPanel;
