/**
 * Reference lines for the effort charts, pooled from the team the viewer can
 * see. Mirrors effortBaseline in the API's day-spine.ts — change together.
 * Zero days are excluded: nobody works seven days a week, and counting rest
 * days drags every line toward zero.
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

/** Trailing daily points pooled per member — every surface reads the same span. */
export const BASELINE_DAYS = 90;

export function effortBaseline(values: readonly (number | undefined)[]): EffortBaseline | null {
  const active = values
    .filter((v): v is number => typeof v === 'number' && v > 0)
    .sort((a, b) => a - b);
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
 * The pooled baseline across visible members. `seriesOf` must pick the metric
 * AND bucketing the chart actually plots. Null when the pool is too thin —
 * under five active values, or under two contributing members.
 */
export function teamEffortBaseline<M>(
  members: readonly M[] | null | undefined,
  seriesOf: (member: M) => readonly (number | undefined)[],
): EffortBaseline | null {
  const values: number[] = [];
  let contributors = 0;
  for (const m of members ?? []) {
    const active = seriesOf(m).filter((v): v is number => typeof v === 'number' && v > 0);
    if (!active.length) continue;
    contributors += 1;
    values.push(...active);
  }
  return contributors < MIN_MEMBERS ? null : effortBaseline(values);
}

export interface BaselineLabels {
  p90: string;
  mean: string;
  p50: string;
  p10: string;
}

// Labels track the source — a team statistic under a personal-sounding label
// would read as the member's own past, and vice versa.
export const TEAM_BASELINE_LABELS: BaselineLabels = {
  p90: 'team top',
  mean: 'team avg',
  p50: 'team median',
  p10: 'team low',
};

export const OWN_BASELINE_LABELS: BaselineLabels = {
  p90: 'top',
  mean: 'avg',
  p50: 'median',
  p10: 'low',
};
