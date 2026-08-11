import React, { useState } from 'react';
import { PersonAvatar } from './avatar.js';
import { ChevronRightIcon, UserMinusIcon } from './icons.js';
import { CORAL, type OverviewPerson } from './model.js';
import type { ReportGroup } from './hierarchy.js';

/**
 * The drill-down list under the graph: the people one level down from
 * whoever's page you're on. Click a row to drill into their page — the
 * breadcrumb is how you get back. In fallback mode (no reporting lines set
 * anywhere) the groups carry team labels instead of reporting edges.
 */

const Row: React.FC<{
  person: OverviewPerson;
  summary: { count: number; belay: number };
  canUnassign: boolean;
  removing: boolean;
  onOpen: (person: OverviewPerson) => void;
  onUnassign?: (id: string) => void;
}> = ({ person, summary, canUnassign, removing, onOpen, onUnassign }) => (
  <div className="flex w-full items-center gap-2 rounded-xl border border-white/[0.07] bg-white/[0.03] transition-colors hover:border-white/20 hover:bg-white/[0.05]">
    <button
      type="button"
      onClick={() => onOpen(person)}
      className="flex min-w-0 flex-1 items-center justify-between gap-3 px-4 py-3 text-left"
    >
      <div className="flex min-w-0 items-center gap-3">
        <PersonAvatar name={person.name} avatarUrl={person.avatarUrl} size={36} />
        <div className="flex min-w-0 flex-col">
          <span className="flex items-center gap-2 n-p3-medium text-text-primary">
            {person.name}
            {person.blocked && (
              <span
                className="h-2 w-2 shrink-0 rounded-full"
                style={{ background: CORAL }}
                title="Needs help"
              />
            )}
          </span>
          {person.role && (
            <span className="n-label-regular capitalize text-text-muted">{person.role}</span>
          )}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-3">
        {summary.count > 0 && (
          <span className="n-label-regular text-text-muted">
            {summary.count} {summary.count === 1 ? 'person' : 'people'}
            {summary.belay > 0 && (
              <span style={{ color: CORAL }}>
                {' '}
                · {summary.belay} need{summary.belay === 1 ? 's' : ''} help
              </span>
            )}
          </span>
        )}
        <ChevronRightIcon size={16} className="text-text-muted" />
      </div>
    </button>

    {/* Admin-only: clear this person's manager, moving them to Unassigned. Only
        offered on a row that actually has a reporting line to clear. */}
    {canUnassign && onUnassign && (
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onUnassign(person.id);
        }}
        disabled={removing}
        title="Remove from this manager — moves to Unassigned"
        aria-label={`Remove ${person.name} from this manager`}
        className="mr-3 grid h-8 w-8 shrink-0 place-items-center rounded-lg text-text-muted transition-colors hover:bg-white/5 hover:text-error disabled:cursor-not-allowed disabled:opacity-50"
      >
        <UserMinusIcon size={15} />
      </button>
    )}
  </div>
);

export interface DirectReportsListProps {
  groups: ReportGroup[];
  subtitle: string;
  summaryOf: (id: string) => { count: number; belay: number };
  /** Only admins may clear reporting lines; rows without one never offer it. */
  canEdit?: boolean;
  onOpen: (person: OverviewPerson) => void;
  /** Clear a person's manager. Reject to surface the reason verbatim. */
  onUnassign?: (id: string) => Promise<void>;
}

export const DirectReportsList: React.FC<DirectReportsListProps> = ({
  groups,
  subtitle,
  summaryOf,
  canEdit,
  onOpen,
  onUnassign,
}) => {
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (groups.every((g) => g.people.length === 0)) return null;

  const unassign = async (id: string): Promise<void> => {
    if (removingId) return;
    setRemovingId(id);
    setError(null);
    try {
      await onUnassign?.(id);
    } catch (e) {
      // The API rejects cycles and self-management — the reason is the useful part.
      setError(e instanceof Error ? e.message : 'Could not clear the manager.');
    } finally {
      setRemovingId(null);
    }
  };

  return (
    <div className="flex flex-col gap-5 rounded-2xl border border-white/10 bg-white/[0.04] p-5 md:p-6">
      <div>
        <p className="eyebrow">Reports</p>
        <h2 className="mt-1 n-h4 text-text-primary">Direct reports</h2>
        <p className="mt-0.5 n-label-regular text-text-muted">{subtitle}</p>
      </div>
      {error && <p className="n-p3 text-error">{error}</p>}
      {groups.map((g, i) => (
        <div key={g.label ?? i} className="flex flex-col gap-2">
          {g.label && (
            <h3 className="n-label-semibold uppercase tracking-wide text-text-muted">{g.label}</h3>
          )}
          {g.people.map((p) => (
            <Row
              key={p.id}
              person={p}
              summary={summaryOf(p.id)}
              canUnassign={Boolean(canEdit && onUnassign && p.managerId)}
              removing={removingId === p.id}
              onOpen={onOpen}
              onUnassign={(id) => void unassign(id)}
            />
          ))}
        </div>
      ))}
    </div>
  );
};

export default DirectReportsList;
