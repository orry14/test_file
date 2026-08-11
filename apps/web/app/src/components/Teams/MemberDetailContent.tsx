import React from 'react';
import { useNavigate } from 'react-router-dom';
import { useShowCost } from '@data/showCost';
import { MemberDetailCard } from '@ropeteam/ui';
import '@ropeteam/ui/styles/member-detail.css';
import type { DrawerMember } from './MemberDrawer';

/**
 * Thin wrapper over @ropeteam/ui's MemberDetailCard — supplies the web-only
 * bits (router navigation to the analytics page, the cost toggle) so the two
 * placements keep their old props: `MemberDrawer` wraps this in a slide-in
 * overlay, the hierarchy drill-down's leaf page renders it inline.
 */
export const MemberDetailContent: React.FC<{
  member: DrawerMember;
  onClose?: () => void;
  /** Open by default everywhere; pass `false` to collapse it behind its toggle. */
  defaultShowUsage?: boolean;
}> = ({ member, onClose, defaultShowUsage = true }) => {
  const showCost = useShowCost();
  const navigate = useNavigate();

  return (
    <MemberDetailCard
      member={member}
      showCost={showCost}
      onClose={onClose}
      defaultShowUsage={defaultShowUsage}
      onOpenAnalytics={() =>
        navigate(`/analytics/${member.id}`, {
          state: { name: member.name, team: member.team },
        })
      }
    />
  );
};

export default MemberDetailContent;
