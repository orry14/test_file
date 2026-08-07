import { usableZone, zonedMidnightUtc, zonedParts } from './digest-window.js';

/**
 * The bucket a member's work report lives in — the report-layer twin of
 * `digest-window.ts`, and the same bug it fixed.
 *
 * A report is cached per `(memberId, windowFrom)`, and until now every caller
 * derived that key from its OWN local midnight: the member's device wrote
 * "Today" at ITS midnight, each viewer read "Today" at THEIRS. One org, one
 * team, one day — and a manager in New York asking for Today read
 * `04:00:00Z` while every IST device had written `18:30:00Z` the evening
 * before. Watched live: the whole team's reports existed and the Overview
 * still said nobody had one, because no screen and no generator ever agreed on
 * where a day begins.
 *
 * So the window is resolved HERE, once, in the org's timezone. Reports differ
 * from the digest in having six windows instead of one, which is why this
 * takes the client's window rather than ignoring it: the LABEL names which
 * window is meant and is the authority when present. A label-less `from`
 * (older desktop builds drop it on the read path) snaps to the nearest
 * canonical start instead — every real client's `from` is its local rendition
 * of one of these six instants, so "nearest" recovers the intent without
 * trusting the clock that produced it.
 *
 * The devices need no change to follow: report-evidence hands back the
 * canonical `from`, and the device echoes it on the push — the same contract
 * that moved the digest into its one bucket.
 */

export const EPOCH = '1970-01-01T00:00:00.000Z';

/** A year of ms — anything the client keys near 1970 means "All Time". */
const NEAR_EPOCH_MS = 366 * 86_400_000;

/** The six windows every client offers, spelled the one way they all spell them. */
export type ReportWindowLabel =
  | 'Today'
  | 'This Week'
  | 'This Month'
  | 'Quarter'
  | 'Year'
  | 'All Time';

export interface ResolvedReportWindow {
  from: string;
  label: ReportWindowLabel;
}

/** The six window starts the clients offer, as instants in `timeZone`. */
function canonicalStarts(timeZone: string, now: Date): ResolvedReportWindow[] {
  const { y, m, d, dow } = zonedParts(now, timeZone);
  const backDays = (dow + 6) % 7;
  const monday = new Date(Date.UTC(y, m - 1, d) - backDays * 86_400_000);
  const quarterMonth = Math.floor((m - 1) / 3) * 3 + 1;
  return [
    { label: 'Today', from: zonedMidnightUtc(y, m, d, timeZone).toISOString() },
    {
      label: 'This Week',
      from: zonedMidnightUtc(
        monday.getUTCFullYear(),
        monday.getUTCMonth() + 1,
        monday.getUTCDate(),
        timeZone,
      ).toISOString(),
    },
    { label: 'This Month', from: zonedMidnightUtc(y, m, 1, timeZone).toISOString() },
    { label: 'Quarter', from: zonedMidnightUtc(y, quarterMonth, 1, timeZone).toISOString() },
    { label: 'Year', from: zonedMidnightUtc(y, 1, 1, timeZone).toISOString() },
    { label: 'All Time', from: EPOCH },
  ];
}

/**
 * The canonical window for a member report: by label when one is given, by
 * nearest canonical start otherwise, All Time when there is nothing to go on.
 *
 * The LABEL comes back canonicalized too, because it is part of the storage
 * key (see reportDocId in the postgres repository) — a label the client spelt
 * its own way would fork the bucket exactly like a client-computed `from` did.
 */
export function resolveReportWindow(
  window: { from?: string; label?: string },
  timeZone: string | undefined | null,
  now = new Date(),
): ResolvedReportWindow {
  const starts = canonicalStarts(usableZone(timeZone), now);
  const allTime = starts[starts.length - 1];
  const wanted = (window.label ?? '').trim().toLowerCase();
  const byLabel = starts.find((s) => s.label.toLowerCase() === wanted);
  if (byLabel) return byLabel;
  if (!window.from) return allTime;
  const t = Date.parse(window.from);
  if (Number.isNaN(t) || t < NEAR_EPOCH_MS) return allTime;
  let best = allTime;
  let bestGap = Number.POSITIVE_INFINITY;
  for (const s of starts) {
    const at = Date.parse(s.from);
    const gap = Math.abs(t - at);
    // Ties go to the later start — the smaller window is the likelier ask.
    if (gap < bestGap || (gap === bestGap && at > Date.parse(best.from))) {
      best = s;
      bestGap = gap;
    }
  }
  return best;
}
