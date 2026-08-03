import React, { useMemo } from 'react';
import { withAlpha } from './chartUtils';

/** Reads a theme CSS var at runtime — METRICS.color feeds `withAlpha()`, which
 *  parses the hex directly, so it needs a resolved value, not a `var()` string. */
const cssVar = (name: string, fallback: string): string =>
  (typeof document !== 'undefined'
    ? getComputedStyle(document.documentElement).getPropertyValue(name).trim()
    : '') || fallback;

export interface ActivityDay {
  date: string; // ISO date
  jira: number;
  bitbucket: number;
  email: number;
}

export type MetricKey = 'jira' | 'bitbucket' | 'email';

// One grey per source, shared with the throughput chart: Jira rides the
// accent ink, the rest sit on the grey ramp.
export const METRICS: { key: MetricKey; label: string; unit: string; color: string }[] = [
  { key: 'jira', label: 'Jira tickets', unit: 'ticket', color: cssVar('--accent', '#ececec') },
  { key: 'bitbucket', label: 'Bitbucket commits', unit: 'commit', color: '#adadad' },
  { key: 'email', label: 'Gmail tasks', unit: 'email', color: '#676767' },
];

interface ActivityHeatmapProps {
  data: ActivityDay[]; // chronological, oldest first — the full ~6-month window
  /** Which count this grid visualizes — driven by the page's own source filter. */
  metric: MetricKey;
}

// GitHub-contribution-graph-style cells — compact, but readable at a glance.
const CELL = 16;
const GAP = 5;
const PITCH = CELL + GAP;
const LABEL_COL = 28;
const MIN_ALPHA = 0.14; // dimmest non-zero cell, still readable against the card surface
const NO_ACTIVITY = 'rgba(255,255,255,0.06)';
const WEEKDAY_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTH_LABELS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

interface GridCell {
  date: string;
  value: number;
  col: number;
  row: number;
}

/**
 * One metric at a time (Jira tickets, Bitbucket commits, or Gmail tasks),
 * driven by the page's own source filter (see `metric` prop) rather than an
 * internal picker — one hue, dim-to-bright by that day's count, rendered as a
 * ~6-month calendar grid. Never blends metrics or statuses into one grid;
 * magnitude is the only thing color encodes here.
 */
export const ActivityHeatmap: React.FC<ActivityHeatmapProps> = ({ data, metric }) => {
  const active = METRICS.find((m) => m.key === metric)!;

  const { weeks, columns, monthTicks, max } = useMemo(() => {
    if (data.length === 0) {
      return { weeks: [] as (GridCell | null)[][], columns: 0, monthTicks: [] as { col: number; label: string }[], max: 1 };
    }
    // Guard invalid/missing dates — a NaN weekday would turn every grid index
    // into NaN and crash the writes below.
    const rawFirstWeekday = new Date(data[0].date).getDay(); // 0 = Sun
    const firstWeekday = Number.isFinite(rawFirstWeekday) ? rawFirstWeekday : 0;
    const cells: GridCell[] = data
      .filter((d) => d.date && Number.isFinite(new Date(d.date).getTime()))
      .map((d, i) => {
        const idx = i + firstWeekday;
        return { date: d.date, value: d[metric], col: Math.floor(idx / 7), row: idx % 7 };
      });
    if (cells.length === 0) {
      return { weeks: [] as (GridCell | null)[][], columns: 0, monthTicks: [] as { col: number; label: string }[], max: 1 };
    }
    const columns = cells[cells.length - 1].col + 1;

    const grid: (GridCell | null)[][] = Array.from({ length: columns }, () => Array(7).fill(null));
    cells.forEach((c) => {
      if (grid[c.col]) grid[c.col][c.row] = c;
    });

    // One tick at the first column touched by each new month.
    const monthTicks: { col: number; label: string }[] = [];
    let lastMonth = -1;
    cells.forEach((c) => {
      const m = new Date(c.date).getMonth();
      if (m !== lastMonth) {
        monthTicks.push({ col: c.col, label: MONTH_LABELS[m] });
        lastMonth = m;
      }
    });

    const max = Math.max(1, ...cells.map((c) => c.value));
    return { weeks: grid, columns, monthTicks, max };
  }, [data, metric]);

  return (
    <div className="rounded-2xl border border-white/10 bg-surface p-4">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <p className="n-label-regular text-text-secondary">{active.label} by day</p>

        {/* Sequential scale legend — this hue only, dim (0) to bright (busiest day) */}
        <div className="flex items-center gap-1.5 n-label-regular text-text-muted">
          <span>Less</span>
          {[0, 0.25, 0.5, 0.75, 1].map((t) => (
            <span
              key={t}
              className="h-2.5 w-2.5 rounded-[3px]"
              style={{ backgroundColor: t === 0 ? NO_ACTIVITY : withAlpha(active.color, MIN_ALPHA + t * (1 - MIN_ALPHA)) }}
              aria-hidden
            />
          ))}
          <span>More</span>
        </div>
      </div>

      <div className="flex min-w-full justify-center overflow-x-auto scroll-fade-right">
        <div className="inline-flex flex-col gap-1">
          {/* Month labels, aligned to the week column they start in */}
          <div className="relative" style={{ height: 14, marginLeft: LABEL_COL + GAP, width: columns * PITCH }}>
            {monthTicks.map((t) => (
              <span
                key={`${t.col}-${t.label}`}
                className="absolute n-label-regular text-text-muted"
                style={{ left: t.col * PITCH }}
              >
                {t.label}
              </span>
            ))}
          </div>

          <div className="flex" style={{ gap: GAP }}>
            {/* Weekday labels */}
            <div className="flex flex-col" style={{ gap: GAP, width: LABEL_COL }}>
              {WEEKDAY_LABELS.map((label, i) => (
                <span
                  key={i}
                  className="n-label-regular text-text-muted"
                  style={{ height: CELL, lineHeight: `${CELL}px` }}
                >
                  {label}
                </span>
              ))}
            </div>

            {/* Weeks */}
            <div className="flex" style={{ gap: GAP }}>
              {weeks.map((week, colIdx) => (
                <div key={colIdx} className="flex flex-col" style={{ gap: GAP }}>
                  {week.map((cell, rowIdx) =>
                    cell ? (
                      <div
                        key={rowIdx}
                        className="rounded-[3px] transition-transform duration-100 hover:scale-125 hover:ring-1 hover:ring-white/40"
                        style={{
                          width: CELL,
                          height: CELL,
                          backgroundColor:
                            cell.value === 0 ? NO_ACTIVITY : withAlpha(active.color, MIN_ALPHA + (cell.value / max) * (1 - MIN_ALPHA)),
                        }}
                        title={`${cell.date} · ${cell.value} ${active.unit}${cell.value !== 1 ? 's' : ''}`}
                      />
                    ) : (
                      // Before the data window starts / after it ends (padding out the
                      // first/last week to a full column) — styled the same as a real
                      // zero-activity day so it reads as "no data" instead of a gap.
                      <div key={rowIdx} className="rounded-[3px]" style={{ width: CELL, height: CELL, backgroundColor: NO_ACTIVITY }} />
                    ),
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default ActivityHeatmap;
