import type { DevSnapshot, SessionSummary, UsageWindow } from '@ropeteam/contracts';
import { belayStatus, displayIdentity, isResolvedBlocker } from '@ropeteam/core';

/**
 * The view model behind the member snapshot card — the web drawer's
 * DrawerMember shape, extended with the sections the desktop app renders
 * from the same snapshot (projects, recent sessions, live crumbs). Every
 * added field is optional and its section is gated on presence, so the
 * web's demo fixtures keep working untouched.
 */

export type MemberPresence = 'active' | 'idle' | 'away';

export interface MemberDetailTask {
  id: string;
  title: string;
  costUsd?: number;
  resolved?: boolean;
}

export interface MemberDetailCheckin {
  type: string;
  text: string;
  /** A blocker superseded by a later, blocker-free check-in session. */
  resolved?: boolean;
}

export interface MemberDetailActivityPoint {
  t: string;
  value: number;
}

export interface MemberDetailUsageWindow {
  cost: number;
  tokens: number;
  prompts: number;
}

/** One line of a live sitting's narration trail. */
export interface MemberDetailCrumb {
  at?: string;
  text: string;
}

export interface MemberDetailSession {
  id: string;
  title: string;
  project?: string;
  startedAt?: string;
  costUsd: number;
  tokens: number;
  cowork?: boolean;
}

export interface MemberDetailShot {
  ts: string;
  caption?: string;
  src: string;
}

export interface MemberDetail {
  id: string;
  name: string;
  avatarUrl?: string;
  team?: string;
  presence?: MemberPresence;
  lastActivity?: string | null;
  climbStage?: string;
  blocked?: boolean;
  blockedReason?: string;
  needsInput?: boolean;
  /** What they're on right now — the repo is optional, project isn't always known either. */
  currentProject?: string;
  repository?: string;
  liveTrail?: MemberDetailCrumb[];
  summary?: string;
  /** Latest build screenshot — presigned URL or inline bytes, never a local path. */
  shot?: MemberDetailShot;
  tasks: MemberDetailTask[];
  activity?: MemberDetailActivityPoint[];
  checkins: MemberDetailCheckin[];
  usage?: {
    today: MemberDetailUsageWindow;
    yesterday: MemberDetailUsageWindow;
    week: MemberDetailUsageWindow;
    month: MemberDetailUsageWindow;
  };
  /** Distinct projects across their synced sessions. Absent = section hidden. */
  projects?: string[];
  /** Recent synced sessions, newest slice. Absent = section hidden. */
  sessions?: MemberDetailSession[];
}

/** The snapshot as either app hands it over — `updatedAt`/`team` are the
 *  desktop shaper's aliases and may be absent. */
export type MemberDetailDev = DevSnapshot & { updatedAt?: string | null; team?: string };

const winOf = (w?: UsageWindow): MemberDetailUsageWindow => ({
  cost: w?.cost ?? 0,
  tokens: w?.tokens ?? 0,
  prompts: w?.prompts ?? 0,
});

const sessionTokens = (s: SessionSummary): number => {
  const t = (s as { tokens?: number | { total?: number } }).tokens;
  return typeof t === 'number' ? t : (t?.total ?? 0);
};

// The contract says string[]; the desktop's shaped snapshot carries
// {at, text} objects. Accept both, drop anything else.
const crumbsOf = (trail: unknown): MemberDetailCrumb[] | undefined => {
  if (!Array.isArray(trail) || trail.length === 0) return undefined;
  const out: MemberDetailCrumb[] = [];
  for (const c of trail) {
    if (typeof c === 'string') out.push({ text: c });
    else if (c && typeof (c as { text?: unknown }).text === 'string')
      out.push({ at: (c as { at?: string }).at, text: (c as { text: string }).text });
  }
  return out.length ? out : undefined;
};

/**
 * Real snapshot → card model, the one derivation both apps share. `team`
 * lets a caller show the team currently being viewed instead of the
 * snapshot's role label.
 */
export const devToMemberDetail = (dev: MemberDetailDev, opts?: { team?: string }): MemberDetail => {
  const presence: MemberPresence =
    dev.status === 'active' || dev.status === 'idle' ? dev.status : 'away';
  // A stale live sitting (their app stopped syncing mid-session) must not
  // read as "working on X" long after they've stopped — same guard as the wall card.
  const live = presence === 'away' ? null : dev.live;
  const sessions = dev.sessions ?? [];
  const primary = sessions.find((s) => s.description) ?? sessions[0];
  const checkins = dev.checkins ?? [];
  const { blocked, reason } = belayStatus(dev);
  const shot = dev.lastShot;
  const path = shot ? (shot as { path?: string }).path : undefined;
  const shotSrc = shot ? (shot.url ?? shot.dataUrl ?? (path ? 'file://' + path : undefined)) : undefined;
  const W = dev.windows;
  return {
    id: dev.id,
    name: displayIdentity(dev).name,
    avatarUrl: dev.avatarDataUrl,
    team: opts?.team ?? dev.team ?? dev.role,
    presence,
    lastActivity: dev.lastActivity ?? dev.updatedAt ?? null,
    climbStage: dev.signals?.climbStage,
    blocked,
    blockedReason: reason,
    currentProject: live?.project ?? primary?.project,
    liveTrail: crumbsOf(live?.trail),
    summary: live?.text || primary?.description || checkins[0]?.text,
    shot: shot && shotSrc ? { ts: shot.ts, caption: shot.caption, src: shotSrc } : undefined,
    tasks: sessions
      .flatMap((s, si) =>
        (s.subTasks ?? []).map((t, ti) => ({
          id: `${s.sessionId}-${si}-${ti}`,
          title: t.summary,
          costUsd: t.costUsd,
          resolved: t.resolved,
        })),
      )
      .slice(0, 8),
    activity: (dev.trail ?? []).map((p) => ({ t: p.t, value: p.tok })),
    checkins: checkins.map((c) => ({
      type: c.type,
      text: c.text,
      resolved: isResolvedBlocker(dev, c),
    })),
    usage: W
      ? {
          today: winOf(W.today),
          yesterday: winOf(W.yesterday),
          week: winOf(W.week),
          month: winOf(W.month),
        }
      : undefined,
    projects: [...new Set(sessions.map((s) => s.project).filter((p): p is string => !!p))],
    sessions: sessions.slice(0, 5).map((s) => ({
      id: s.sessionId,
      title: s.title || 'Session',
      project: s.project,
      startedAt: s.startedAt,
      costUsd: s.costUsd ?? (s as { cost?: number }).cost ?? 0,
      tokens: sessionTokens(s),
      cowork: (s as { source?: string }).source === 'cowork',
    })),
  };
};
