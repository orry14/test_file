/**
 * Adopting a member's device-reported timezone — with a memory, so travel
 * doesn't thrash their report buckets.
 *
 * The zone a member's device reports is the truth about where their days
 * begin (see docs/report-windows.md), but it is also the clock their report
 * spans are keyed to: adopting every airport Wi-Fi session would reshuffle
 * "today" under a manager mid-read. So the first report is adopted outright,
 * and any CHANGE has to persist for a full day before it wins — long enough
 * to outlast a layover, short enough that a real relocation lands by
 * tomorrow.
 */

export interface TimezoneState {
  timezone?: string;
  timezoneCandidate?: { zone: string; since: string };
}

/** How long a new zone must keep being reported before it replaces the old. */
export const TZ_SWITCH_AFTER_MS = 24 * 60 * 60 * 1000;

/** Zones the platform can't interpret never enter the state at all. */
function isUsable(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone }).format(new Date(0));
    return true;
  } catch {
    return false;
  }
}

export function nextTimezone(
  current: TimezoneState,
  reported: unknown,
  nowIso: string,
): TimezoneState {
  const zone = typeof reported === 'string' ? reported.trim() : '';
  if (!zone || !isUsable(zone)) return current;

  if (!current.timezone) return { timezone: zone };
  if (zone === current.timezone) return { timezone: current.timezone };

  const since = current.timezoneCandidate?.zone === zone ? current.timezoneCandidate.since : nowIso;
  const heldFor = Date.parse(nowIso) - Date.parse(since);
  if (Number.isFinite(heldFor) && heldFor >= TZ_SWITCH_AFTER_MS) {
    return { timezone: zone };
  }
  return { timezone: current.timezone, timezoneCandidate: { zone, since } };
}
