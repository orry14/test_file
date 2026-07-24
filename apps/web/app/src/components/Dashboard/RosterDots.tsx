import React from 'react';
import type { MemberStatus } from '@appTypes/models';
import { STATUS_META } from './statusMeta';
import { UserAvatar } from '@components/UserAvatar';

export interface RosterMember {
  id: string;
  name: string;
  avatarUrl: string;
  status: MemberStatus | null;
  itemCount: number; // total Jira/Bitbucket items touched today
}

interface RosterDotsProps {
  members: RosterMember[];
  onSelect: (id: string) => void;
}

/** Compact avatar grid for people who don't need attention right now — status shown as a ring, item volume as a badge. */
export const RosterDots: React.FC<RosterDotsProps> = ({ members, onSelect }) => (
  <div className="flex flex-wrap gap-3">
    {members.map((m) => {
      const meta = STATUS_META[m.status ?? 'idle'];
      return (
        <button
          key={m.id}
          type="button"
          onClick={() => onSelect(m.id)}
          title={`${m.name} — ${meta.label}${m.itemCount > 0 ? ` · ${m.itemCount} items today` : ''}`}
          className="relative rounded-full transition-transform hover:-translate-y-0.5"
        >
          <UserAvatar name={m.name} avatarUrl={m.avatarUrl} size={36} ringColor={meta.color} />
          {m.itemCount > 0 && (
            <span className="absolute -bottom-1 -right-1 flex h-4 min-w-4 items-center justify-center rounded-full border border-surface bg-white/15 px-1 n-label-regular text-[10px] leading-none text-text-primary">
              {m.itemCount}
            </span>
          )}
        </button>
      );
    })}
  </div>
);

export default RosterDots;
