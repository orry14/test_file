/**
 * Reference lines for an effort chart, pooled from the TEAM the viewer can see.
 *
 * Mirrors `effortBaseline` in the API's `day-spine.ts` — the two must agree, so
 * change them together. Computed here rather than served because every visible
 * member's daily trail is already in the snapshot the page holds; deriving it at
 * render also means it can never go stale.
 *
 * The pool is the daily values of everyone in scope, not the subject's own past.
 * Nothing per-person comes out of it — four numbers describe the whole pool —
 * and the lines that carry them say "team", because a team statistic under a
 * personal-sounding label is what would actually mislead a reader.
 */
export interface EffortBaseline {
  p10: number;
  p50: number;
  mean: number;
  p90: number;
  activeDays: number;
}

/** Below this, percentiles are noise and the overlay is suppressed entirely. */
const MIN_ACTIVE_DAYS = 5;

/** A team line drawn from one person is that person's own line mislabelled. */
const MIN_MEMBERS = 2;

/** Trailing daily points to pool per member — exported so every surface that
 *  pools a daily trail reads the same span. */
export const BASELINE_DAYS = 90;

export function effortBaseline(values: readonly number[]): EffortBaseline | null {
  // Zero days are excluded: nobody works seven days a week, and counting rest
  // days drags every line toward zero, which makes an ordinary day look
  // exceptional.
  const active = values.filter((v) => typeof v === 'number' && v > 0).sort((a, b) => a - b);
  if (active.length < MIN_ACTIVE_DAYS) return null;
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

/**
 * The pooled baseline across the members a viewer can currently see — pass an
 * array of snapshots or the team snapshot's own `{ id: snapshot }` record.
 *
 * `seriesOf` picks the values to pool out of one member, and it must be the
 * metric AND the bucketing the chart actually plots: pooling tokens under a
 * words chart, or daily totals under an hourly area, draws four lines that mean
 * nothing. Null when the pool is too thin to describe anything — under five
 * active values, or under two contributing members, where the "team" would be
 * one person.
 */
export function teamEffortBaseline<M>(
  members: M[] | Record<string, M> | null | undefined,
  seriesOf: (member: M) => readonly (number | undefined)[],
): EffortBaseline | null {
  const pool = !members ? [] : Array.isArray(members) ? members : Object.values(members);
  const values: number[] = [];
  let contributors = 0;
  for (const m of pool) {
    const active = seriesOf(m).filter((v): v is number => typeof v === 'number' && v > 0);
    if (!active.length) continue;
    contributors += 1;
    values.push(...active);
  }
  return contributors < MIN_MEMBERS ? null : effortBaseline(values);
}
