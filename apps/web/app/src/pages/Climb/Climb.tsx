import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ClimbSurface,
  buildClimbSignals,
  dominantProject,
  recentSharedSessions,
  type ClimbDataSource,
  type ClimbMember,
} from '@ropeteam/ui';
import '@ropeteam/ui/styles/climb.css';
import { useAppSelector } from '@store/store';
import { selectActiveOrg } from '@store/slices/userSlice';
import { useOrgSource } from '@data/orgSource';
import { LoadingState } from '@components/Feedback/LoadingState';
import { STATUS_META, teamColor } from '@components/Dashboard/TeamOverviewGraph';
import { useShowCost } from '@data/showCost';
import { ropeteamApi, type ApiTeamDigest } from '@services/api';
import mountain from '../../assets/mountain.webp';

/**
 * The Climb — the shared @ropeteam/ui surface on this app's data. This wrapper
 * owns the digest fetch (the same cached This-Week digest Overview reads), the
 * Member → ClimbMember shaping, and navigation; the wall, rail and tiles live
 * in the package.
 */

export const Climb: React.FC = () => {
  const org = useOrgSource();
  const activeOrg = useAppSelector(selectActiveOrg);
  const navigate = useNavigate();
  const showCost = useShowCost();
  const [digest, setDigest] = useState<ApiTeamDigest | null>(null);

  useEffect(() => {
    let cancelled = false;
    // No args → the same cached This-Week digest Overview shows. A 403 (not a
    // manager) or a missing digest both land as null and the wall still works.
    ropeteamApi
      .teamDigest({})
      .then((d) => {
        if (!cancelled) setDigest(d);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  const signals = useMemo(() => buildClimbSignals(digest, org.devices), [digest, org.devices]);

  const members = useMemo<ClimbMember[]>(() => {
    const nodeOf = new Map(org.nodes.map((n) => [n.id, n]));
    return org.members.map((m) => {
      const dev = org.devices[m.id];
      const node = nodeOf.get(m.id);
      const meta = STATUS_META[m.status];
      const live = dev && dev.status !== 'away' ? dev.live : null;
      return {
        id: m.id,
        name: m.name,
        avatarUrl: m.avatarUrl,
        team: m.team,
        teams: node && node.teams.length ? node.teams : [m.team],
        teamColor: teamColor(m.team),
        managerId: node?.parentId ?? null,
        project: dominantProject(dev?.sessions),
        blocked: m.blocked,
        reason: m.reason,
        work: m.work,
        statusLabel: meta.label,
        statusColor: meta.color,
        quiet: m.status === 'idle',
        active: dev ? dev.status === 'active' : m.status === 'in-progress',
        inSession: dev?.live != null || (!dev && m.status === 'in-progress'),
        tokensToday: dev?.windows?.today?.tokens ?? 0,
        costToday: dev?.windows?.today?.cost ?? 0,
        // Demo mode / no device enrolled: the week figure the Member row
        // already carries, so the wall still breathes.
        activityTokens: dev ? dev.windows?.today?.tokens ?? 0 : m.tokens,
        now: live?.text?.trim() || '',
        recent: recentSharedSessions(dev?.sessions),
      };
    });
  }, [org.members, org.nodes, org.devices]);

  const dataSource = useMemo<ClimbDataSource>(
    () => ({
      markInsightHandled: ({ insightKey, acknowledge }) =>
        ropeteamApi.adjustItem({ insightKey, ...(acknowledge ? { acknowledge: true } : { handled: true }) }),
    }),
    [],
  );

  const orgName = activeOrg?.name ?? 'Ropeteam';
  const liveWord = !org.isReal ? 'demo data' : org.telemetryError ? 'telemetry unavailable' : 'live';

  const header = (
    <div className="flex flex-col gap-1">
      <p className="eyebrow">The Climb</p>
      <h1 className="h-title text-text-primary">Where the work is happening.</h1>
      <p className="n-p3 mt-1 text-text-muted">
        {orgName} · {org.members.length} {org.members.length === 1 ? 'member' : 'members'} ·{' '}
        {liveWord}
        {signals ? ` · sized by shipped impact · ${signals.windowLabel}` : ''}
      </p>
    </div>
  );

  return (
    <ClimbSurface
      members={members}
      signals={signals}
      dataSource={dataSource}
      colorOf={teamColor}
      mountainSrc={mountain}
      showCost={showCost}
      deviceCount={Object.keys(org.devices).length}
      header={header}
      loadingState={org.loading ? <LoadingState label="Loading the team…" /> : null}
      onOpenMember={(id) => {
        // Same destination the Overview graph's hover card opens.
        const m = org.members.find((x) => x.id === id);
        navigate(`/analytics/${id}`, m ? { state: { name: m.name, team: m.team } } : undefined);
      }}
    />
  );
};

export default Climb;
