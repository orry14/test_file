import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ChevronRight, UserMinus } from 'lucide-react';
import { getSubtreeSummary, type OrgNode } from '@data/orgHierarchy';
import { CORAL } from './TeamOverviewGraph';
import { useAppDispatch } from '@store/store';
import { fetchRoster } from '@store/slices/teamsSlice';
import { usersApi } from '@services/api';

/** Reads a theme CSS var at runtime — inline `style` props are plain JS values
 *  and can't reference Tailwind utility classes, so this is how the "dotted
 *  report" chip color stays token-backed. */
const cssVar = (name: string, fallback: string): string =>
  (typeof document !== 'undefined'
    ? getComputedStyle(document.documentElement).getPropertyValue(name).trim()
    : '') || fallback;

/**
 * Replaces the reporting tree on the drilled-in dashboard: just the people
 * one level down from whoever's page you're on. Click a row to drill into
 * their page — the breadcrumb (OrgBreadcrumb) is how you get back.
 */

const STATUS_DOT: Record<OrgNode['status'], string | null> = {
  active: null,
  blocked: CORAL,
  slack: '#9aa4b2',
};

const Row: React.FC<{
  node: OrgNode;
  dottedVia?: string;
  canEdit?: boolean;
  onUnassign?: (id: string) => void;
  removing?: boolean;
}> = ({ node, dottedVia, canEdit, onUnassign, removing }) => {
  const navigate = useNavigate();
  const { count, belay } = getSubtreeSummary(node.id);
  const dot = STATUS_DOT[node.status];

  return (
    <div className="flex w-full items-center gap-2 rounded-xl border border-white/[0.07] bg-white/[0.03] transition-colors hover:border-white/20 hover:bg-white/[0.05]">
      <button
        type="button"
        onClick={() => navigate(`/overview/${node.id}`)}
        className="flex min-w-0 flex-1 items-center justify-between gap-3 px-4 py-3 text-left"
      >
        <div className="flex min-w-0 items-center gap-3">
          <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full border border-white/10 bg-white/5 n-label-medium text-text-primary">
            {node.initials}
          </span>
          <div className="flex min-w-0 flex-col">
            <span className="flex items-center gap-2 n-p3-medium text-text-primary">
              {node.name}
              {dot && <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: dot }} />}
            </span>
            <span className="flex items-center gap-2 n-label-regular capitalize text-text-muted">
              {node.role}
              {dottedVia && (
                <span
                  className="rounded-full border px-2 py-0.5 text-[10px] normal-case leading-none"
                  style={{
                    borderColor: cssVar('--color-tag-purple-border', '#ad46ff'),
                    color: cssVar('--color-tag-purple', '#c27aff'),
                  }}
                >
                  dotted · {dottedVia}
                </span>
              )}
            </span>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-3">
          {count > 0 && (
            <span className="n-label-regular text-text-muted">
              {count} {count === 1 ? 'person' : 'people'}
              {belay > 0 && (
                <span style={{ color: CORAL }}>
                  {' '}
                  · {belay} need{belay === 1 ? 's' : ''} a belay
                </span>
              )}
            </span>
          )}
          <ChevronRight size={16} className="text-text-muted" />
        </div>
      </button>

      {/* Admin-only: clear this person's manager, moving them to Unassigned.
          Not offered for a dotted-line row — dotted reports don't own the
          reporting line shown here, so there's nothing here to clear. */}
      {canEdit && !dottedVia && onUnassign && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onUnassign(node.id);
          }}
          disabled={removing}
          title="Remove from this manager — moves to Unassigned"
          aria-label={`Remove ${node.name} from this manager`}
          className="mr-3 grid h-8 w-8 shrink-0 place-items-center rounded-lg text-text-muted transition-colors hover:bg-white/5 hover:text-coral disabled:cursor-not-allowed disabled:opacity-50"
        >
          <UserMinus size={15} />
        </button>
      )}
    </div>
  );
};

export interface DirectReportsListProps {
  /** Solid-line direct reports of the current node. */
  solid: OrgNode[];
  /** Dotted-line reports — someone else's primary report, also visible here for a specific project. */
  dotted?: { node: OrgNode; via: string }[];
  /** Only admins may clear a reporting line; everyone else just gets the read-only row. */
  canEdit?: boolean;
}

export const DirectReportsList: React.FC<DirectReportsListProps> = ({
  solid,
  dotted = [],
  canEdit,
}) => {
  const dispatch = useAppDispatch();
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (solid.length === 0 && dotted.length === 0) return null;

  const unassign = async (id: string): Promise<void> => {
    setRemovingId(id);
    setError(null);
    try {
      await usersApi.setManager(id, null);
      // Re-read the roster so the tree rebuilds from the saved rows, same
      // as UnassignedPanel does after an assign.
      await dispatch(fetchRoster());
    } catch (e) {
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
        <p className="mt-0.5 n-label-regular text-text-muted">click anyone to see their team</p>
      </div>
      {error && <p className="n-p3 text-coral">{error}</p>}
      <div className="flex flex-col gap-2">
        {solid.map((n) => (
          <Row
            key={n.id}
            node={n}
            canEdit={canEdit}
            onUnassign={unassign}
            removing={removingId === n.id}
          />
        ))}
        {dotted.map(({ node, via }) => (
          <Row key={`dotted-${node.id}`} node={node} dottedVia={via} />
        ))}
      </div>
    </div>
  );
};

export default DirectReportsList;
