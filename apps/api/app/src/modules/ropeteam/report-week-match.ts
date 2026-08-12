/**
 * Week reports match by RANGE, not exact bucket: each desktop keys its week to
 * that laptop's local Monday, up to a day either side of the org bucket. Old
 * builds send no windowLabel, so a null-label row counts as week when its key
 * sits where a real timezone's Monday can sit — -26h to +14h; the org tz's
 * next "Today" lands at +24h, safely outside. Span cannot discriminate:
 * windowTo is the generation time.
 *
 * One rule, shared by getReport and listReportsForWindow in both repository
 * twins, so the single-member and cross-member reads cannot drift.
 */

type WeekKeyed = {
  memberId: string;
  windowFrom: string;
  windowLabel?: string;
  createdAt?: string;
};

const RANGE_MS = 26 * 3600e3;

/** The windowFrom bounds a SQL prefetch needs to cover every possible match. */
export function weekMatchBounds(windowFrom: string): { lo: string; hi: string } {
  const from = new Date(windowFrom).getTime();
  return {
    lo: new Date(from - RANGE_MS).toISOString(),
    hi: new Date(from + RANGE_MS).toISOString(),
  };
}

/** One report per member: exact bucket beats range, week-shaped beats not, then freshest. */
export function matchWeekReports<T extends WeekKeyed>(docs: T[], windowFrom: string): T[] {
  const from = new Date(windowFrom).getTime();
  const weekish = (d: WeekKeyed) => {
    if (d.windowLabel === 'This Week') return true;
    if (d.windowLabel) return false;
    const off = Date.parse(d.windowFrom) - from;
    return off >= -RANGE_MS && off <= 14 * 3600e3;
  };
  const inRange = (d: WeekKeyed) =>
    d.windowFrom === windowFrom ||
    (weekish(d) && Math.abs(Date.parse(d.windowFrom) - from) <= RANGE_MS);
  const rank = (d: WeekKeyed) => (d.windowFrom === windowFrom ? 2 : 0) + (weekish(d) ? 1 : 0);
  const byMember = new Map<string, T>();
  for (const d of docs.filter(inRange)) {
    const cur = byMember.get(d.memberId);
    if (
      !cur ||
      rank(d) > rank(cur) ||
      (rank(d) === rank(cur) && (d.createdAt ?? '') > (cur.createdAt ?? ''))
    ) {
      byMember.set(d.memberId, d);
    }
  }
  return [...byMember.values()];
}
