import React, { useMemo } from 'react';
import type { OrgNode } from '@data/orgHierarchy';
import { nodeToDrawerMember } from './nodeToDrawerMember';
import { MemberDetailContent } from '@components/Teams/MemberDetailContent';
import type { ApiDevSnapshot } from '@services/api';

/**
 * A manager's own work, shown above their team — managing a subtree doesn't
 * mean you stop doing work yourself. Same content as the leaf page's card
 * and MemberDrawer, just labeled to read as "you" rather than "the team".
 *
 * `isReal`/`dev` come from the caller's `useOrgSource()` — passed down rather
 * than re-read here, so drilling into a person doesn't refetch the roster and
 * the Ropeteam snapshot on every card.
 */
export const PersonalSnapshotCard: React.FC<{
  node: OrgNode;
  isReal?: boolean;
  dev?: ApiDevSnapshot;
}> = ({ node, isReal, dev }) => {
  const member = useMemo(() => nodeToDrawerMember(node, { isReal, dev }), [node, isReal, dev]);

  return (
    <div className="flex flex-col gap-5 rounded-2xl border border-white/10 bg-white/[0.04] p-5 md:p-6">
      <p className="eyebrow">Personal snapshot</p>
      <MemberDetailContent member={member} defaultShowUsage />
    </div>
  );
};

export default PersonalSnapshotCard;
