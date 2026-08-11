import React, { useEffect, useMemo } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { OverviewPage, type OverviewPerson } from '@ropeteam/ui';
import { TeamStoryCard } from '@components/Dashboard';
import { MemberDetailContent } from '@components/Teams/MemberDetailContent';
import { nodeToDrawerMember } from '@components/Dashboard/nodeToDrawerMember';
import { useAppDispatch, useAppSelector } from '@store/store';
import { selectCurrentUser, selectIsAdmin } from '@store/slices/userSlice';
import { fetchRoster } from '@store/slices/teamsSlice';
import { usersApi } from '@services/api';
import { useOrgSource } from '@data/orgSource';
import { UnassignedPanel } from './UnassignedPanel';
import { LoadingState } from '@components/Feedback/LoadingState';

/**
 * Manager / Admin overview — the shared @ropeteam/ui page on this app's data.
 * This wrapper owns the org read, the OverviewPerson shaping and router
 * navigation; the graph, hierarchy drill-down and check-in table live in the
 * package (one hierarchy deriver for both apps — see its hierarchy.ts).
 */
export const Overview: React.FC = () => {
  const { userId } = useParams<{ userId?: string }>();
  const navigate = useNavigate();
  const dispatch = useAppDispatch();
  const org = useOrgSource();
  const currentUser = useAppSelector(selectCurrentUser);
  const isAdmin = useAppSelector(selectIsAdmin);

  const nodeOf = useMemo(() => new Map(org.nodes.map((n) => [n.id, n])), [org.nodes]);

  // Tree shape from the nodes, metrics from the members — one merged person.
  const people = useMemo<OverviewPerson[]>(() => {
    const metricOf = new Map(org.members.map((m) => [m.id, m]));
    return org.nodes.map((n) => {
      const m = metricOf.get(n.id);
      return {
        id: n.id,
        name: n.name,
        avatarUrl: n.avatarUrl,
        managerId: n.parentId,
        role: n.role,
        team: m?.team ?? n.cluster,
        teams: n.teams,
        status: m?.status ?? (n.status === 'blocked' ? 'blocked' : 'idle'),
        blocked: m?.blocked ?? n.status === 'blocked',
        reason: m?.reason ?? n.reason,
        tokens: m?.tokens ?? 0,
        ...(m?.tokensCalendar !== undefined ? { tokensCalendar: m.tokensCalendar } : {}),
        closure: m?.closure ?? 0,
        ...(m?.work ? { work: m.work } : {}),
      };
    });
  }, [org.nodes, org.members]);

  useEffect(() => {
    window.scrollTo({ top: 0, left: 0, behavior: 'auto' });
  }, [userId]);

  const hour = new Date().getHours();
  const greeting = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
  // The person reading the page, not a name baked into the markup.
  const you = currentUser?.name?.split(/\s+/)[0];

  const header = (
    <div className="flex flex-col gap-1">
      <p className="eyebrow">Team overview</p>
      <h1 className="h-title text-text-primary">
        {greeting}
        {you ? <>, {you}</> : null}.
      </h1>
      <p className="n-p2 mt-1 text-text-secondary">
        Here's the whole team at a glance — each bar is one member, coral means someone needs
        help.
      </p>
    </div>
  );

  return (
    <OverviewPage
      people={people}
      scopeId={userId ?? null}
      header={header}
      isAdmin={isAdmin}
      currentUserId={currentUser?.id}
      loading={org.loading}
      loadingSlot={<LoadingState label="Loading the team…" />}
      // The digest renders nothing for anyone who can't read it (a plain member
      // gets a 403, which the card treats as "not yours"). Demo mode has no
      // digest to read.
      storySlot={org.isReal ? <TeamStoryCard /> : null}
      // Real people, no reporting lines yet — the page draws the team-grouped
      // fallback, and this panel puts the control to close the gap beside it.
      assignSlot={
        <UnassignedPanel
          people={org.unassigned.length ? org.unassigned : org.nodes}
          nodes={org.nodes}
          canEdit={isAdmin}
          emptyHeadline="No reporting lines set yet"
          emptyBody="Nobody has a manager assigned, so the groups below follow team membership. Set who reports to whom and the reporting tree takes over."
        />
      }
      renderMemberDetail={(p) => {
        const node = nodeOf.get(p.id);
        if (!node) return null;
        return (
          <MemberDetailContent
            member={nodeToDrawerMember(node, { isReal: org.isReal, dev: org.devices[p.id] })}
            defaultShowUsage
          />
        );
      }}
      onOpenOverview={(id) => navigate(id ? `/overview/${id}` : '/overview')}
      onOpenMember={(p) => navigate(`/analytics/${p.id}`, { state: { name: p.name, team: p.team } })}
      onUnassign={async (id) => {
        await usersApi.setManager(id, null);
        // Re-read the roster so the tree rebuilds from the saved rows rather
        // than from an optimistic guess.
        await dispatch(fetchRoster());
      }}
    />
  );
};

export default Overview;
