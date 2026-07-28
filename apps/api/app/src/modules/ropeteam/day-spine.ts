/**
 * The day spine — a member's work laid out in the order it happened.
 *
 * A manager reading a report wants to answer "what did this person actually
 * do", and the flat, impact-ranked item list cannot answer it: it merges forty
 * sessions into five entries with no chronology, so a week reads as thin no
 * matter how much work is in it. The spine is the sequence underneath.
 *
 * Everything factual here is computed, never asked of the model. The model is
 * handed a skeleton — which blocks exist, on which day, in which band, on which
 * project — and writes only prose and an outcome. That is the same rule that
 * already governs the project name and item ownership, both of which caused
 * production bugs when the model was trusted with them.
 */
import { digestWindowFrom } from './digest-window.js';
import type { DayBand, SessionSummary, TrailPoint, WorkBlock, WorkDay } from './ropeteam.types.js';

/**
 * Working hours, in the org's timezone.
 *
 * There is deliberately no evening or night band. Work outside these hours
 * clamps to the nearest one, so the product cannot say "they were up at 2am" —
 * after-hours presence is an explicit non-goal, and a band label is exactly how
 * it would leak in.
 */
const MORNING_ENDS = 12;
const MIDDAY_ENDS = 15;

/** Local calendar parts for an instant, in a given zone. */
function zonedYmdHour(iso: string, timeZone: string): { date: string; hour: number } | null {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return null;
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      hour12: false,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
    }).formatToParts(new Date(ms));
    const get = (t: string): string => parts.find((p) => p.type === t)?.value ?? '';
    const date = `${get('year')}-${get('month')}-${get('day')}`;
    const hour = Number(get('hour')) % 24;
    return date.includes('NaN') ? null : { date, hour };
  } catch {
    return null;
  }
}

/** Which band an hour falls in, clamped into working hours. */
export function bandForHour(hour: number): DayBand {
  if (hour < MORNING_ENDS) return 'morning';
  if (hour < MIDDAY_ENDS) return 'midday';
  return 'afternoon';
}

const BAND_ORDER: Record<DayBand, number> = { morning: 0, midday: 1, afternoon: 2 };

/**
 * Build the skeleton: one block per session, on the local day of its LAST
 * activity.
 *
 * Last activity, not first, for the same reason the history floor keys on it —
 * Claude Code sessions routinely span weeks, so a session opened in May and
 * still worked in July belongs on a July dot. Each session appears exactly
 * once, and one whose first activity predates its day is marked `spanning`.
 */
export function buildDaySpine(
  sessions: readonly SessionSummary[],
  dailyTrail: readonly TrailPoint[] | undefined,
  timeZone: string | undefined | null,
): WorkDay[] {
  const zone = (() => {
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: timeZone || 'UTC' });
      return timeZone || 'UTC';
    } catch {
      return 'UTC';
    }
  })();

  const byDate = new Map<string, WorkBlock[]>();
  let n = 0;
  for (const s of sessions) {
    const end = s.endedAt ?? s.startedAt;
    if (!end) continue;
    const at = zonedYmdHour(end, zone);
    if (!at) continue;
    const startAt = s.startedAt ? zonedYmdHour(s.startedAt, zone) : null;
    const block: WorkBlock = {
      id: `b${++n}`,
      sessionIds: [s.sessionId],
      project: s.project ?? 'unassigned',
      band: bandForHour(at.hour),
      spanning: !!startAt && startAt.date < at.date,
      ...(startAt && startAt.date < at.date ? { since: startAt.date } : {}),
      // A session's token total covers its WHOLE life, and Claude Code sessions
      // run for months — one here started 7 Apr and carried 4.3B tokens into a
      // 28 Jul block. Printing that beside a morning reads as a day's effort and
      // is off by the length of the session. We do not hold a per-day split
      // (sub-tasks carry no timestamps), so a continued session states no
      // figure rather than a false one.
      effort: { tokens: startAt && startAt.date < at.date ? 0 : (s.tokens?.total ?? 0) },
      headline: '',
      bullets: [],
      outcome: 'progressed',
      outcomeReason: '',
      itemIds: [],
    };
    const list = byDate.get(at.date) ?? [];
    list.push(block);
    byDate.set(at.date, list);
  }

  // Day totals come from the member's own daily buckets, NOT from summing the
  // blocks: a session spanning three days carries one token total that cannot
  // be split across them, so summing would count it three times.
  const effortByDate = new Map<string, { tokens: number; words?: number }>();
  for (const p of dailyTrail ?? []) {
    const at = zonedYmdHour(p.t, zone);
    if (!at) continue;
    const cur = effortByDate.get(at.date) ?? { tokens: 0, words: 0 };
    cur.tokens += p.tok ?? 0;
    cur.words = (cur.words ?? 0) + (p.words ?? 0);
    effortByDate.set(at.date, cur);
  }

  return [...byDate.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([date, blocks]) => ({
      date,
      // NEVER fall back to summing blocks. That is the exact triple-count the
      // comment above warns about: block totals are whole-session lifetimes, so
      // a day with three long-running sessions reported billions of tokens. If
      // the member's own buckets do not cover this day, we do not know the
      // day's effort and must say nothing.
      effort: effortByDate.get(date) ?? { tokens: 0 },
      blocks: blocks.sort((a, b) => BAND_ORDER[a.band] - BAND_ORDER[b.band]),
    }));
}

/** The window start the spine is keyed against — shared with the digest. */
export const spineWindowFrom = digestWindowFrom;

/**
 * Reference lines for an effort chart, from the SUBJECT'S OWN history.
 *
 * Deliberately never a team or org population. A band pooled from a member's
 * colleagues would let a manager rank that member precisely against their peers
 * without any per-person aggregate ever being stored — the rule defeated by
 * arithmetic rather than by schema. Comparing a series against lines drawn from
 * the same series produces no scalar and nothing to sort a member list by.
 *
 * Zero days are excluded: nobody works seven days a week, and including them
 * drags the median to zero for everyone who doesn't.
 */
export interface EffortBaseline {
  p10: number;
  p50: number;
  mean: number;
  p90: number;
  activeDays: number;
}

const MIN_ACTIVE_DAYS = 5;

export function effortBaseline(values: readonly number[]): EffortBaseline | null {
  const active = values.filter((v) => typeof v === 'number' && v > 0).sort((a, b) => a - b);
  if (active.length < MIN_ACTIVE_DAYS) return null; // percentiles on 4 points are noise
  const at = (q: number): number =>
    active[Math.min(active.length - 1, Math.floor(q * active.length))];
  return {
    p10: at(0.1),
    p50: at(0.5),
    mean: Math.round(active.reduce((s, v) => s + v, 0) / active.length),
    p90: at(0.9),
    activeDays: active.length,
  };
}
