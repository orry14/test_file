export const dayLabel = (iso: string): string =>
  new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

export const withAlpha = (hex: string, alpha: number): string => {
  const n = parseInt(hex.slice(1), 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
};

/**
 * Chart.js draws to canvas, so colors are JS values — they can't follow the CSS
 * theme automatically. This reads the current theme (and our CSS tokens) at
 * render time; components call it inside render and depend on useTheme() so the
 * charts recolor when the theme flips.
 */
export const getChartTheme = () => {
  const root = document.documentElement;
  const isLight = root.getAttribute('data-theme') === 'light';
  const styles = getComputedStyle(root);
  const cssVar = (name: string, fallback: string) =>
    styles.getPropertyValue(name).trim() || fallback;
  return {
    isLight,
    /** Axis tick labels. */
    tick: cssVar('--color-text-muted', isLight ? '#8a8290' : '#666666'),
    /** Gridlines. */
    grid: isLight ? 'rgba(0,0,0,0.06)' : 'rgba(255,255,255,0.06)',
    /** Point/segment separators — the card background behind the plot. */
    separator: cssVar('--color-surface', isLight ? '#ffffff' : '#0a0a0a'),
    /** Empty heatmap cell (no activity). */
    emptyCellBg: isLight ? 'rgba(0,0,0,0.05)' : 'rgba(255,255,255,0.04)',
    emptyCellBorder: isLight ? 'rgba(0,0,0,0.07)' : 'rgba(255,255,255,0.06)',
    tooltipBg: isLight ? '#ffffff' : '#1f1019',
    tooltipBorder: isLight ? 'rgba(0,0,0,0.1)' : 'rgba(255,255,255,0.1)',
    tooltipTitle: isLight ? 'rgba(0,0,0,0.55)' : 'rgba(255,255,255,0.6)',
    tooltipBody: cssVar('--color-text-primary', isLight ? '#1a1420' : '#ffffff'),
  };
};

export const chartTooltipStyle = () => {
  const t = getChartTheme();
  return {
    backgroundColor: t.tooltipBg,
    borderColor: t.tooltipBorder,
    borderWidth: 1,
    padding: 10,
    cornerRadius: 10,
    titleColor: t.tooltipTitle,
    bodyColor: t.tooltipBody,
    boxPadding: 4,
  };
};

export const chartAxisStyle = () => {
  const t = getChartTheme();
  return {
    ticks: { color: t.tick, font: { size: 11 } },
    border: { display: false },
  };
};
