import React from 'react';
import { TeamFeed as SharedTeamFeed } from '@ropeteam/ui';
import '@ropeteam/ui/styles/feed.css';
import { useShowCost } from '../lib/cost';

// The shared @ropeteam/ui feed — same surface as the web dashboard's Team
// feed. This wrapper just feeds it the synced team snapshot.
const getTranscript = window.tokenAPI?.chatTranscript
  ? async (memberId: string, sessionId: string) => {
      const res = await window.tokenAPI.chatTranscript({ memberId, sessionId }).catch(() => null);
      return res && Array.isArray(res.turns)
        ? { turns: res.turns, omittedTurns: Number(res.omittedTurns) || 0 }
        : null;
    }
  : undefined;

export default function TeamFeed({ team, onOpenMember }: { team?: Record<string, any>; onOpenMember?: (id: string) => void }) {
  const showCost = useShowCost();
  return (
    <SharedTeamFeed
      devices={team || {}}
      showCost={showCost}
      onOpenMember={onOpenMember ? (id: string) => onOpenMember(id) : undefined}
      getTranscript={getTranscript}
      limit={60}
      emptyState={
        <div className="empty">Nothing from your team yet — activity appears here as people work.</div>
      }
    />
  );
}
