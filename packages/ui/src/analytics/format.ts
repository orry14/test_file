// Page-local formatters. Token/leverage formatting comes from @ropeteam/core;
// these are the ones only the analytics surface uses.

export const fmtUsd = (n: number): string => {
  if (n == null) return '$0.00';
  return `$${n >= 1000 ? n.toLocaleString('en-US', { maximumFractionDigits: 0 }) : n.toFixed(2)}`;
};

export const fmtInt = (n: number): string => Math.round(n || 0).toLocaleString();

/** Relative age — web's rounding (the desktop used to floor; the two now agree). */
export const timeAgo = (iso?: string | null): string => {
  if (!iso) return 'never';
  const ms = Date.now() - new Date(iso).getTime();
  if (!Number.isFinite(ms)) return 'never';
  const mins = Math.round(ms / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.round(hrs / 24)}d ago`;
};

/** "14 Jul, 21:59" — the compact session timestamp the Recent card uses. */
export const sessionWhen = (iso?: string): string => {
  if (!iso) return '';
  const d = new Date(iso);
  return `${d.toLocaleDateString([], { day: 'numeric', month: 'short' })}, ${d.toLocaleTimeString(
    [],
    { hour: '2-digit', minute: '2-digit' },
  )}`;
};

/** "Jul 27, 3:04 PM" — when a story was generated. */
export const fmtWhen = (iso: string): string => {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return '';
  const d = new Date(t);
  return `${d.toLocaleDateString([], { month: 'short', day: 'numeric' })}, ${d.toLocaleTimeString(
    [],
    { hour: 'numeric', minute: '2-digit' },
  )}`;
};

/** Coarse age — hours for the first couple of days, then days. */
export const fmtAge = (iso: string): string => {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return '';
  const hours = Math.max(0, Math.round((Date.now() - t) / 3600000));
  if (hours < 1) return 'just now';
  if (hours < 48) return `${hours}h`;
  return `${Math.round(hours / 24)}d`;
};

/** The viewer's own calendar date — what a click on "Today" is asking about. */
export const localDate = (d = new Date()): string => {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

/** One date back, in pure date arithmetic — no timezone may touch this. */
export const dayBefore = (dateStr: string): string => {
  const [y, m, d] = dateStr.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d) - 86400000);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${t.getUTCFullYear()}-${p(t.getUTCMonth() + 1)}-${p(t.getUTCDate())}`;
};

/**
 * "Thu 7 Aug" from a YYYY-MM-DD business date. Formatted as UTC on purpose:
 * the string already IS the member's calendar date, and letting the viewer's
 * zone reinterpret it would shift exactly the day this label exists to name.
 */
export const fmtBusinessDate = (dateStr?: string): string => {
  const [y, m, d] = (dateStr ?? '').split('-').map(Number);
  if (!y || !m || !d) return '';
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString(undefined, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  });
};
