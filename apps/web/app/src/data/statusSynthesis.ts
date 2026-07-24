import type { MemberDay, MemberStatus, SourceDayStatus } from '@appTypes/models';

// Most-attention-needed wins when a day has signals from multiple sources.
const PRIORITY: MemberStatus[] = ['blocked', 'needs-input', 'checked-in', 'on-track', 'idle'];

/** Combines a day's per-source signals into one blended status + a representative detail ("All sources" view). */
export const synthesizeDay = (day: MemberDay): { status: MemberStatus; detail?: string } => {
  const entries = Object.values(day.sources).filter(Boolean) as SourceDayStatus[];
  if (entries.length === 0) return { status: 'idle' };
  const status = PRIORITY.find((p) => entries.some((e) => e.status === p)) ?? 'idle';
  const detail = entries.find((e) => e.status === status)?.detail;
  return { status, detail };
};

/** Status-only convenience wrapper around {@link synthesizeDay}. */
export const blendDay = (day: MemberDay): MemberStatus => synthesizeDay(day).status;
