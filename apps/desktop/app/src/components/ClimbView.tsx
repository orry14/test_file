import React, { useMemo } from 'react';
import { ClimbSurface, buildClimbSignals, dominantProject } from '@ropeteam/ui';
import '@ropeteam/ui/styles/climb.css';
import { useShowCost } from '../lib/cost';
import mountain from '../assets/mountain.webp';

// The Climb — the shared @ropeteam/ui surface (the web app's rendering) on
// this app's data. App.jsx shapes the synced team snapshot into ClimbMembers;
// this wrapper owns the IPC adapter and the header block.

// Re-exported so App.jsx's member shaping reads the same helper the package
// ropes by, without importing @ropeteam/ui in two places.
export { dominantProject };

export default function ClimbView({
  members = [],
  team = {},
  digest = null,
  loading = false,
  error = null,
  colorFor,
  onSelect,
}: {
  members?: any[];
  team?: Record<string, any>;
  digest?: any;
  loading?: boolean;
  error?: unknown;
  colorFor?: (name: string) => string;
  onSelect?: (m: { id: string }) => void;
}) {
  const showCost = useShowCost();

  const signals = useMemo(() => buildClimbSignals(digest, team), [digest, team]);

  const dataSource = useMemo(
    () => ({
      markInsightHandled: async (args: any) => {
        const res = await window.tokenAPI?.adjustItem?.(args);
        if (!res || res.error) throw new Error(res?.error || 'adjust failed');
        return res;
      },
    }),
    [],
  );

  const header = (
    <div>
      <p className="panel-title">Where the work is happening.</p>
      <p className="panel-sub" style={{ margin: 0 }}>
        {members.length} {members.length === 1 ? 'member' : 'members'} ·{' '}
        {loading ? 'loading…' : error ? 'snapshot unavailable' : 'live'}
      </p>
    </div>
  );

  return (
    <ClimbSurface
      members={members}
      signals={signals}
      dataSource={dataSource}
      colorOf={colorFor}
      mountainSrc={mountain}
      showCost={showCost}
      deviceCount={members.length}
      loading={loading}
      error={!!error}
      header={header}
      emptyText="The wall fills in as your team works — no activity yet."
      onOpenMember={(id: string) => onSelect?.({ id })}
    />
  );
}
