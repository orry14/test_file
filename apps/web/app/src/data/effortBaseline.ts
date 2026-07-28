/**
 * Reference lines for an effort chart, from the SUBJECT'S OWN history.
 *
 * Mirrors `effortBaseline` in the API's `day-spine.ts` — the two must agree, so
 * change them together. Computed here rather than served because the daily
 * trail is already in the snapshot the page holds; deriving it at render also
 * means it can never go stale.
 *
 * Deliberately never a team or org population. A band pooled from a member's
 * colleagues would let a manager rank that person precisely against their peers
 * without any per-person aggregate ever being stored — the rule defeated by
 * arithmetic rather than by schema. Lines drawn from the same series the chart
 * plots produce no scalar and nothing to sort a member list by.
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
