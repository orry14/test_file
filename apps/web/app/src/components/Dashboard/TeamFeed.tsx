import React from 'react';
import { useNavigate } from 'react-router-dom';
import { TeamFeed as SharedTeamFeed } from '@ropeteam/ui';
import '@ropeteam/ui/styles/feed.css';
import { useShowCost } from '@data/showCost';
import { ropeteamApi, type ApiDevSnapshot } from '@services/api';

// The shared @ropeteam/ui feed; this wrapper just wires navigation and the
// reader's cost setting.
export const TeamFeed: React.FC<{
  devices: Record<string, ApiDevSnapshot>;
  memberIds?: string[];
  limit?: number;
  emptyState?: React.ReactNode;
}> = ({ devices, memberIds, limit, emptyState }) => {
  const navigate = useNavigate();
  const showCost = useShowCost();
  return (
    <SharedTeamFeed
      devices={devices}
      memberIds={memberIds}
      limit={limit}
      emptyState={emptyState}
      showCost={showCost}
      getTranscript={(memberId, sessionId) =>
        ropeteamApi
          .transcript(memberId, sessionId)
          .then((r) =>
            r && Array.isArray(r.turns)
              ? { turns: r.turns, omittedTurns: Number(r.omittedTurns) || 0 }
              : null,
          )
      }
      onOpenMember={(id, name) => navigate(`/analytics/${id}`, { state: { name } })}
    />
  );
};

export default TeamFeed;
