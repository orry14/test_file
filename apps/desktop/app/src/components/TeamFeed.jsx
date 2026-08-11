import React from 'react';
import { TeamFeed as SharedTeamFeed } from '@ropeteam/ui';
import '@ropeteam/ui/styles/feed.css';
import { useShowCost } from '../lib/cost.js';

// The shared @ropeteam/ui feed — same surface as the web dashboard's Team
// feed. This wrapper just feeds it the synced team snapshot.
export default function TeamFeed({ team, onOpenMember }) {
  const showCost = useShowCost();
  return (
    <SharedTeamFeed
      devices={team || {}}
      showCost={showCost}
      onOpenMember={onOpenMember ? (id) => onOpenMember(id) : undefined}
      limit={60}
      emptyState={
        <div className="empty">Nothing from your team yet — activity appears here as people work.</div>
      }
    />
  );
}
