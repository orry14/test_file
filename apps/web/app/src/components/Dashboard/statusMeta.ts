// Single source of truth for how each status looks/reads across the dashboard.
// Colours pull from the semantic tokens; the accent is reserved for "needs-input"
// (the one status that asks for leader attention) so it stays rare on screen.
import type { MemberStatus } from '@appTypes/models';

export interface StatusMeta {
  label: string;
  /** hex used for the dot + tinted chip */
  color: string;
  /** rgba background tint for the chip */
  bg: string;
  /** rgba border tint for the chip */
  border: string;
}

export const STATUS_META: Record<MemberStatus, StatusMeta> = {
  'on-track': {
    label: 'On track',
    color: 'var(--success, #57a773)',
    bg: 'color-mix(in oklab, var(--success, #57a773) 12%, transparent)',
    border: 'color-mix(in oklab, var(--success, #57a773) 30%, transparent)',
  },
  'checked-in': {
    label: 'Checked in',
    color: 'var(--color-info)',
    bg: 'var(--color-info-bg)',
    border: 'var(--color-info-border)',
  },
  blocked: {
    label: 'Blocked',
    color: 'var(--belay, #e5484d)',
    bg: 'color-mix(in oklab, var(--belay, #e5484d) 11%, transparent)',
    border: 'color-mix(in oklab, var(--belay, #e5484d) 35%, transparent)',
  },
  'needs-input': {
    label: 'Needs input',
    color: 'var(--accent, #ececec)',
    bg: 'color-mix(in oklab, var(--accent, #ececec) 12%, transparent)',
    border: 'color-mix(in oklab, var(--accent, #ececec) 30%, transparent)',
  },
  idle: {
    label: 'No signal',
    color: 'var(--color-text-secondary)',
    bg: 'rgba(255, 255, 255, 0.05)',
    border: 'rgba(255, 255, 255, 0.1)',
  },
};

/** Human "3h ago" from an ISO timestamp — used for last check-in. */
export const timeAgo = (iso: string): string => {
  const mins = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.round(hrs / 24)}d ago`;
};
