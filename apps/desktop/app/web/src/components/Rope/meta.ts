import type { ClimbStage, CheckinType, DevStatus } from '@appTypes/models';
import type { PillTone } from '@components/common';

export const STAGE_TONE: Record<ClimbStage, PillTone> = {
  asking: 'amber',
  delegating: 'blue',
  orchestrating: 'purple',
  verifying: 'success',
};

export const STATUS_DOT: Record<DevStatus, string> = {
  active: 'rope-dot rope-dot--active',
  idle: 'rope-dot rope-dot--idle',
  away: 'rope-dot rope-dot--away',
};

export const CHECKIN: Record<CheckinType, { tone: PillTone; icon: string; label: string }> = {
  doing: { tone: 'blue', icon: 'Activity', label: 'doing' },
  blocker: { tone: 'danger', icon: 'Flag', label: 'blocker' },
  win: { tone: 'success', icon: 'Trophy', label: 'win' },
  note: { tone: 'neutral', icon: 'StickyNote', label: 'note' },
};
