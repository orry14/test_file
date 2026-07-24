// Single source of truth for how each status looks/reads across the dashboard.
// Colours pull from the Napster semantic tokens; brand pink is reserved for "needs-input"
// (the one status that asks for leader attention) to honour the "one pink per screen" rule.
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
    color: 'var(--color-success)',
    bg: 'var(--color-success-bg)',
    border: 'var(--color-success-border)',
  },
  'checked-in': {
    label: 'Checked in',
    color: 'var(--color-info)',
    bg: 'var(--color-info-bg)',
    border: 'var(--color-info-border)',
  },
  blocked: {
    label: 'Blocked',
    color: 'var(--color-error)',
    bg: 'var(--color-error-bg)',
    border: 'var(--color-error-border)',
  },
  'needs-input': {
    label: 'Needs input',
    color: 'var(--color-primary)',
    bg: 'var(--color-primary-bg)',
    border: 'var(--color-primary-border)',
  },
  idle: {
    label: 'No signal',
    color: 'var(--color-text-secondary)',
    bg: 'rgba(160, 160, 160, 0.08)',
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
