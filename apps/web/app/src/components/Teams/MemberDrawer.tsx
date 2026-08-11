import React from 'react';
import type { ApiDevSnapshot } from '@services/api';
import { devToMemberDetail } from '@ropeteam/ui';
import type {
  MemberDetail,
  MemberDetailActivityPoint,
  MemberDetailCheckin,
  MemberDetailTask,
  MemberDetailUsageWindow,
} from '@ropeteam/ui';
import { MemberDetailContent } from './MemberDetailContent';

/**
 * Right-side member detail drawer — the "click a name, see their snapshot"
 * view. The card itself now lives in @ropeteam/ui (MemberDetailCard), shared
 * with the desktop app's Overview drill-down; this file keeps the overlay
 * shell plus the DrawerMember aliases so page imports and the demo fixtures
 * don't churn. Same editorial rules as always: status and the work lead,
 * usage sits one click away, dollars only when turned on, no raw prompt text.
 */

export type DrawerTask = MemberDetailTask;
export type DrawerCheckin = MemberDetailCheckin;
export type DrawerActivityPoint = MemberDetailActivityPoint;
export type DrawerUsageWindow = MemberDetailUsageWindow;
export type DrawerMember = MemberDetail;

/** Real Ropeteam snapshot → drawer shape. `teamOverride` lets a caller show
 * the team currently being viewed instead of the snapshot's own role label. */
export const devToDrawerMember = (dev: ApiDevSnapshot, teamOverride?: string): DrawerMember =>
  devToMemberDetail(dev, { team: teamOverride });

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
