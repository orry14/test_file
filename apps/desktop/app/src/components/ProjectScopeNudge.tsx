import React, { useCallback, useEffect, useState } from 'react';

// Shown only to a member of MORE THAN ONE org who has recent projects that
// still follow whichever org the device is signed into. Unassigned projects
// keep syncing (default-closed would make new work invisible to managers and
// read as "the product broke") — this chip exists so that stays a choice the
// member made, not a default they never saw. Opens the Projects page.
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
          (p: any) => !map[p.name?.toLowerCase()] && p.lastTs && Date.parse(p.lastTs) >= cutoff,
        ).length;
        setCount(n);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    check();
    // Assigning happens on the in-app Projects page now, so focus alone would
    // leave the count stale — a slow poll keeps it honest without a new event.
    window.addEventListener('focus', check);
    const t = setInterval(check, 60_000);
    return () => {
      window.removeEventListener('focus', check);
      clearInterval(t);
    };
  }, [check]);

  if (!count) return null;

  return (
    <button
      type="button"
      className="tb-connect"
      onClick={onOpen}
      title="You're in more than one organization, and these projects sync to whichever org this device is signed into. Assign each one in Projects so one client's work can never appear in another client's org."
    >
      {count} project{count === 1 ? '' : 's'} unassigned
    </button>
  );
}
