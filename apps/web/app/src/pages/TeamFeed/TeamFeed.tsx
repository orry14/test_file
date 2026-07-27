import React from 'react';
import { TeamFeed as TeamFeedPanel } from '@components/Dashboard';
import { useOrgSource } from '@data/orgSource';
import { LoadingState } from '@components/Feedback/LoadingState';

/**
 * Team feed — the day's activity as one scrolling stream. This used to be a
 * section on Overview; it's a daily habit surface, so it gets its own
 * destination and its own slot in the rail.
 *
 * No member scoping here (Overview's copy was scoped to the drilled-into
 * subtree): this page has no node in hand, so it shows every enrolled device
 * `useOrgSource` returns, which is already scoped to the caller server-side.
 */
export const TeamFeed: React.FC = () => {
  const org = useOrgSource();

  const header = (
    <div className="flex flex-col gap-1">
      <p className="eyebrow">Team feed</p>
      <h1 className="h-title text-text-primary">What the team's been up to.</h1>
      <p className="n-p2 mt-1 text-text-secondary">
        Every session, check-in and blocker as it lands — newest first.
      </p>
    </div>
  );

  if (org.loading) {
    return (
      <div className="flex flex-col gap-6">
        {header}
        <LoadingState label="Loading the team…" />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      {header}
      <TeamFeedPanel devices={org.devices} />
    </div>
  );
};

export default TeamFeed;
