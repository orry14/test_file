import React, { useCallback, useEffect, useState } from 'react';
import { Clock, Compass, Users } from 'lucide-react';
import ProjectPeople, { PendingInvitations } from './ProjectPeople';
import * as CF from '../lib/collab-format.cjs';

// Project → org assignment. The org-periods journal separates orgs by time;
// this is the project-level boundary for concurrent client work. Rows save
// immediately (like enrollment), not through a draft/save flow — each change is
// its own decision and the retraction it triggers should not wait behind
// unrelated edits.
export default function ProjectsWindow() {
  const [projScope, setProjScope] = useState<any>(null);
  const [failed, setFailed] = useState(false);
  const [orgId, setOrgId] = useState('');
  const [myId, setMyId] = useState<string | null>(null);
  /** Owner/admin — gates the per-project settings card (server enforces too). */
  const [isStaff, setIsStaff] = useState(false);
  /** Which project's People panel is open — one at a time, by project name. */
  const [openPeople, setOpenPeople] = useState<string | null>(null);
  /** A short line under the Discover list after a request is sent. */
  const [discNote, setDiscNote] = useState<string | null>(null);

  // Re-fetchable: accepting an invitation makes a new project readable, and the
  // banner calls this so the row appears without a reload of the whole window.
  const reloadProjects = useCallback(() => {
    window.tokenAPI.projectSyncList?.()
      .then((r: any) => {
        // The handler resolves { error } rather than rejecting — a failed scan
        // must not read as an honest "no projects yet".
        if (!r || r.error) setFailed(true);
        else {
          setFailed(false);
          setProjScope(r);
        }
      })
      .catch(() => setFailed(true));
  }, []);

  useEffect(() => {
    let dead = false;
    reloadProjects();
    // The signed-in org keys the project rooms the Docs buttons open; the member
    // id lets the People panel mark the reader's own row (and offer "leave").
    window.tokenAPI.syncStatus?.()
      .then((s: any) => {
        if (dead) return;
        if (s?.orgId) setOrgId(s.orgId);
        if (s?.memberId) setMyId(s.memberId);
      })
      .catch(() => {});
    // Role drives ONLY whether the settings card renders; the server refuses a
    // non-staff write regardless, so this is a convenience gate, not the boundary.
    window.tokenAPI.syncMyRole?.()
      .then((r: any) => { if (!dead && r) setIsStaff(r.isAdmin === true); })
      .catch(() => {});
    return () => { dead = true; };
  }, [reloadProjects]);

  const openDocs = (project: string) => {
    // Project names are manifest-derived, so the lowercased name is the
    // canonical room key for anything synced under it.
    const key = `channel:project:${orgId}:${project.trim().toLowerCase()}`;
    window.tokenAPI.openWindow('chat', { threadKey: key, tab: 'docs' });
  };

  const setProjectRule = (project: string, rule: string) => {
    window.tokenAPI.projectSetSync?.({ project, rule })
      .then((r: any) => { if (r?.map) setProjScope((p: any) => ({ ...p, map: r.map })); })
      .catch(() => {});
  };

  // Ask a discoverable project for access. Writes a `requested` grant server-side
  // (which opens nothing); on success we reload so the row flips to "Waiting for
  // approval". The server refuses a revoked re-request — the UI never offers one.
  const requestAccess = (projectKey: string, name: string) => {
    setDiscNote(null);
    window.tokenAPI.peopleRequest?.({ projectKey })
      .then((r: any) => {
        if (!r || r.error) {
          setDiscNote(r?.error || 'Could not send the request.');
          return;
        }
        setDiscNote(`Requested access to ${name}. You’ll get in as soon as an owner approves.`);
        reloadProjects();
      })
      .catch(() => setDiscNote('Could not send the request.'));
  };

  const multiOrg = (projScope?.orgs?.length || 0) > 1;
  const projects = projScope?.projects || [];
  const discoverable = projScope?.discoverable || [];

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
          {/* Invitations you can accept/decline right here — no web visit. */}
          <PendingInvitations onAccepted={reloadProjects} />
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
                {projects.slice(0, 60).map((p: any) => {
                  // The canonical key the server resolves collaboration by. Local
                  // rows carry only a name (which resolves through the registry);
                  // a readable server-only row (an accepted invite) carries its key.
                  const pkey = p.canonicalKey || p.name;
                  // A project the server can answer collaboration for: one with
                  // synced sessions, OR one it says this member may READ (an
                  // accepted invitation, founder, or staff access).
                  const hasServerPresence = !!orgId && (p.sessions > 0 || p.readable === true);
                  // Readable but never worked on locally — there is nothing to
                  // route, so the sync control is meaningless and hidden.
                  const readableOnly = p.readable === true && !(p.sessions > 0);
                  const open = openPeople === p.name;
                  return (
                  <div key={p.name} style={{ display: 'flex', flexDirection: 'column' }}>
                  <div className="set-row" style={{ display: 'flex', alignItems: 'center', gap: 10, justifyContent: 'space-between' }}>
                    <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {p.name}{' '}
                      <span className="set-note">
                        {readableOnly ? (
                          'shared with you'
                        ) : (
                          <>
                            ({p.sessions} session{p.sessions === 1 ? '' : 's'}
                            {p.lastTs ? ` · last ${new Date(p.lastTs).toLocaleDateString()}` : ''})
                          </>
                        )}
                      </span>
                    </span>
                    <span className="proj-select" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      {hasServerPresence ? (
                        <button
                          type="button"
                          className="diag-btn"
                          style={{ padding: '5px 12px', fontSize: 12 }}
                          title="The project's living PRD and decision log"
                          onClick={() => openDocs(pkey)}
                        >
                          Docs
                        </button>
                      ) : null}
                      {hasServerPresence ? (
                        <button
                          type="button"
                          className="diag-btn"
                          style={{ padding: '5px 12px', fontSize: 12, display: 'inline-flex', alignItems: 'center', gap: 6 }}
                          title="Who else can read this project's context"
                          onClick={() => setOpenPeople(open ? null : p.name)}
                        >
                          <Users size={13} /> People
                        </button>
                      ) : null}
                      {readableOnly ? null : (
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
                      )}
                    </span>
                  </div>
                  {open ? (
                    <div style={{ padding: '4px 0 14px' }}>
                      <ProjectPeople projectKey={pkey} projectName={p.name} myId={myId} isStaff={isStaff} />
                    </div>
                  ) : null}
                  </div>
                  );
                })}
                {projects.length > 60 && (
                  <p className="set-note">Showing the 60 most recent projects.</p>
                )}
              </>
            )}
          </div>

          {/* Discover — projects you may ASK to join. Name + size only; no
              contents travel until an owner approves. State per project drives
              the control, and the server enforces the request policy regardless. */}
          {discoverable.length > 0 ? (
            <div className="card" style={{ marginTop: 14 }}>
              <p className="panel-sub" style={{ display: 'flex', alignItems: 'center', gap: 7, margin: '0 0 4px' }}>
                <Compass size={14} /> <strong style={{ color: 'var(--text)' }}>Discover projects</strong>
              </p>
              <p className="set-note" style={{ margin: '0 0 12px' }}>
                Projects in your organization you can ask to collaborate on. You see the name and team
                size only — never the contents — until an owner approves your request.
              </p>
              {discoverable.slice(0, 60).map((d: any) => {
                const key = d.key || d.name;
                const state = CF.accessState(d.accessStatus);
                return (
                  <div
                    key={key}
                    className="set-row"
                    style={{ display: 'flex', alignItems: 'center', gap: 10, justifyContent: 'space-between' }}
                  >
                    <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {d.name}{' '}
                      <span className="set-note">
                        ({d.memberCount} member{d.memberCount === 1 ? '' : 's'})
                      </span>
                    </span>
                    <span style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
                      {state === 'pending' ? (
                        <span className="set-note" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                          <Clock size={13} /> Waiting for approval
                        </span>
                      ) : state === 'revoked' ? (
                        <span className="set-note">Access revoked</span>
                      ) : CF.canRequestAccess(state) ? (
                        <button
                          type="button"
                          className="diag-btn"
                          style={{ padding: '5px 14px', fontSize: 12 }}
                          onClick={() => requestAccess(key, d.name)}
                        >
                          {state === 'declined' ? 'Request again' : 'Request to collaborate'}
                        </button>
                      ) : null}
                    </span>
                  </div>
                );
              })}
              {discNote ? (
                <p className="set-note" style={{ marginTop: 10, color: 'var(--accent-text)' }}>{discNote}</p>
              ) : null}
            </div>
          ) : null}
        </div>
      </main>
    </div>
  );
}
