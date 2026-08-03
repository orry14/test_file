import React from 'react';

/** Reads a theme CSS var at runtime — inline styles can't reference Tailwind
 *  utility classes, so this is how the badge colour stays token-backed. */
const cssVar = (name: string, fallback: string): string =>
  (typeof document !== 'undefined'
    ? getComputedStyle(document.documentElement).getPropertyValue(name).trim()
    : '') || fallback;

/** Colour per check-in type, so Blocker/Win jump out instead of every entry
 *  reading as the same flat grey — Note stays neutral since it's just a log.
 *  One mapping, so a member's check-ins read the same colour wherever they
 *  show up: the Ropeteam feed, their Analytics page, and the Teams drawer. */
export const CHECKIN_TYPE_COLOR: Record<string, string> = {
  blocker: cssVar('--belay', '#e5484d'),
  win: cssVar('--success', '#57a773'),
  doing: cssVar('--accent', '#ececec'),
  note: cssVar('--text-secondary', '#9b9b9b'),
};

/** The colour-coded check-in type pill — one implementation, reused wherever
 *  a check-in's type is shown. A `blocker` that's since been superseded by a
 *  later, blocker-free session (see `isResolvedBlocker` in ropeteamDerive.ts)
 *  reads as resolved: the same neutral grey as Note, plus a small tag — so
 *  the log stays intact but doesn't read as urgent forever. */
export const CheckinTypeBadge: React.FC<{ type: string; resolved?: boolean }> = ({
  type,
  resolved = false,
}) => {
  const color = resolved ? CHECKIN_TYPE_COLOR.note : (CHECKIN_TYPE_COLOR[type] ?? CHECKIN_TYPE_COLOR.note);
  return (
    <span
      className="shrink-0 rounded-full border px-2 py-0.5 n-label-regular uppercase"
      style={{ borderColor: `${color}55`, background: `${color}1a`, color }}
    >
      {type}
      {resolved && <span className="normal-case"> · resolved</span>}
    </span>
  );
};
