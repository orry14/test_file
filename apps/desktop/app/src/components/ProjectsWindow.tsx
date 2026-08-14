import React, { useEffect, useState } from 'react';

// Project → org assignment. The org-periods journal separates orgs by time;
// this is the project-level boundary for concurrent client work. Rows save
// immediately (like enrollment), not through a draft/save flow — each change is
// its own decision and the retraction it triggers should not wait behind
// unrelated edits.
export default function ProjectsWindow() {
  const [projScope, setProjScope] = useState<any>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let dead = false;
    window.tokenAPI.projectSyncList?.()
      .then((r: any) => {
        if (dead) return;
        // The handler resolves { error } rather than rejecting — a failed scan
        // must not read as an honest "no projects yet".
        if (!r || r.error) setFailed(true);
        else setProjScope(r);
      })
      .catch(() => { if (!dead) setFailed(true); });
    return () => { dead = true; };
  }, []);

  const setProjectRule = (project: string, rule: string) => {
    window.tokenAPI.projectSetSync?.({ project, rule })
      .then((r: any) => { if (r?.map) setProjScope((p: any) => ({ ...p, map: r.map })); })
      .catch(() => {});
  };

  const multiOrg = (projScope?.orgs?.length || 0) > 1;
  const projects = projScope?.projects || [];

  return (
    <div className="single-col">
      <header className="win-header">
        <div className="wh-title">
          <h1>Projects</h1>
          <p>Where each project's work is shared</p>
        </div>
      </header>

      <main className="content">
        <div className="settings">
          <div className="card">
            <p className="panel-sub">
              {multiOrg ? (
                <>
                  You're in more than one organization. A project set to an org syncs
                  <b> only</b> there; “Don't sync” keeps it on this machine entirely.
                  Unassigned projects follow whichever org this device is signed into.
                  Changing a row also removes that project's already-synced sessions
                  from any org it no longer belongs to, within a few minutes.
                </>
              ) : (
                <>
                  Every project here syncs to your organization unless you set it to
                  “Don't sync” — which also removes its already-synced sessions within
                  a few minutes.
                </>
              )}
            </p>

            {failed ? (
              <p className="set-note">Couldn't read your projects. Try again in a moment.</p>
            ) : projScope == null ? (
              <p className="set-note">Loading your projects…</p>
            ) : projects.length === 0 ? (
              <p className="set-note">
                No projects yet — they appear here once you've worked in a repo on this machine.
              </p>
            ) : (
              <>
                {projects.slice(0, 60).map((p: any) => (
                  <div key={p.name} className="set-row" style={{ display: 'flex', alignItems: 'center', gap: 10, justifyContent: 'space-between' }}>
                    <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {p.name}{' '}
                      <span className="set-note">
                        ({p.sessions} session{p.sessions === 1 ? '' : 's'}
                        {p.lastTs ? ` · last ${new Date(p.lastTs).toLocaleDateString()}` : ''})
                      </span>
                    </span>
                    <span className="proj-select">
                      <select
                        value={projScope.map?.[p.name.toLowerCase()] || ''}
                        onChange={(e) => setProjectRule(p.name, e.target.value)}
                      >
                        <option value="">
                          {multiOrg ? 'Follows signed-in org' : 'Syncs (default)'}
                        </option>
                        {(projScope.orgs || []).map((o: any) => (
                          <option key={o.orgId} value={o.orgId}>Only {o.name}</option>
                        ))}
                        <option value="off">Don't sync</option>
                      </select>
                    </span>
                  </div>
                ))}
                {projects.length > 60 && (
                  <p className="set-note">Showing the 60 most recent projects.</p>
                )}
              </>
            )}
          </div>
        </div>
      </main>
    </div>
  );
}
