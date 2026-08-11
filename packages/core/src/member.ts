// The today/yesterday windows are computed on the MEMBER's machine at their
// last sync and frozen until they sync again. If the day rolled over since,
// their synced "today" is actually an older day's numbers — shift them so the
// viewer never sees yesterday's work labeled TODAY.

export interface WindowTotals {
  cost: number;
  tokens: number;
  requests: number;
  words: number;
  prompts: number;
}

export const EMPTY_WIN: WindowTotals = { cost: 0, tokens: 0, requests: 0, words: 0, prompts: 0 };

export interface ShiftableMember {
  lastActivity?: string | null;
  windows?: { today: WindowTotals; yesterday: WindowTotals } | null;
}

export type MemberPresence = 'active' | 'idle' | 'away';

// Pure day-shift, no status recompute — returns the input untouched when the
// windows are still fresh.
export function withFreshWindows<T extends ShiftableMember>(dev: T): T {
  const last = dev.lastActivity ? new Date(dev.lastActivity) : null;
  if (!last || !dev.windows) return dev;
  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);
  if (last >= startOfToday) return dev;
  const startOfYesterday = new Date(startOfToday);
  startOfYesterday.setDate(startOfYesterday.getDate() - 1);
  return {
    ...dev,
    windows: {
      ...dev.windows,
      today: { ...EMPTY_WIN },
      yesterday: last >= startOfYesterday ? dev.windows.today : { ...EMPTY_WIN },
    },
  } as T;
}

// Day-shift plus status recompute for card views. Status is stamped server-side
// at the member's LAST sync and freezes there — recompute from lastActivity so
// a laptop that slept at 10 PM yesterday doesn't show a green "online" dot
// (same thresholds as the backend: 10 min active, 2 h idle). 'active' also
// needs a live sitting: lastActivity is stamped on every heartbeat, so on its
// own it only proves the app is running — not that anyone is working.
export function shapeMember<T extends ShiftableMember & { live?: unknown }>(
  dev: T,
): T & { updatedAt: T['lastActivity']; status: MemberPresence } {
  const last = dev.lastActivity ? new Date(dev.lastActivity) : null;
  const ageMs = last ? Date.now() - last.getTime() : Infinity;
  const status: MemberPresence =
    ageMs <= 10 * 60e3 ? (dev.live ? 'active' : 'idle') : ageMs <= 2 * 3600e3 ? 'idle' : 'away';
  return {
    ...withFreshWindows(dev),
    updatedAt: dev.lastActivity,
    status,
  } as T & { updatedAt: T['lastActivity']; status: MemberPresence };
}
