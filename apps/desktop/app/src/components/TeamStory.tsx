// TeamStory — the shared @ropeteam/ui digest card (the web app's rendering) on
// this app's data. This wrapper owns the IPC adapter and nothing else: one
// cached read (window.tokenAPI.teamDigest), the mark-handled write, and the
// one-pager copy source. A preload with no channel resolves null, which the
// card treats the same as "no digest" — older main processes stay honest.
import React, { useEffect, useMemo, useState } from 'react';
import { projectChannelKeyFor, TeamStoryCard, type TeamStoryDataSource } from '@ropeteam/ui';
import { useShowCost } from '../lib/cost';

export default function TeamStory({ windowLabel, from }: { windowLabel?: string; from?: string }) {
  const showCost = useShowCost();
  // The signed-in org keys the project rooms the Docs buttons open.
  const [orgId, setOrgId] = useState('');
  useEffect(() => {
    let alive = true;
    window.tokenAPI?.syncStatus?.()
      .then((s: any) => {
        if (alive && s?.orgId) setOrgId(s.orgId);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  const dataSource = useMemo<TeamStoryDataSource>(
    () => ({
      getDigest: (query) =>
        Promise.resolve(window.tokenAPI?.teamDigest?.({ from: query.from, window: query.window }))
          .catch(() => null)
          .then((res) => res || null),
      // Resolves the IPC result as-is: null is this API's failure, and the
      // card rolls the row back on a falsy resolve as well as a rejection.
      adjustItem: (args) => Promise.resolve(window.tokenAPI?.adjustItem?.(args)),
      onePager: (query) =>
        Promise.resolve(window.tokenAPI?.onePager?.({ from: query.from, window: query.window }))
          .catch(() => null)
          .then((res) => (res && res.markdown ? res : null)),
    }),
    [],
  );

  if (!window.tokenAPI?.teamDigest) return null;

  return (
    <TeamStoryCard
      dataSource={dataSource}
      windowLabel={windowLabel}
      from={from}
      showCost={showCost}
      onOpenProjectDocs={
        orgId
          ? (project) =>
              window.tokenAPI.openWindow('chat', {
                threadKey: projectChannelKeyFor(orgId, project.trim().toLowerCase()),
                tab: 'docs',
              })
          : undefined
      }
    />
  );
}
