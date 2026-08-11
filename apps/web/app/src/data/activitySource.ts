/**
 * Single seam between activity-visualization UI (heatmaps, commit/ticket
 * feeds, summary tiles) and its data source. Every real member starts with
 * an honest empty history — no activity until they actually connect a
 * source and extract (see extractedActivitySlice) — so this file has no
 * mock data of its own to remove later; it just shapes whatever's been
 * extracted into the MemberDay[] the dashboards already know how to render.
 */
import type { MemberDay, IngestSource, ActionItem } from '@appTypes/models';
import type { ExtractedItem, ExtractSource } from '@store/slices/extractedActivitySlice';

// 26 weeks (~6 months) — long enough to back the full activity heatmap;
// DayRange (7/14/30) filters within this for the shorter summary views.
export const HISTORY_DAYS = 182;

const isoDate = (daysAgo: number): string => {
  const d = new Date();
  d.setDate(d.getDate() - daysAgo);
  return d.toISOString().slice(0, 10);
};

/** The date axis with no member data attached — for aggregations over zero members. */
export const getFallbackDate = (dayIndex: number): string => isoDate(HISTORY_DAYS - 1 - dayIndex);

const buildEmptyHistory = (): MemberDay[] =>
  Array.from({ length: HISTORY_DAYS }, (_, i) => ({ date: isoDate(HISTORY_DAYS - 1 - i), sources: {} }));

/** Exported so callers can label a member's most recent extraction (e.g. the
 *  profile header's "via Jira" / "via Email" line) without re-declaring this. */
export const EXTRACT_TO_INGEST: Record<ExtractSource, IngestSource> = {
  Gmail: 'Email',
  Jira: 'Jira',
  Bitbucket: 'Bitbucket',
};

const UNIT: Record<ExtractSource, string> = {
  Gmail: 'email',
  Jira: 'ticket',
  Bitbucket: 'PR',
};

/**
 * A fresh 6-month history with every extracted item folded onto the day it
 * was found — same-day extractions accumulate (count goes up, not just the
 * latest detail). Builds a new array every call so one member's history can
 * never leak into another's via a shared reference.
 */
export const buildMemberHistory = (extracted: ExtractedItem[]): MemberDay[] => {
  const days = buildEmptyHistory();
  const byDate = new Map(days.map((d) => [d.date, d]));

  extracted.forEach((item) => {
    const day = byDate.get(item.date);
    if (!day) return; // outside the tracked window
    const source = EXTRACT_TO_INGEST[item.source];
    const existing = day.sources[source];
    day.sources[source] = {
      status: 'on-track',
      detail: item.title,
      count: (existing?.count ?? 0) + 1,
      unit: UNIT[item.source],
      ...(item.source === 'Bitbucket'
        ? { secondaryCount: (existing?.secondaryCount ?? 0) + (item.commitCount ?? 0), secondaryUnit: 'commit' }
        : {}),
    };
  });

  return days;
};

/** Gmail/Jira-sourced extracted items double as a person's checkable lists
 *  (Gmail → email tasks, Jira → action items) — Bitbucket never does. */
export const toActionItem = (item: ExtractedItem, source: ActionItem['source']): ActionItem => ({
  id: item.id,
  title: item.title,
  due: item.due ?? 'Today',
  source,
  done: item.done,
});
