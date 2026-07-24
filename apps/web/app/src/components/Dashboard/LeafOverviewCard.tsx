import React, { useMemo } from 'react';
import { CornerUpRight } from 'lucide-react';
import type { OrgNode } from '@data/orgHierarchy';
import { nodeToDrawerMember } from './nodeToDrawerMember';
import { MemberDetailContent } from '@components/Teams/MemberDetailContent';
import type { ApiDevSnapshot } from '@services/api';

/**
 * Fallback for the bottom of the org — someone with no direct reports has
 * nothing to put in a bar graph or a reports list, so their drilled-in page
 * shows the same personal snapshot as MemberDrawer, just inline instead of
 * an overlay: landing here already *is* the destination, so there's no
 * backdrop or close button.
 */
export const LeafOverviewCard: React.FC<{
  node: OrgNode;
  managerName?: string;
  isReal?: boolean;
  dev?: ApiDevSnapshot;
}> = ({ node, managerName, isReal, dev }) => {
  const member = useMemo(() => nodeToDrawerMember(node, { isReal, dev }), [node, isReal, dev]);

  return (
    <div className="flex flex-col gap-5 rounded-2xl border border-white/10 bg-white/[0.04] p-5 md:p-6">
      <MemberDetailContent member={member} defaultShowUsage />

      {managerName && (
        <div className="flex items-center justify-between rounded-xl border border-white/10 bg-white/[0.03] px-4 py-3">
          <span className="flex items-center gap-1.5 n-label-regular text-text-muted">
            <CornerUpRight size={13} /> Reports to
          </span>
          <span className="n-p3-medium text-text-primary">{managerName}</span>
        </div>
      )}

      <p className="n-label-regular text-text-muted">No direct reports — this is an individual view.</p>
    </div>
  );
};

export default LeafOverviewCard;
