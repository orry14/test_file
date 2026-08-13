import React from 'react';
import type { IngestSource, MemberStatus, SourceDayStatus, TeamMember } from '@appTypes/models';
import { StatusBadge } from './StatusBadge';
import { STATUS_META, timeAgo } from './statusMeta';
import { SourceCountRow } from './SourceCountRow';
import { getChartTheme } from './chartUtils';
import { UserAvatar } from '@components/UserAvatar';
import { useTheme } from '@hooks/useTheme';

export interface AttentionCell {
  date: string;
  status: MemberStatus | null;
  detail?: string;
}

interface AttentionCardProps {
  member: TeamMember;
  cells: AttentionCell[];
  todaySources: Partial<Record<IngestSource, SourceDayStatus>>;
  onClick: () => void;
}

const dotColor = (status: MemberStatus | null): string =>
  status ? STATUS_META[status].color : getChartTheme().emptyCellBg;

/**
 * One priority row for a person who needs a look — replaces the dense
 * per-person heatmap row with a card: identity, status, actual Jira/Bitbucket
 * volume, a compact recent-trend dot strip, and the current task. Built
 * for a short list (a handful of people), not 36, so it can afford breathing room.
 */
export const AttentionCard: React.FC<AttentionCardProps> = ({ member, cells, todaySources, onClick }) => {
  useTheme(); // recolor no-activity dots on theme toggle
  return (
    <button
      type="button"
      onClick={onClick}
      className="group flex w-full flex-col gap-3 rounded-2xl border border-white/10 bg-white/5 p-4 text-left transition-all hover:-translate-y-0.5 hover:border-white/20 hover:bg-white/[0.08] focus:outline-none focus-visible:border-primary-border sm:flex-row sm:items-center sm:gap-5"
    >
      {/* Identity */}
      <div className="flex min-w-0 items-center gap-3 sm:w-56 sm:shrink-0">
        <UserAvatar name={member.name} avatarUrl={member.avatarUrl} size={40} className="ring-1 ring-white/10" />
        <div className="min-w-0">
          <h3 className="n-h4 truncate text-text-primary">{member.name}</h3>
          <p className="n-label-regular truncate text-text-secondary">{member.role}</p>
        </div>
      </div>

      {/* Status, task, and actual volume */}
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <StatusBadge status={member.status} />
          {member.status === 'blocked' && (
            <span className="n-label-medium text-error">{member.blockedForDays}d blocked</span>
          )}
        </div>
        <p className="n-p3 mt-1.5 truncate text-text-primary/90" title={member.currentTask}>
          <span className="text-text-muted">
            {member.source === 'Check-in' ? 'From check-in · ' : `via ${member.source} · `}
          </span>
          {member.currentTask}
        </p>
        <div className="mt-2">
          <SourceCountRow sources={todaySources} />
        </div>
      </div>

      {/* Recent trend, as a compact dot strip */}
      <div className="flex shrink-0 items-center gap-3">
        <div className="flex items-center gap-[3px] overflow-x-auto">
          {cells.map((cell) => (
            <span
              key={cell.date}
              className="h-2 w-2 shrink-0 rounded-full"
              style={{ backgroundColor: dotColor(cell.status) }}
              title={`${cell.date} · ${cell.status ? STATUS_META[cell.status].label : 'No activity'}`}
            />
          ))}
        </div>
        <span className="n-label-regular whitespace-nowrap text-text-muted">
          {timeAgo(member.lastCheckIn)}
        </span>
      </div>
    </button>
  );
};

export default AttentionCard;
