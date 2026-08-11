/**
 * The one bucket a team digest lives in.
 *
 * A digest is stored per `(orgId, windowFrom)`, and until now every surface
 * derived that key for itself:
 *
 *   - the weekly email     — Monday in the SERVER's timezone
 *   - a manager's desktop  — Monday on THAT LAPTOP
 *   - the web Overview     — sent nothing, so the server fell back to EPOCH
 *
 * Three different keys, all labelled "This Week". The consequence was not a
 * cosmetic mismatch: a manager machine generated a perfectly good digest — for
 * free, on that person's own subscription — into a bucket no screen ever reads,
 * so the page stayed empty and the server paid to build it again. Meanwhile the
 * email read a third key and worked, which is why this looked like a UI bug.
 *
 * So the window is computed HERE, once, and every caller normalizes through it.
 * The desktop needs no change to benefit: it echoes back whatever `from` the
 * server handed it (see report-gen.cjs `pushDigest({ from: prep.from })`), so
 * normalizing on the way out puts its result in the canonical bucket.
 *
 * The org's own timezone is the basis, because a team's week starts on their
 * Monday, not the server's. That is exactly what `Org.timezone` is documented
 * for. An unknown or missing zone falls back to UTC rather than throwing — a
 * digest in a slightly-off bucket is recoverable, an exception on every read is
 * not.
 */

/**
 * How far `timeZone` is ahead of UTC at this instant, in ms. Uses Intl rather
 * than a table so DST is handled by the platform, and is evaluated AT the date
 * in question rather than "now" — the week boundary is precisely where a
 * fixed-offset shortcut goes wrong.
 */
function zoneOffsetMs(at: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(at);
  const get = (type: string): number => Number(parts.find((p) => p.type === type)?.value ?? '0');
  // `hour` can format as 24 for midnight under hour12:false on some platforms.
  const asIfUtc = Date.UTC(
    get('year'),
    get('month') - 1,
    get('day'),
    get('hour') % 24,
    get('minute'),
    get('second'),
  );
  return asIfUtc - Math.floor(at.getTime() / 1000) * 1000;
}

/** The calendar date, and weekday, as seen in `timeZone`. */
export function zonedParts(
  at: Date,
  timeZone: string,
): { y: number; m: number; d: number; dow: number } {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    weekday: 'short',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(at);
  const get = (type: string): string => parts.find((p) => p.type === type)?.value ?? '';
  const dows = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  return {
    y: Number(get('year')),
    m: Number(get('month')),
    d: Number(get('day')),
    dow: Math.max(0, dows.indexOf(get('weekday'))),
  };
}

/**
 * The instant local midnight begins on `y-m-d` in `timeZone`, as UTC.
 *
 * Guess-then-correct: assume the wall-clock date is UTC, measure how far the
 * zone actually sits from UTC at that moment, and subtract. One correction pass
 * is enough for every real zone — offsets are whole minutes and never large
 * enough for the correction to cross a DST boundary in a way a second pass
 * would fix.
 */
export function zonedMidnightUtc(y: number, m: number, d: number, timeZone: string): Date {
  const guess = Date.UTC(y, m - 1, d, 0, 0, 0, 0);
  const offset = zoneOffsetMs(new Date(guess), timeZone);
  return new Date(guess - offset);
}

/** Is this a zone the platform recognises? */
export function usableZone(timeZone: string | undefined | null): string {
  if (!timeZone) return 'UTC';
  try {
    new Intl.DateTimeFormat('en-US', { timeZone }).format(new Date(0));
    return timeZone;
  } catch {
    return 'UTC';
  }
}

/**
 * Start of the current week (Monday 00:00) in the org's timezone, as an ISO
 * instant — the canonical `windowFrom` for a team digest.
 */
export function digestWindowFrom(timeZone: string | undefined | null, now = new Date()): string {
  const zone = usableZone(timeZone);
  const { y, m, d, dow } = zonedParts(now, zone);
  // Monday is 0 days back, Sunday is 6.
  const backDays = (dow + 6) % 7;
  const monday = new Date(Date.UTC(y, m - 1, d) - backDays * 86_400_000);
  return zonedMidnightUtc(
    monday.getUTCFullYear(),
    monday.getUTCMonth() + 1,
    monday.getUTCDate(),
    zone,
  ).toISOString();
}

/**
 * Start of the PREVIOUS week (Monday 00:00) in the org's timezone — the bucket
 * the week that just closed lives in. Same date arithmetic as
 * `digestWindowFrom`, seven days further back, so the result is byte-identical
 * to the key that week's digest was stored under — including across a DST
 * change, where "minus 7 × 24h from the current key" would be an hour off.
 */
export function previousDigestWindowFrom(
  timeZone: string | undefined | null,
  now = new Date(),
): string {
  const zone = usableZone(timeZone);
  const { y, m, d, dow } = zonedParts(now, zone);
  const backDays = ((dow + 6) % 7) + 7;
  const monday = new Date(Date.UTC(y, m - 1, d) - backDays * 86_400_000);
  return zonedMidnightUtc(
    monday.getUTCFullYear(),
    monday.getUTCMonth() + 1,
    monday.getUTCDate(),
    zone,
  ).toISOString();
}
