import React, { useEffect, useMemo } from 'react';
import { useParams } from 'react-router-dom';
import {
  TeamStoryCard,
  TeamFeed,
  TeamOverviewGraph,
  MemberCheckinTable,
  DirectReportsList,
  OrgBreadcrumb,
  LeafOverviewCard,
  PersonalSnapshotCard,
} from '@components/Dashboard';
import { useAppSelector } from '@store/store';
import { selectCurrentUser, selectIsAdmin } from '@store/slices/userSlice';
import { useOrgSource } from '@data/orgSource';
import { UnassignedPanel } from './UnassignedPanel';
import { LoadingState } from '@components/Feedback/LoadingState';
import type { OrgNode } from '@data/orgHierarchy';

/**
 * Manager / Admin overview — led by the Team Overview graph: one bar per member
 * (consumption / closure), coral = "needs a belay", with the belay list beneath.
 * Below that, a hierarchy drill-down: click a direct report to see their own
 * subtree, with a breadcrumb back up.
 *
 * The people and the tree come from @data/orgSource, which reads real rows in
 * real mode and the demo fixture in demo mode. This page used to render the
 * fixture in both — ~50 invented people shown on top of the real backend. It
 * now draws whatever is actually there, including nothing.
 */
export const Overview: React.FC = () => {
  const { userId } = useParams<{ userId?: string }>();
  const org = useOrgSource();
  const currentUser = useAppSelector(selectCurrentUser);
  const isAdmin = useAppSelector(selectIsAdmin);

  const byId = useMemo(() => new Map(org.nodes.map((n) => [n.id, n])), [org.nodes]);

  // Default to the first root — Edo in demo, and in real mode whoever actually
  // has people reporting to them. Not hardcoded to a name in either case.
  const rootId = org.rootIds[0];
  const currentNode: OrgNode | undefined =
    (userId ? byId.get(userId) : undefined) ?? (rootId ? byId.get(rootId) : undefined);

  const childrenOf = useMemo(() => {
    const m = new Map<string, OrgNode[]>();
    for (const n of org.nodes) {
      if (!n.parentId) continue;
      const list = m.get(n.parentId) ?? [];
      list.push(n);
      m.set(n.parentId, list);
    }
    return m;
  }, [org.nodes]);

  const directReports = useMemo(
    () => (currentNode ? (childrenOf.get(currentNode.id) ?? []) : []),
    [childrenOf, currentNode],
  );

  const ancestors = useMemo(() => {
    if (!currentNode) return [];
    const chain: OrgNode[] = [];
    const seen = new Set<string>([currentNode.id]);
    let cursor = currentNode.parentId;
    while (cursor && !seen.has(cursor)) {
      const node = byId.get(cursor);
      if (!node) break;
      chain.unshift(node);
      seen.add(node.id);
      cursor = node.parentId;
    }
    return chain;
  }, [byId, currentNode]);

  // Everyone at or below this node — the graph and check-in table are scoped to
  // the subtree, so a lead sees their own people rather than the whole org.
  const subtreeIds = useMemo(() => {
    if (!currentNode) return new Set<string>();
    const ids = new Set<string>();
    const walk = (id: string) => {
      if (ids.has(id)) return; // a cycle would otherwise spin here forever
      ids.add(id);
      for (const child of childrenOf.get(id) ?? []) walk(child.id);
    };
    walk(currentNode.id);
    return ids;
  }, [childrenOf, currentNode]);

  const isRoot = currentNode?.id === rootId;
  const scopedMembers = useMemo(
    () => (isRoot ? org.members : org.members.filter((m) => subtreeIds.has(m.id))),
    [org.members, subtreeIds, isRoot],
  );
  const scopedTeams = useMemo(() => {
    const teams = new Set<string>();
    for (const n of org.nodes) if (subtreeIds.has(n.id)) for (const t of n.teams) teams.add(t);
    return [...teams];
  }, [org.nodes, subtreeIds]);

  const isLeaf = Boolean(currentNode) && directReports.length === 0;

  useEffect(() => {
    window.scrollTo({ top: 0, left: 0, behavior: 'auto' });
  }, [currentNode?.id]);

  const hour = new Date().getHours();
  const greeting = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
  // The person reading the page, not a name baked into the markup.
  const you = currentUser?.name?.split(/\s+/)[0] ?? org.nodes.find((n) => n.id === rootId)?.name;

  const header = (
    <div className="flex flex-col gap-1">
      <p className="eyebrow">Team overview</p>
      <h1 className="h-title text-text-primary">
        {greeting}
        {you ? <>, {you}</> : null}.
      </h1>
      <p className="n-p2 mt-1 text-text-secondary">
        Here's the whole team at a glance — each bar is one member, coral means someone needs a
        belay.
      </p>
    </div>
  );

  if (org.loading) {
    return (
      <div className="flex flex-col gap-6">
        {header}
        <LoadingState label="Loading the team…" />
      </div>
    );
  }

  // Real mode, real people, but nobody has a reporting line yet. There is no
  // tree to draw and we will not invent one — show the roster as Unassigned and
  // let an admin fill the lines in.
  if (!currentNode) {
    return (
      <div className="flex flex-col gap-6">
        {header}
        <UnassignedPanel
          people={org.unassigned.length ? org.unassigned : org.nodes}
          nodes={org.nodes}
          canEdit={isAdmin}
          emptyHeadline="No reporting lines set yet"
          emptyBody="Nobody has a manager assigned, so there's no org chart to draw. Set who reports to whom and this fills in."
        />
        {org.members.length > 0 && <TeamOverviewGraph members={org.members} />}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      {header}

      {ancestors.length > 0 && <OrgBreadcrumb chain={ancestors} current={currentNode} />}

      {/* The digest leads the page: what the team produced and what needs the
          manager today. It renders nothing for anyone who can't read it (a plain
          member gets a 403, which the card treats as "not yours"). */}
      {org.isReal && <TeamStoryCard />}

      {isLeaf ? (
        <LeafOverviewCard
          node={currentNode}
          managerName={ancestors[ancestors.length - 1]?.name}
          isReal={org.isReal}
          dev={org.devices[currentNode.id]}
        />
      ) : (
        <>
          {/* Managing people doesn't mean you stop doing work yourself. Skipped at
              the top of the org, where the page is the whole-org view. */}
          {!isRoot && (
            <PersonalSnapshotCard
              key={`personal-${currentNode.id}`}
              node={currentNode}
              isReal={org.isReal}
              dev={org.devices[currentNode.id]}
            />
          )}

          <TeamOverviewGraph
            key={currentNode.id}
            members={scopedMembers}
            title={isRoot ? undefined : `${currentNode.name}'s team`}
            teamOptions={isRoot ? undefined : scopedTeams}
          />

          <DirectReportsList solid={directReports} canEdit={isAdmin && org.isReal} />

          <MemberCheckinTable key={`checkins-${currentNode.id}`} members={scopedMembers} />

          {/* The team's activity as one stream — the app has had a personal Feed
              since the start; this is the manager's equivalent for everyone they
              can see. Built from the snapshot already polled, so it costs nothing. */}
          <TeamFeed
            devices={org.devices}
            memberIds={scopedMembers.map((m) => m.id)}
          />
        </>
      )}

      {/* Only at the top, and only when there's a gap worth showing: the people
          nobody has placed. Visible so it gets fixed, rather than a silent hole. */}
      {isRoot && org.isReal && org.unassigned.length > 0 && (
        <UnassignedPanel
          people={org.unassigned}
          nodes={org.nodes}
          canEdit={isAdmin}
        />
      )}
    </div>
  );
};

export default Overview;
