import React, { useEffect, useState } from 'react';
import { TeamFeed as TeamFeedPanel } from '@components/Dashboard';
import { LoadingState } from '@components/Feedback/LoadingState';
import { useAppSelector } from '@store/store';
import { selectCurrentUser } from '@store/slices/userSlice';
import { ropeteamApi, type ApiDevSnapshot } from '@services/api';

/**
 * My feed — your own sessions as one scrolling stream, the same surface the
 * desktop app calls My feed. It's the synced view: private, pre-consent and
 * pre-history-floor sessions never leave the machine, so this can't promise the
 * full local history the desktop shows.
 */
export const MyFeed: React.FC = () => {
  const myId = useAppSelector(selectCurrentUser)?.id;
  const [snapshot, setSnapshot] = useState<ApiDevSnapshot | null>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');

  useEffect(() => {
    if (!myId) return undefined;
    let live = true;
    setStatus('loading');
    ropeteamApi
      .member(myId)
      .then((s) => {
        if (live) {
          setSnapshot(s);
          setStatus('ready');
        }
      })
      .catch(() => {
        if (live) setStatus('error');
      });
    return () => {
      live = false;
    };
  }, [myId]);

  const header = (
    <div className="flex flex-col gap-1">
      <p className="eyebrow">My feed</p>
      <h1 className="h-title text-text-primary">Everything you've been working on.</h1>
      <p className="n-p2 mt-1 text-text-secondary">
        Your sessions, check-ins and blockers as they sync — newest first. This is the synced
        view, not your full local history.
      </p>
    </div>
  );

  if (status === 'loading' || !myId) {
    return (
      <div className="flex flex-col gap-6">
        {header}
        <LoadingState label="Loading your work…" />
      </div>
    );
  }

  const devices: Record<string, ApiDevSnapshot> = snapshot ? { [myId]: snapshot } : {};
  const emptyState = (
    <div className="rounded-2xl border border-dashed border-white/10 bg-white/[0.02] px-6 py-14 text-center">
      {status === 'error' ? (
        <>
          <p className="n-p2 text-text-secondary">Couldn't load your feed</p>
          <p className="mt-1.5 n-p3 text-text-muted">
            We couldn't load this just now — it keeps trying on its own.
          </p>
        </>
      ) : (
        <>
          <p className="n-p2 text-text-secondary">Nothing synced yet</p>
          <p className="mt-1.5 n-p3 text-text-muted">
            Your work appears here once the desktop app syncs a session. Private sessions stay on
            your machine and never show up here.
          </p>
        </>
      )}
    </div>
  );

  return (
    <div className="flex flex-col gap-6">
      {header}
      <TeamFeedPanel devices={devices} memberIds={[myId]} emptyState={emptyState} />
    </div>
  );
};

export default MyFeed;
