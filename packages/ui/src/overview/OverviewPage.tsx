import React, { useMemo } from 'react';
import { buildOverviewHierarchy } from './hierarchy.js';
import { CornerUpRightIcon } from './icons.js';
import { OrgBreadcrumb } from './OrgBreadcrumb.js';
import { TeamOverviewGraph } from './TeamOverviewGraph.js';
import { DirectReportsList } from './DirectReportsList.js';
import { MemberCheckinTable } from './MemberCheckinTable.js';
import type { OverviewPerson } from './model.js';

/**
 * The manager/admin Overview — one shared page for both apps: graph, drill-
 * down, personal snapshot, leaf view and check-in table over one hierarchy
 * (see hierarchy.ts). Presentational: the apps map their own data onto
 * OverviewPerson, inject navigation, and fill the slots (the web's digest
 * card and Unassigned panel, the desktop's digest-cached story).
 */
export interface OverviewPageProps {
  /** Everyone visible to this viewer, already shaped. */
  people: OverviewPerson[];
  /** Drill-down target — the web's :userId, the desktop's nav arg. Null/absent = top level. */
  scopeId?: string | null;
  /** App-owned page header (greeting block); the desktop keeps its window chrome instead. */
  header?: React.ReactNode;
  /** The team digest card — web injects TeamStoryCard, desktop its TeamStory. */
  storySlot?: React.ReactNode;
  /** Shown at the top level in fallback mode — the web's Unassigned panel. */
  assignSlot?: React.ReactNode;
  /** Gates reporting-line writes (the per-row unassign button). */
  isAdmin?: boolean;
  /** Hides a fallback reports section that would only list the viewer themself. */
  currentUserId?: string;
  loading?: boolean;
  loadingSlot?: React.ReactNode;
  error?: string | null;
  /** The personal-snapshot / leaf card body — each app renders its own member detail. */
  renderMemberDetail: (person: OverviewPerson) => React.ReactNode;
  /** Drill into a person's own scoped Overview (null = back to the top). */
  onOpenOverview: (id: string | null) => void;
  /** Open a member's full analytics. */
  onOpenMember: (person: OverviewPerson) => void;
  /** Clear a person's manager. Reject to surface the reason. */
  onUnassign?: (id: string) => Promise<void>;
}

export const OverviewPage: React.FC<OverviewPageProps> = ({
  people,
  scopeId = null,
  header,
  storySlot,
  assignSlot,
  isAdmin,
  currentUserId,
  loading,
  loadingSlot,
  error,
  renderMemberDetail,
  onOpenOverview,
  onOpenMember,
  onUnassign,
}) => {
  const hierarchy = useMemo(() => buildOverviewHierarchy(people), [people]);

  const scope = scopeId ? hierarchy.byId.get(scopeId) : undefined;
  const effectiveScopeId = scope ? scope.id : null;

  const groups = useMemo(
    () => hierarchy.reportGroupsAt(effectiveScopeId),
    [hierarchy, effectiveScopeId],
  );
  const ancestors = useMemo(
    () => (scope ? hierarchy.ancestorsOf(scope.id) : []),
    [hierarchy, scope],
  );
  const scopedMembers = useMemo(
    () => hierarchy.membersAt(effectiveScopeId),
    [hierarchy, effectiveScopeId],
  );
  const scopedTeams = useMemo(() => {
    const teams = new Set<string>();
    for (const p of scopedMembers) for (const t of p.teams) teams.add(t);
    return [...teams];
  }, [scopedMembers]);

  const isLeaf = Boolean(scope) && groups.length === 0;

  // A fallback section that would only list the viewer themself is noise — a
  // solo org needs no drill-down into its own single row.
  const reportPeople = groups.flatMap((g) => g.people);
  const showReports =
    reportPeople.length > 0 &&
    !(hierarchy.fallback && reportPeople.length === 1 && reportPeople[0].id === currentUserId);

  const reportsSubtitle = hierarchy.fallback
    ? 'no reporting lines set yet — grouped by team membership'
    : !scope && hierarchy.rootIds.length > 1
      ? 'the top of the tree — click anyone to see their team'
      : 'click anyone to see their team';

  if (people.length === 0) {
    return (
      <div className="rt-ov flex flex-col gap-6">
        {header}
        {loading ? (
          loadingSlot ?? <p className="n-p3 text-text-muted">Loading the team…</p>
        ) : (
          <p className="n-p3 text-text-muted">{error || 'No team data yet.'}</p>
        )}
      </div>
    );
  }

  // A scope id that resolves to nobody — outside what this viewer can see.
  if (scopeId && !scope && !loading) {
    return (
      <div className="rt-ov flex flex-col gap-6">
        {header}
        <p className="n-p3 text-text-muted">That member isn’t visible in your team.</p>
      </div>
    );
  }

  return (
    <div className="rt-ov flex flex-col gap-6">
      {header}

      {scope && <OrgBreadcrumb chain={ancestors} current={scope} onNavigate={onOpenOverview} />}

      {/* The digest leads the page: what the team produced and what needs the
          manager today. Each app's card renders nothing for a viewer who can't
          read it. */}
      {storySlot}

      {hierarchy.fallback && !scope && assignSlot}

      {isLeaf && scope ? (
        // Bottom of the org — nothing to put in a bar graph or a reports list,
        // so the drilled-in page is that person's own snapshot, rendered inline
        // since landing here already IS the destination.
        <div className="flex flex-col gap-5 rounded-2xl border border-white/10 bg-white/[0.04] p-5 md:p-6">
          {renderMemberDetail(scope)}
          {ancestors.length > 0 && (
            <div className="flex items-center justify-between rounded-xl border border-white/10 bg-white/[0.03] px-4 py-3">
              <span className="flex items-center gap-1.5 n-label-regular text-text-muted">
                <CornerUpRightIcon size={13} /> Reports to
              </span>
              <span className="n-p3-medium text-text-primary">
                {ancestors[ancestors.length - 1].name}
              </span>
            </div>
          )}
          <p className="n-label-regular text-text-muted">
            No direct reports — this is an individual view.
          </p>
        </div>
      ) : (
        <>
          {/* Managing people doesn't mean you stop doing work yourself. Skipped
              at the top level, where the page is the whole-org view. */}
          {scope && (
            <div
              key={`personal-${scope.id}`}
              className="flex flex-col gap-5 rounded-2xl border border-white/10 bg-white/[0.04] p-5 md:p-6"
            >
              <p className="eyebrow">Personal snapshot</p>
              {renderMemberDetail(scope)}
            </div>
          )}

          <TeamOverviewGraph
            key={effectiveScopeId ?? 'top'}
            members={scopedMembers}
            title={scope ? `${scope.name}'s team` : undefined}
            teamOptions={scope ? scopedTeams : undefined}
            onOpenMember={onOpenMember}
          />

          {showReports && (
            <DirectReportsList
              groups={groups}
              subtitle={reportsSubtitle}
              summaryOf={hierarchy.summaryOf}
              canEdit={isAdmin}
              onOpen={(p) => onOpenOverview(p.id)}
              onUnassign={onUnassign}
            />
          )}

          <MemberCheckinTable key={`checkins-${effectiveScopeId ?? 'top'}`} members={scopedMembers} />
        </>
      )}
    </div>
  );
};

export default OverviewPage;
