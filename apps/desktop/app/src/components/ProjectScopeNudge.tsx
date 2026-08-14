import React, { useCallback, useEffect, useState } from 'react';

// Shown only to a member of MORE THAN ONE org who has recent projects that
// still follow whichever org the device is signed into. Unassigned projects
// keep syncing (default-closed would make new work invisible to managers and
// read as "the product broke") — this chip exists so that stays a choice the
// member made, not a default they never saw.
const RECENT_DAYS = 45;

export default function ProjectScopeNudge({ onOpen }: { onOpen?: () => void }) {
  const [count, setCount] = useState(0);

  const check = useCallback(() => {
    if (!window.tokenAPI?.projectSyncList) return;
    window.tokenAPI
      .projectSyncList()
      .then((r: any) => {
        if (!r || !Array.isArray(r.orgs) || r.orgs.length < 2) return setCount(0);
        const map = r.map || {};
        const cutoff = Date.now() - RECENT_DAYS * 86400e3;
        const n = (r.projects || []).filter(
          (p: any) => !map[p.name] && p.lastTs && Date.parse(p.lastTs) >= cutoff,
        ).length;
        setCount(n);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    check();
    // Assigning happens in Settings — coming back is when this changes.
    window.addEventListener('focus', check);
    return () => window.removeEventListener('focus', check);
  }, [check]);

  if (!count) return null;

  return (
    <button
      type="button"
      className="tb-connect"
      onClick={onOpen}
      title="You're in more than one organization, and these projects sync to whichever org this device is signed into. Assign each one in Settings so one client's work can never appear in another client's org."
    >
      {count} project{count === 1 ? '' : 's'} unassigned
    </button>
  );
}
