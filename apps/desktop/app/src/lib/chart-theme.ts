import React from 'react';

// Recharts takes plain JS values for stroke/fill/tick, so it can't reference a
// CSS variable. These read the token at call time instead; a component that
// draws charts calls useTheme() so it re-renders (and re-reads) on a flip.
const read = (name: string, fallback: string) =>
  (typeof document !== 'undefined'
    ? getComputedStyle(document.documentElement).getPropertyValue(name).trim()
    : '') || fallback;

export function chartTheme() {
  return {
    grid: read('--chart-grid', 'rgba(255,255,255,0.07)'),
    axisLine: read('--chart-axis-line', 'rgba(255,255,255,0.10)'),
    tick: read('--chart-tick', '#9BA2BC'),
    tickStrong: read('--chart-tick-strong', '#C1C7DB'),
    tooltipBg: read('--chart-tooltip-bg', '#13151F'),
    tooltipBorder: read('--chart-tooltip-border', 'rgba(255,255,255,0.10)'),
    cursorFill: read('--chart-cursor', 'rgba(255,255,255,0.04)'),
  };
}

// Time-scale BarCharts size the tooltip band from the gap to the next point,
// so a quiet stretch of days paints a full-height slab behind a thin bar.
// maxBarSize caps the bar; this caps the cursor to match.
export function CappedBarCursor({
  x = 0,
  y = 0,
  width = 0,
  height = 0,
  fill = 'rgba(255,255,255,0.04)',
  max = 22,
}: { x?: number; y?: number; width?: number; height?: number; fill?: string; max?: number }) {
  const w = Math.min(width, max);
  return React.createElement('rect', {
    x: x + (width - w) / 2,
    y,
    width: w,
    height,
    fill,
  });
}

export default chartTheme;
