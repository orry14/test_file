import React, { useMemo } from 'react';
import { dayLabel } from './chartUtils';

export interface DailyPoint {
  date: string; // ISO date
  count: number; // combined Jira+Bitbucket items touched that day
}

interface ActivitySummaryTilesProps {
  data: DailyPoint[]; // chronological, oldest first
}

interface TileProps {
  label: string;
  value: React.ReactNode;
  caption: string;
}

const Tile: React.FC<TileProps> = ({ label, value, caption }) => (
  <div className="rounded-2xl border border-white/10 bg-white/5 p-4">
    <p className="n-label-regular text-text-secondary">{label}</p>
    <p className="h-title mt-1 text-text-primary">{value}</p>
    <p className="n-label-regular text-text-muted">{caption}</p>
  </div>
);

/** Today / Active days / Most active day — a consolidated glance at recent activity, for a person or a team. */
export const ActivitySummaryTiles: React.FC<ActivitySummaryTilesProps> = ({ data }) => {
  const { today, activeDays, mostActive } = useMemo(() => {
    const todayPoint = data[data.length - 1];
    const active = data.filter((d) => d.count > 0).length;
    const busiest = data.reduce<DailyPoint | null>(
      (max, d) => (!max || d.count > max.count ? d : max),
      null,
    );
    return { today: todayPoint, activeDays: active, mostActive: busiest };
  }, [data]);

  return (
    <div className="grid grid-cols-3 gap-3">
      <Tile label="Today" value={today?.count ?? 0} caption="items touched" />
      <Tile label="Active days" value={`${activeDays}/${data.length}`} caption="in range" />
      <Tile
        label="Most active day"
        value={mostActive?.count ?? 0}
        caption={mostActive && mostActive.count > 0 ? dayLabel(mostActive.date) : 'No activity yet'}
      />
    </div>
  );
};

export default ActivitySummaryTiles;
