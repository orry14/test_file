import React from 'react';
import type { ApiDevSnapshot } from '@services/api';
import { belayStatus, isResolvedBlocker } from '@data/ropeteamDerive';
import { MemberDetailContent } from './MemberDetailContent';

/**
 * Right-side member detail drawer — the "click a name, see their snapshot"
 * view Ropeteam's own app has. Deliberately leads with status and the work
 * (climb stage, blocked reason, tasks) rather than raw activity counts: once
 * a number is visible to a manager it becomes a target (Goodhart's Law), so
 * usage sits one click away, not the headline, and dollars only appear at all
 * when the reader has turned them on. No raw prompt text — ever; the one image
 * is the latest build screenshot, same as the desktop's member card.
 */

export interface DrawerTask {
  id: string;
  title: string;
  costUsd?: number;
  resolved?: boolean;
}

export interface DrawerCheckin {
  type: string;
  text: string;
  /** A blocker superseded by a later, blocker-free check-in session — see
   *  `isResolvedBlocker` in ropeteamDerive.ts. Undefined for other types. */
  resolved?: boolean;
}

export interface DrawerActivityPoint {
  t: string;
  value: number;
}

export interface DrawerUsageWindow {
  cost: number;
  tokens: number;
  prompts: number;
}

export interface DrawerMember {
  id: string;
  name: string;
  avatarUrl?: string;
  team?: string;
  presence?: 'active' | 'idle' | 'away';
  lastActivity?: string | null;
  climbStage?: string;
  blocked?: boolean;
  blockedReason?: string;
  needsInput?: boolean;
  /** What they're on right now — the repo is optional, project isn't always known either. */
  currentProject?: string;
  repository?: string;
  summary?: string;
  /** Latest build screenshot — presigned URL or inline bytes, never a local path. */
  shot?: { ts: string; caption?: string; src: string };
  tasks: DrawerTask[];
  activity?: DrawerActivityPoint[];
  checkins: DrawerCheckin[];
  usage?: {
    today: DrawerUsageWindow;
    yesterday: DrawerUsageWindow;
    week: DrawerUsageWindow;
    month: DrawerUsageWindow;
  };
}

/** Real Ropeteam snapshot → drawer shape. `teamOverride` lets a caller show
 * the team currently being viewed instead of the snapshot's own role label. */
export const devToDrawerMember = (dev: ApiDevSnapshot, teamOverride?: string): DrawerMember => {
  const primarySession = dev.sessions.find((s) => s.description) ?? dev.sessions[0];
  const { blocked, reason } = belayStatus(dev);
  return {
    id: dev.id,
    name: dev.name,
    avatarUrl: dev.avatarDataUrl,
    team: teamOverride ?? dev.role,
    presence: dev.status,
    lastActivity: dev.lastActivity,
    climbStage: dev.signals?.climbStage,
    blocked,
    blockedReason: reason,
    currentProject: dev.live?.project ?? primarySession?.project,
    summary: dev.live?.text ?? primarySession?.description,
    shot:
      dev.lastShot && (dev.lastShot.url || dev.lastShot.dataUrl)
        ? {
            ts: dev.lastShot.ts,
            caption: dev.lastShot.caption,
            src: dev.lastShot.url ?? dev.lastShot.dataUrl!,
          }
        : undefined,
    tasks: dev.sessions
      .flatMap((s, si) =>
        (s.subTasks ?? []).map((t, ti) => ({
          id: `${s.sessionId}-${si}-${ti}`,
          title: t.summary,
          costUsd: t.costUsd,
          resolved: t.resolved,
        })),
      )
      .slice(0, 8),
    activity: dev.trail.map((p) => ({ t: p.t, value: p.tok })),
    checkins: dev.checkins.map((c) => ({
      type: c.type,
      text: c.text,
      resolved: isResolvedBlocker(dev, c),
    })),
    usage: {
      today: dev.windows.today,
      yesterday: dev.windows.yesterday,
      week: dev.windows.week,
      month: dev.windows.month,
    },
  };
};

export const MemberDrawer: React.FC<{ member: DrawerMember | null; onClose: () => void }> = ({
  member,
  onClose,
}) => {
  if (!member) return null;

  return (
    <div className="fixed inset-0 z-50" role="presentation">
      <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={onClose} />
      <div
        className="absolute inset-y-0 right-0 flex w-full max-w-[420px] flex-col overflow-y-auto border-l border-white/10 bg-card-elevated p-5 shadow-[0_24px_60px_rgba(0,0,0,0.55)] md:p-6"
        role="dialog"
        aria-modal="true"
        aria-label={`${member.name} detail`}
      >
        <MemberDetailContent member={member} onClose={onClose} />
      </div>
    </div>
  );
};

export default MemberDrawer;
