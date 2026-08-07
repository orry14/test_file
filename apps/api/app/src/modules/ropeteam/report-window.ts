import { usableZone, zonedMidnightUtc, zonedParts } from './digest-window.js';

/**
 * Which span of real time a member report covers — the report-layer twin of
 * `digest-window.ts`, designed in docs/report-windows.md.
 *
 * Three clocks, one job each:
 *
 *   - The MEMBER's timezone defines the spans. "Renisha's Aug 7" is her
 *     Aug 7 — the only definition under which someone's evening work lands in
 *     their own day rather than the org's tomorrow. The caller passes the
 *     member's zone (org zone as fallback), so this file never guesses.
 *   - The DATE is the key. Everyone on Earth who asks for 2026-08-07 means
 *     the same social day, so one date is one bucket and one generation,
 *     however many timezones read it.
 *   - The VIEWER's clock only picks WHICH date they are asking about. New
 *     clients name it outright (`date`); older ones send their local
 *     midnight, and the nearest candidate start recovers the date they meant.
 *
 * History, so nobody reintroduces the alternatives: viewer-clock spans forked
 * the cache per timezone and paid the server to regenerate what devices had
 * already made (watched live, 2026-08-07); org-clock spans made a manager
 * west of the team spend every afternoon looking at an empty new day, and
 * filed a west-coast member's evening work under tomorrow.
 */

export const EPOCH = '1970-01-01T00:00:00.000Z';

/** A year of ms — anything the client keys near 1970 means "All Time". */
const NEAR_EPOCH_MS = 366 * 86_400_000;
const DAY_MS = 86_400_000;

export type ReportWindowKind = 'day' | 'week' | 'month' | 'quarter' | 'year' | 'all';

/**
 * The label a bucket is STORED under — part of the key (see reportDocId), so
 * it is one canonical spelling per kind. A Yesterday ask resolves to `day`
 * and lands on that date's ordinary 'Today' bucket: yesterday IS a date, not
 * a different kind of window.
 */
export type ReportWindowLabel =
  | 'Today'
  | 'This Week'
  | 'This Month'
  | 'Quarter'
  | 'Year'
  | 'All Time';

export interface ResolvedReportWindow {
  kind: ReportWindowKind;
  label: ReportWindowLabel;
  /** Span start, as an instant. */
  from: string;
  /** Span end, as an instant. Absent for All Time (callers cap at now). */
  to?: string;
  /** The business date of the span's first day (YYYY-MM-DD in the owning zone). */
  date?: string;
}

const STORAGE_LABEL: Record<ReportWindowKind, ReportWindowLabel> = {
  day: 'Today',
  week: 'This Week',
  month: 'This Month',
  quarter: 'Quarter',
  year: 'Year',
  all: 'All Time',
};

/** What the clients' labels mean. 'Yesterday' is day-kind, one date back. */
function kindOf(label: string | undefined): { kind: ReportWindowKind; back: number } | null {
  switch ((label ?? '').trim().toLowerCase()) {
    case 'today':
      return { kind: 'day', back: 0 };
    case 'yesterday':
      return { kind: 'day', back: 1 };
    case 'this week':
      return { kind: 'week', back: 0 };
    case 'this month':
      return { kind: 'month', back: 0 };
    case 'quarter':
      return { kind: 'quarter', back: 0 };
    case 'year':
      return { kind: 'year', back: 0 };
    case 'all time':
      return { kind: 'all', back: 0 };
    default:
      return null;
  }
}

/** y/m/d of the calendar date `days` after the given one (pure date math). */
function shiftDate(y: number, m: number, d: number, days: number): { y: number; m: number; d: number } {
  const t = new Date(Date.UTC(y, m - 1, d) + days * DAY_MS);
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() };
}

const pad = (n: number): string => String(n).padStart(2, '0');
const dateKey = (y: number, m: number, d: number): string => `${y}-${pad(m)}-${pad(d)}`;

/**
 * The window of `kind` whose span contains the calendar date y-m-d, in `zone`.
 * `periods` steps whole periods back (0 = that period, 1 = the one before).
 */
function periodAt(
  kind: ReportWindowKind,
  y: number,
  m: number,
  d: number,
  zone: string,
  periods = 0,
): ResolvedReportWindow {
  if (kind === 'all') return { kind, label: 'All Time', from: EPOCH };
  let s = { y, m, d };
  let e = s;
  if (kind === 'day') {
    s = shiftDate(y, m, d, -periods);
    e = shiftDate(s.y, s.m, s.d, 1);
  } else if (kind === 'week') {
    const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
    s = shiftDate(y, m, d, -((dow + 6) % 7) - periods * 7);
    e = shiftDate(s.y, s.m, s.d, 7);
  } else if (kind === 'month') {
    const total = y * 12 + (m - 1) - periods;
    s = { y: Math.floor(total / 12), m: (total % 12) + 1, d: 1 };
    const nxt = y * 12 + (m - 1) - periods + 1;
    e = { y: Math.floor(nxt / 12), m: (nxt % 12) + 1, d: 1 };
  } else if (kind === 'quarter') {
    const q = Math.floor((m - 1) / 3) - periods;
    const total = y * 4 + q;
    s = { y: Math.floor(total / 4), m: (total % 4) * 3 + 1, d: 1 };
    e = { y: Math.floor((total + 1) / 4), m: ((total + 1) % 4) * 3 + 1, d: 1 };
  } else {
    s = { y: y - periods, m: 1, d: 1 };
    e = { y: y - periods + 1, m: 1, d: 1 };
  }
  return {
    kind,
    label: STORAGE_LABEL[kind],
    from: zonedMidnightUtc(s.y, s.m, s.d, zone).toISOString(),
    to: zonedMidnightUtc(e.y, e.m, e.d, zone).toISOString(),
    date: dateKey(s.y, s.m, s.d),
  };
}

/**
 * The canonical window a request means, in the OWNING timezone (the member's;
 * callers pass the org zone when no member zone is known yet).
 *
 * Resolution order:
 *   1. An explicit `date` names the business date outright — the clean path
 *      every updated client uses. The label picks the kind (day when absent).
 *   2. A label plus the viewer's `from`: the label picks the kind, and the
 *      nearest of {current period, previous period} to the viewer's own start
 *      recovers WHICH one their calendar meant — a New York viewer whose
 *      clock still says Thursday gets the member's Thursday, not the freshly
 *      started Friday.
 *   3. A bare `from` (builds that predate labels): nearest canonical start
 *      across every kind, yesterday included.
 *   4. Nothing: All Time, as it always was.
 */
export function resolveReportWindow(
  window: { from?: string; to?: string; label?: string; date?: string },
  timeZone: string | undefined | null,
  now = new Date(),
): ResolvedReportWindow {
  const zone = usableZone(timeZone);
  const named = kindOf(window.label);
  const today = zonedParts(now, zone);

  if (window.date && /^\d{4}-\d{2}-\d{2}$/.test(window.date)) {
    const [y, m, d] = window.date.split('-').map(Number);
    const days = Math.round(
      (Date.UTC(y, m - 1, d) - Date.UTC(today.y, today.m - 1, today.d)) / DAY_MS,
    );
    // A date after the owning zone's today means the asker's calendar is
    // ahead of the member's — their "today" is a day the member hasn't
    // started. Clamp to the member's current period; the fallback read is
    // what then serves the freshest finished one.
    const clamped = days > 0 ? shiftDate(y, m, d, -days) : { y, m, d };
    return periodAt(named?.kind ?? 'day', clamped.y, clamped.m, clamped.d, zone);
  }

  if (named) {
    const current = periodAt(named.kind, today.y, today.m, today.d, zone, named.back);
    if (named.back > 0 || named.kind === 'all' || !window.from) return current;
    const t = Date.parse(window.from);
    if (Number.isNaN(t)) return current;
    const previous = periodAt(named.kind, today.y, today.m, today.d, zone, named.back + 1);
    return Math.abs(t - Date.parse(previous.from)) < Math.abs(t - Date.parse(current.from))
      ? previous
      : current;
  }

  if (!window.from) return periodAt('all', today.y, today.m, today.d, zone);
  const t = Date.parse(window.from);
  if (Number.isNaN(t) || t < NEAR_EPOCH_MS) return periodAt('all', today.y, today.m, today.d, zone);

  const candidates: ResolvedReportWindow[] = [
    periodAt('day', today.y, today.m, today.d, zone),
    periodAt('day', today.y, today.m, today.d, zone, 1),
    periodAt('week', today.y, today.m, today.d, zone),
    periodAt('month', today.y, today.m, today.d, zone),
    periodAt('quarter', today.y, today.m, today.d, zone),
    periodAt('year', today.y, today.m, today.d, zone),
    periodAt('all', today.y, today.m, today.d, zone),
  ];
  let best = candidates[candidates.length - 1];
  let bestGap = Number.POSITIVE_INFINITY;
  for (const c of candidates) {
    const at = Date.parse(c.from);
    const gap = Math.abs(t - at);
    // Ties go to the later start — the smaller window is the likelier ask.
    if (gap < bestGap || (gap === bestGap && at > Date.parse(best.from))) {
      best = c;
      bestGap = gap;
    }
  }
  return best;
}

/**
 * The period immediately before this one — what the read path serves, clearly
 * labeled, when the current period has no report yet. Null where "previous"
 * has no meaning.
 */
export function previousReportWindow(
  win: ResolvedReportWindow,
  timeZone: string | undefined | null,
): ResolvedReportWindow | null {
  if (win.kind === 'all' || !win.date) return null;
  const zone = usableZone(timeZone);
  const [y, m, d] = win.date.split('-').map(Number);
  return periodAt(win.kind, y, m, d, zone, 1);
}
