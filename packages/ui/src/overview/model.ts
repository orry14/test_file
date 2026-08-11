/**
 * Shared vocabulary for the Overview surface: the person shape both apps map
 * onto, the check-in status scale, and the team/status palette. Colours are
 * var() strings resolved at paint, so they follow a theme flip without a
 * re-render; fills go through color-mix rather than hex-alpha math.
 */

export const CORAL = 'var(--belay, #e5484d)';
export const ACCENT = 'var(--accent, #ececec)';
export const TEAL = 'var(--success, #57a773)';
export const SLATE = 'var(--text-muted, #6b6b6b)';

/** The colour at a lower opacity — the shared stand-in for the web's withAlpha. */
export const mix = (color: string, pct: number): string =>
  `color-mix(in srgb, ${color} ${pct}%, transparent)`;

/**
 * A team name. Open, not a closed union: teams are database rows created and
 * renamed at runtime, so the set can't be known at compile time.
 */
export type TeamKey = string;

/** Team tints ride the grey ramp — distinct from the semantic tokens so team
 *  tints never collide with status colours. */
const TEAMS: { key: TeamKey; color: string }[] = [
  { key: 'Growth', color: '#adadad' },
  { key: 'Infra', color: '#8a8a8a' },
  { key: 'Data', color: '#676767' },
  { key: 'Design', color: '#4f4f4f' },
  { key: 'Platform', color: '#c9c9c9' },
  { key: 'Mobile', color: '#adadad' },
];

/** Same greys, for teams the palette above doesn't name. */
const FALLBACK_COLORS = ['#adadad', '#8a8a8a', '#676767', '#4f4f4f', '#c9c9c9'];

/**
 * Colour for a team. Named teams keep their fixed colour; anything else — a
 * real team from the database, or a management division — gets a stable colour
 * derived from its name, so the same team is the same colour on every render
 * and across both apps without a central registry.
 */
export const teamColor = (t: string): string => {
  const named = TEAMS.find((x) => x.key === t);
  if (named) return named.color;
  if (!t) return SLATE;
  let hash = 0;
  for (let i = 0; i < t.length; i++) hash = (hash * 31 + t.charCodeAt(i)) >>> 0;
  return FALLBACK_COLORS[hash % FALLBACK_COLORS.length];
};

/**
 * Daily check-in status — drives the per-member table below the graph. The
 * desktop only ever emits blocked / checked-in / idle (needs-input and
 * in-progress come from a twin-flagged signal it doesn't have); the scale
 * stays the web's five so the meaning of each pill is identical everywhere.
 */
export type CheckinStatus = 'blocked' | 'needs-input' | 'in-progress' | 'checked-in' | 'idle';

export const STATUS_META: Record<CheckinStatus, { color: string; label: string; detail: string }> = {
  blocked: { color: CORAL, label: 'Blocked', detail: 'Blocked — needs help' },
  'needs-input': { color: ACCENT, label: 'Needs input', detail: 'Flagged by the twin for a decision' },
  'in-progress': { color: 'var(--color-accent-amber, #f59e0b)', label: 'Checking in', detail: 'Check-in in progress' },
  'checked-in': { color: TEAL, label: 'Checked in', detail: 'Checked in today' },
  idle: { color: SLATE, label: 'No check-in', detail: 'Hasn’t checked in yet today' },
};

export const STATUS_ORDER: CheckinStatus[] = [
  'blocked',
  'needs-input',
  'in-progress',
  'checked-in',
  'idle',
];

/**
 * One person as the Overview sees them — the web's graph Member and org node
 * merged with the desktop's shaped dev. Both apps map their own data onto
 * this, so every section reads the same fields by construction.
 */
export interface OverviewPerson {
  id: string;
  name: string;
  avatarUrl?: string;
  /** Solid reporting line, or null. Dangling ids (a manager the viewer can't see) are fine. */
  managerId: string | null;
  /** Badge label under the name in the reports list — cosmetic, never the tree's shape. */
  role?: string;
  /** Home team; '' or 'No team' are real answers. */
  team: TeamKey;
  /** Every team they contribute to. Membership is a tag, not a reporting edge. */
  teams: string[];
  status: CheckinStatus;
  blocked: boolean;
  reason?: string;
  /** Context tokens over a rolling 7 days. */
  tokens: number;
  /** Same figure over the calendar week; absent when the device is too old to report it. */
  tokensCalendar?: number;
  /** Closure rate 0–100. */
  closure: number;
  /** What they're currently working on — the table's "Working on" column. */
  work?: string;
}
