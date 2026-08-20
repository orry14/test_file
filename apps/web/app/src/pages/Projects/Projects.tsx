import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { BookOpen, Loader2, Users } from 'lucide-react';
import { projectChannelKeyFor } from '@ropeteam/ui';
import { ropeteamApi } from '@services/api';
import { useToast } from '@components/Feedback/ToastProvider';
import { CollaboratorsPanel } from '@components/Projects/CollaboratorsPanel';
import { WorkPanel } from '@components/Projects/WorkPanel';
import { ProjectAdminPanel } from '@components/Projects/ProjectAdminPanel';
import { PendingInvitations } from '@components/Projects/PendingInvitations';

/**
 * Projects — the signed-in member's own project→org routing, the web twin of the
 * desktop's Projects page. The org-periods journal separates orgs by time; this
 * is the project-level boundary for concurrent client work.
 *
 * The web can't scan the member's disk the way the desktop does, so the list
 * comes from the projects the server has already seen (plus any project that
 * still carries a stored rule, so an "off" can always be undone from here). A
 * change saves immediately — each row is its own decision, and the retraction it
 * triggers should not wait behind an unrelated edit.
 *
 * The web only ever expresses the org it is signed into: a single-org member
 * gets "syncs / don't sync"; a multi-org member also gets "follow signed-in
 * org", and can pin a project to THIS org. Pinning to a different org stays the
 * desktop's job — recording that route here would leak one client's project
 * name into another client's org.
 */

type Rule = 'sync' | 'off' | 'follow';

interface ProjectRow {
  name: string;
  sessions: number;
  lastTs: string | null;
  /** The canonical registry key — what the room/docs link must use. A row may
   *  be stored under an alias; absent when the server holds no project yet. */
  canonicalKey?: string;
}

interface ProjectSync {
  orgId: string;
  orgName: string;
  multiOrg: boolean;
  map: Record<string, 'sync' | 'off'>;
  projects: ProjectRow[];
}

export const Projects: React.FC = () => {
  const toast = useToast();
  const navigate = useNavigate();
  const [data, setData] = useState<ProjectSync | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState<Set<string>>(new Set());
  /** Which project's collaborators panel is open — one at a time, by canonical key. */
  const [openCollab, setOpenCollab] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void ropeteamApi
      .myProjectSync()
      .then((r) => {
        if (!cancelled) setData(r);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const setRule = (name: string, rule: Rule): void => {
    if (!data) return;
    const key = name.toLowerCase();
    const previous = data.map;
    // Optimistic: reflect the choice, then reconcile with the server's map.
    const next: Record<string, 'sync' | 'off'> = { ...data.map };
    if (rule === 'follow') delete next[key];
    else next[key] = rule;
    setData({ ...data, map: next });
    setBusy((b) => new Set(b).add(key));
    void ropeteamApi
      .setProjectSync(name, rule)
      .then((r) => setData((d) => (d ? { ...d, map: r.map } : d)))
      .catch(() => {
        setData((d) => (d ? { ...d, map: previous } : d));
        toast.error('Could not save that');
      })
      .finally(() =>
        setBusy((b) => {
          const nb = new Set(b);
          nb.delete(key);
          return nb;
        }),
      );
  };

  return (
    <div className="flex flex-col gap-6">
      {/* Page header */}
      <div className="flex flex-col gap-1">
        <p className="eyebrow">Projects</p>
        <h1 className="h-title text-text-primary">Where your work is shared.</h1>
        <p className="n-p2 mt-1 text-text-secondary">
          {data?.multiOrg ? (
            <>
              You're in more than one organization. “Don't sync” keeps a project out of{' '}
              <span className="text-text-primary">{data.orgName || 'this org'}</span> — a project
              pinned to another org on your desktop keeps syncing there. Unassigned projects follow
              whichever org your desktop is signed into.
            </>
          ) : (
            <>
              Every project here syncs to your organization unless you set it to “Don't sync”.
            </>
          )}{' '}
          <span className="text-text-muted">
            “Don't sync” takes effect immediately for new work; already-synced sessions are removed
            when your desktop next syncs.
          </span>
        </p>
      </div>

      <PendingInvitations />

      {failed ? (
        <div className="rounded-2xl border border-white/10 bg-white/5 p-6 text-sm text-text-muted">
          Couldn't load your projects. Try again in a moment.
        </div>
      ) : data == null ? (
        <div className="flex items-center gap-2 rounded-2xl border border-white/10 bg-white/5 p-6 text-sm text-text-muted">
          <Loader2 size={15} className="animate-spin" />
          Loading your projects…
        </div>
      ) : data.projects.length === 0 ? (
        <div className="rounded-2xl border border-white/10 bg-white/5 p-6 text-sm text-text-muted">
          No projects yet — they appear here once you've worked in a repo on your machine and it
          syncs.
        </div>
      ) : (
        <div className="glass flex flex-col divide-y divide-white/[0.06] rounded-2xl">
          {data.projects.map((p) => {
            const key = p.name.toLowerCase();
            const docsKey = p.canonicalKey;
            const raw = data.map[key];
            // A single-org member has no "follow vs pin" distinction, so a stored
            // 'sync' reads as the default there rather than a missing option.
            const value = raw === 'off' ? 'off' : data.multiOrg ? raw ?? '' : '';
            return (
              <div key={p.name} className="flex flex-col">
              <div className="flex items-center justify-between gap-4 px-5 py-4">
                <div className="flex min-w-0 flex-col gap-0.5">
                  <p className="truncate text-sm text-text-primary">{p.name}</p>
                  <p className="n-p3 text-text-muted">
                    {p.sessions === 0
                      ? 'No synced sessions'
                      : `${p.sessions} session${p.sessions === 1 ? '' : 's'}`}
                    {p.lastTs ? ` · last ${new Date(p.lastTs).toLocaleDateString()}` : ''}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  {docsKey ? (
                    <button
                      type="button"
                      title="The project's living PRD and decision log"
                      onClick={() =>
                        navigate(
                          `/chat/${encodeURIComponent(
                            projectChannelKeyFor(data.orgId, docsKey),
                          )}?tab=docs`,
                        )
                      }
                      className="flex items-center gap-1.5 rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-sm text-text-secondary hover:text-text-primary"
                    >
                      <BookOpen size={14} />
                      Docs
                    </button>
                  ) : null}
                  {docsKey ? (
                    <button
                      type="button"
                      title="Who else can read this project's context"
                      onClick={() => setOpenCollab(openCollab === docsKey ? null : docsKey)}
                      className="flex items-center gap-1.5 rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-sm text-text-secondary hover:text-text-primary"
                    >
                      <Users size={14} />
                      People
                    </button>
                  ) : null}
                  {busy.has(key) && <Loader2 size={14} className="animate-spin text-text-muted" />}
                  <select
                    value={value}
                    disabled={busy.has(key)}
                    onChange={(e) => {
                      const v = e.target.value;
                      setRule(p.name, v === '' ? 'follow' : (v as Rule));
                    }}
                    className="h-10 rounded-xl border border-white/10 bg-white/5 px-3 text-sm text-text-primary outline-none focus:border-white/25 [&>option]:bg-[#1c1424]"
                  >
                    <option value="">
                      {data.multiOrg ? 'Follows signed-in org' : 'Syncs (default)'}
                    </option>
                    {data.multiOrg && (
                      <option value="sync">Only {data.orgName || 'this org'}</option>
                    )}
                    <option value="off">Don't sync</option>
                  </select>
                </div>
              </div>
              {docsKey && openCollab === docsKey ? (
                <div className="px-5 pb-4">
                  <CollaboratorsPanel projectKey={docsKey} projectName={p.name} />
                  <WorkPanel projectKey={docsKey} />
                  <ProjectAdminPanel projectKey={docsKey} />
                </div>
              ) : null}
              </div>
            );
          })}
        </div>
      )}

      <p className="text-xs text-text-muted">
        Your routing, applied wherever your desktop syncs. Private sessions never sync, whatever a
        project is set to.
      </p>
    </div>
  );
};

export default Projects;
