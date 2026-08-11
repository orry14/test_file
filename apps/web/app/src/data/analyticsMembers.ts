import { buildMembers, type CheckinStatus, type TeamKey } from '@components/Dashboard/TeamOverviewGraph';
import { NODES, type OrgNode, type Role } from '@data/orgHierarchy';

/**
 * The Analytics roster — everyone in the org (55), not a second hand-written
 * list. Two existing sources are joined, and nothing new is invented:
 *
 *  • @data/orgHierarchy is the identity source — who exists, their role, and
 *    which teams they're on. That's why the directors and Edo appear here at
 *    all: the Overview graph plots individual contributors only, so they're
 *    absent from `buildMembers()`.
 *  • `buildMembers()` is the metrics source — status, blocked, tokens, closure.
 *    It's the same data the Overview graph draws, so the two pages can't
 *    disagree about a person.
 *
 * The join is on ID, not name: both sources deliberately give the same person
 * the same id (`f0`, `b3`, `d-prod`…). Managers have no metrics on the graph's
 * roster, so theirs are derived — see MANAGEMENT below.
 *
 * The fields neither source carries yet (email, open items, last check-in, days
 * stuck) are derived deterministically from the person's index — stable across
 * reloads, and they disappear as soon as a live feed supplies real values.
 */

export type MemberRole = 'Manager' | 'Director' | 'Lead' | 'Engineer';

export interface AnalyticsMember {
  /** The org-wide id — the same one @data/orgHierarchy uses. */
  id: string;
  name: string;
  email: string;
  avatarUrl?: string;
  role: MemberRole;
  /** Home team, or division for management — the chip on the card. */
  team: string;
  /** Every team they're on. What the team filter matches, so a director who
   *  oversees three teams shows up under all three. */
  teams: TeamKey[];
  status: CheckinStatus;
  blocked: boolean;
  /** Only set while blocked — how long they've been stuck. */
  blockedForDays?: number;
  /** Why they're blocked — the human reason, not a score. */
  blockedReason?: string;
  /** What they're working on right now. */
  currentTask: string;
  /** "Consumption" — context tokens burned. */
  tokens: number;
  /** Closure rate 0–100. */
  closure: number;
  openActionItems: number;
  /** ISO timestamp of their last check-in. */
  lastCheckIn: string;
}

export const ANALYTICS_TEAMS: TeamKey[] = ['Growth', 'Infra', 'Data', 'Design', 'Platform', 'Mobile'];

const ROLE_LABEL: Record<Role, MemberRole> = {
  manager: 'Manager',
  director: 'Director',
  lead: 'Lead',
  engineer: 'Engineer',
};

/** Deterministic pseudo-random in [0,1) — same trick the roster uses (no Math.random,
 *  so the numbers are stable across reloads instead of flickering on every render). */
const rand = (i: number) => {
  const x = Math.sin((i + 1) * 12.9898) * 43758.5453;
  return x - Math.floor(x);
};

/** "Maya P." → maya.p@example.com */
const emailOf = (name: string) =>
  `${name.toLowerCase().replace(/\./g, '').trim().split(/\s+/).join('.')}@example.com`;

/** The blocked six carry a `reason` on the shared roster but no current task —
 *  this is what each is stuck *on*, plus how long. Days are pinned rather than
 *  derived: Kai's reason says "quiet 9 days", so a random duration would
 *  contradict the text sitting right next to it. */
const BLOCKED_DETAIL: Record<string, { task: string; days: number }> = {
  'Maya P.': { task: 'Release 4.2 rollout', days: 3 },
  'Nia G.': { task: 'Cohort retention model', days: 2 },
  'Leo L.': { task: 'Session-cache refactor', days: 5 },
  'Tara S.': { task: 'Design tokens pass', days: 4 },
  'Bo M.': { task: 'Cosmos query tuning', days: 2 },
  'Kai S.': { task: 'Webhook flakiness on staging', days: 9 },
};

/** Edo and the two directors aren't on the Overview graph (it plots ICs), so the
 *  metrics source has nothing for them. Their numbers are stated here rather
 *  than silently derived — management consumption is a different shape from an
 *  engineer's, and quietly inventing it would make the cards lie about a real
 *  distinction. */
const MANAGEMENT: Record<string, { task: string; tokens: number; closure: number }> = {
  Edo: { task: 'Org-wide planning', tokens: 31_000_000, closure: 78 },
  'Dana Okoye': { task: 'Product division review', tokens: 44_000_000, closure: 81 },
  'Ravi Menon': { task: 'Core reliability review', tokens: 39_000_000, closure: 74 },
};

const hoursAgo = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();

/** How stale a check-in is, by status — someone mid-check-in is minutes ago;
 *  someone who hasn't checked in is a day or two back. */
const staleHours = (status: CheckinStatus, r: number): number => {
  switch (status) {
    case 'in-progress':
      return 1 + Math.round(2 * r);
    case 'checked-in':
      return 3 + Math.round(9 * r);
    case 'needs-input':
      return 5 + Math.round(8 * r);
    case 'idle':
      return 28 + Math.round(36 * r);
    case 'blocked':
      return 18 + Math.round(48 * r);
  }
};

/** Metrics for everyone the Overview graph plots, keyed by the shared id. */
const METRICS = new Map(buildMembers().map((m) => [m.id, m]));

const toAnalyticsMember = (node: OrgNode, i: number): AnalyticsMember => {
  const metrics = METRICS.get(node.id);
  const stuck = BLOCKED_DETAIL[node.name];
  const mgmt = MANAGEMENT[node.name];
  const r = rand(i + 300);
  const status: CheckinStatus = metrics?.status ?? 'checked-in';
  const blocked = metrics?.blocked ?? false;

  return {
    id: node.id,
    name: node.name,
    email: emailOf(node.name),
    role: ROLE_LABEL[node.role],
    team: node.cluster,
    teams: node.teams as TeamKey[],
    status,
    blocked,
    blockedForDays: blocked ? stuck?.days : undefined,
    blockedReason: metrics?.reason,
    currentTask: metrics?.work ?? stuck?.task ?? mgmt?.task ?? 'Unassigned',
    tokens: metrics?.tokens ?? mgmt?.tokens ?? 0,
    closure: metrics?.closure ?? mgmt?.closure ?? 0,
    openActionItems: Math.round(r * (blocked ? 11 : 6)),
    lastCheckIn: hoursAgo(staleHours(status, r)),
  };
};

export const ANALYTICS_MEMBERS: AnalyticsMember[] = NODES.map(toAnalyticsMember);

const byId = new Map(ANALYTICS_MEMBERS.map((m) => [m.id, m]));

/** Look up a member by id. Ids are org-wide: the same `f0` / `b3` / `d-prod`
 *  used by @data/orgHierarchy and by the Overview graph's roster, so anything
 *  holding a person's id can link straight to their analytics page. */
export const getAnalyticsMember = (id: string): AnalyticsMember | undefined => byId.get(id);

/** Role order for the filter — most senior first. Only roles actually on the
 *  roster; an option that can never match is worse than no option. */
export const MEMBER_ROLES: MemberRole[] = (
  ['Manager', 'Director', 'Lead', 'Engineer'] as MemberRole[]
).filter((role) => ANALYTICS_MEMBERS.some((m) => m.role === role));
