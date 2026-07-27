import React, { useState } from 'react';
import { useTeam } from '@hooks/apiHooks';
import { useAppDispatch, useAppSelector } from '@store/store';
import { selectDev, selectSelectedDevId } from '@store/slices/uiSlice';
import { PageLoader } from '@components/Feedback';
import { DevCard, BelayAlert, Anchors, ProfileDrawer } from '@components/Rope';
import { IntroModal } from '@components/Twin';
import { liveMetrics, belayAlerts } from '@utils/derive';
import { usd } from '@utils/format';
import type { BelayAlert as BelayAlertModel } from '@appTypes/models';

const MetricCard: React.FC<{ label: string; value: React.ReactNode }> = ({ label, value }) => (
  <div className="n-card-subtle">
    <div className="n-label-medium text-text-secondary">{label}</div>
    <div className="h-title mt-1" style={{ fontSize: 26 }}>
      {value}
    </div>
  </div>
);

export const TeamView: React.FC = () => {
  const { data: snapshot, isLoading } = useTeam();
  const dispatch = useAppDispatch();
  const selectedId = useAppSelector(selectSelectedDevId);
  const [intro, setIntro] = useState<BelayAlertModel | null>(null);

  if (isLoading || !snapshot) return <PageLoader />;

  const team = snapshot.team;
  const m = liveMetrics(team);
  const alerts = belayAlerts(snapshot);
  const devs = Object.values(team);
  const selected = selectedId ? team[selectedId] : null;

  return (
    <>
      <div className="eyebrow mb-2">Manager view</div>
      <p className="n-p2 text-text-secondary mb-6">
        Trends against each person's own history · no leaderboard
      </p>

      <div className="grid gap-3 mb-6" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))' }}>
        <MetricCard label="Active now" value={<>{m.active} <span className="n-p3 text-text-muted">of {m.total}</span></>} />
        <MetricCard label="Spent today" value={usd(m.todayCost)} />
        <MetricCard label="This week" value={usd(m.weekCost)} />
        <MetricCard label="Anchors placed" value={snapshot.anchors.length} />
      </div>

      {alerts.map((a) => (
        <BelayAlert key={a.dev.id} alert={a} onIntro={setIntro} />
      ))}

      <div className="eyebrow mt-8 mb-3">Rope feed</div>
      <div className="grid gap-3.5" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))' }}>
        {devs.map((d) => (
          <DevCard key={d.id} dev={d} onOpen={(dev) => dispatch(selectDev(dev.id))} />
        ))}
      </div>

      <div className="eyebrow mt-8 mb-3">Anchors · routes worth clipping into</div>
      <Anchors anchors={snapshot.anchors} team={team} />

      <p className="text-center n-label-regular text-text-muted mt-12">
        Wired to mock/team-snapshot.json · swap for the live WebSocket or sync feed with no UI change
      </p>

      {selected && <ProfileDrawer dev={selected} onClose={() => dispatch(selectDev(null))} />}
      {intro && <IntroModal alert={intro} onClose={() => setIntro(null)} />}
    </>
  );
};

export default TeamView;
