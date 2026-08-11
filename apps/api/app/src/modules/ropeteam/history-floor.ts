import { emptyUsageWindow } from './ropeteam.types.js';
import type { DevSnapshot, UsageWindow, Windows } from './ropeteam.types.js';

/**
 * The org history floor, as pure functions — one clip shared by every consumer
 * of a snapshot. RopeteamService applies it on reads and ingest; the Napster KB
 * builder, prep evidence and digest insights read snapshots straight off the
 * repo for perf, and each of those paths bypassing the service's private clip
 * is how pre-floor activity leaked (found in the 12 Aug floor audit).
 */

export function historyFloorMsFrom(raw: string | undefined | null): number | null {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return null;
  const ms = Date.parse(trimmed);
  return Number.isNaN(ms) ? null : ms;
}

export function aboveFloor<T>(
  items: T[],
  floor: number | null,
  tsOf: (item: T) => string | undefined,
): T[] {
  if (floor === null) return items;
  return items.filter((item) => {
    const t = Date.parse(tsOf(item) ?? '');
    return Number.isNaN(t) || t >= floor;
  });
}

/** See RopeteamService.windowsAboveHistoryFloor for the fromMs/24h rationale. */
export function windowsAboveFloor(windows: Windows, floor: number | null): Windows {
  if (floor === null) return windows;
  const earliest = floor - 24 * 60 * 60 * 1000;
  const keep = (win: UsageWindow): UsageWindow =>
    typeof win.fromMs === 'number' && win.fromMs >= earliest ? win : emptyUsageWindow();
  const optional = (win?: UsageWindow) => (win ? keep(win) : win);
  return {
    ...windows,
    today: keep(windows.today),
    yesterday: keep(windows.yesterday),
    week: keep(windows.week),
    month: keep(windows.month),
    quarter: optional(windows.quarter),
    year: optional(windows.year),
    all: optional(windows.all),
    weekCalendar: optional(windows.weekCalendar),
    monthCalendar: optional(windows.monthCalendar),
  };
}

/** Trail buckets are stamped at the member's LOCAL bucket start — keep a bucket
 *  when any part of the day it covers is on or after the floor. */
export function bucketsAboveFloor<T extends { t: string }>(
  buckets: T[],
  floor: number | null,
): T[] {
  if (floor === null) return buckets;
  const earliest = floor - 24 * 60 * 60 * 1000;
  return buckets.filter((b) => {
    const t = Date.parse(b.t);
    return Number.isNaN(t) || t >= earliest;
  });
}

/**
 * The one snapshot clip. Beyond the original fields it also floors:
 * - `lastShot` — a pre-floor screenshot (and its caption) otherwise serves
 *   presigned forever for a member who stopped syncing;
 * - `models` and the private-session aggregates — device-computed lifetime
 *   rollups with no per-entry dates, so when every window was suppressed as
 *   pre-floor these are pre-floor too, and they repopulate on the next sync.
 */
export function clipSnapshotToFloor(snap: DevSnapshot, floor: number | null): DevSnapshot {
  if (floor === null) return snap;
  const windows = windowsAboveFloor(snap.windows, floor);
  const anyWindowKept = [
    windows.today,
    windows.yesterday,
    windows.week,
    windows.month,
    windows.quarter,
    windows.year,
    windows.all,
    windows.weekCalendar,
    windows.monthCalendar,
  ].some((w) => w && (w.tokens > 0 || w.requests > 0 || w.cost > 0));
  const shotTs = Date.parse(snap.lastShot?.ts ?? '');
  return {
    ...snap,
    windows,
    sessions: aboveFloor(snap.sessions, floor, (s) => s.endedAt ?? s.startedAt),
    checkins: aboveFloor(snap.checkins, floor, (c) => c.ts),
    checkinCalls: snap.checkinCalls
      ? aboveFloor(snap.checkinCalls, floor, (c) => c.ts)
      : snap.checkinCalls,
    trail: bucketsAboveFloor(snap.trail, floor),
    dailyTrail: snap.dailyTrail ? bucketsAboveFloor(snap.dailyTrail, floor) : snap.dailyTrail,
    lastShot: snap.lastShot && !Number.isNaN(shotTs) && shotTs < floor ? null : snap.lastShot,
    ...(anyWindowKept
      ? {}
      : { models: [], privateSessionCount: undefined, privateTotalCostUsd: undefined }),
  };
}
