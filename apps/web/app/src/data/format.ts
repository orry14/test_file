/**
 * Shared display formatters. One implementation each, so two views cannot
 * disagree about the same number.
 */

/** Trim a decimal that carries no information: "231.0" → "231", "2.40" → "2.4". */
const trim = (s: string): string => (s.includes('.') ? s.replace(/\.?0+$/, '') : s);

/**
 * Token counts, abbreviated for a stat tile or a chart tick.
 *
 * This lived in four places with two different roundings: the Overview graph
 * used `Math.round(n / 1e6)` while the drawer, Ropeteam and MemberAnalytics
 * used `.toFixed(1)`. A 4,600,000-token week therefore read "5M" on Overview
 * and "4.6M" in that person's own drawer. One decimal in the M range wins —
 * whole millions is too coarse for a figure people compare against each other.
 */
export const fmtTokens = (n: number): string => {
  if (n >= 1e9) return `${trim((n / 1e9).toFixed(2))}B`;
  if (n >= 1e6) return `${trim((n / 1e6).toFixed(1))}M`;
  if (n >= 1e3) return `${Math.round(n / 1e3)}K`;
  // Round, don't stringify: a raw float would print as "1234.5678" tokens.
  return String(Math.round(n));
};

/**
 * Leverage = AI tokens produced per word the developer typed, shown as a whole
 * multiplier with a "×" so a value of 9532 reads as "9,532×". It's a large
 * count, not a 0–5 ratio, so `.toFixed(2)` ("9532.14") was the wrong shape.
 * One implementation so the KPI tile, the Signals panel and the Ropeteam pill
 * never disagree about how a leverage figure looks.
 */
export const fmtLeverage = (n: number): string => `${Math.round(n).toLocaleString()}×`;
