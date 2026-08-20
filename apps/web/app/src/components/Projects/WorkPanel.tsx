import React, { useEffect, useState } from 'react';
import { GitCommit, Loader2, Search } from 'lucide-react';
import { ropeteamApi, type ApiWorkAttribution } from '@services/api';

/**
 * WHO changed WHAT and WHEN — and who owns what — for one project.
 *
 * Two halves, both strictly metadata. The web app has no local clone, so it
 * can never render a diff: commit contents live in members' own checkouts, and
 * the Workbench (or `git show`) is where a change is actually read. What this
 * panel owes the reader is the map — who landed which change when, who is
 * mid-change right now, and who the evidence says owns an area — with the
 * grading rules shown rather than implied.
 */

type Changes = Awaited<ReturnType<typeof ropeteamApi.projectChanges>>;

const day = (iso?: string) => (iso ? iso.slice(0, 10) : '');

export const WorkPanel: React.FC<{ projectKey: string }> = ({ projectKey }) => {
  const [changes, setChanges] = useState<Changes | null>(null);
  const [denied, setDenied] = useState(false);
  const [query, setQuery] = useState('');
  const [result, setResult] = useState<ApiWorkAttribution | 'loading' | null>(null);

  useEffect(() => {
    setChanges(null);
    setDenied(false);
    setResult(null);
    void ropeteamApi
      .projectChanges(projectKey)
      .then(setChanges)
      .catch(() => setDenied(true));
  }, [projectKey]);

  const ask = async () => {
    const q = query.trim();
    if (!q) return;
    setResult('loading');
    try {
      // One box, both questions: a name-shaped query asks about the person,
      // anything else asks about the feature. Asking both costs nothing and
      // the server answers whichever finds evidence.
      setResult(await ropeteamApi.workAttribution(projectKey, { feature: q, member: q }));
    } catch {
      setResult(null);
    }
  };

  if (denied) return null;

  return (
    <section className="mt-4 rounded-2xl border border-white/10 bg-white/[0.02] p-4">
      <h3 className="mb-1 flex items-center gap-2 text-sm font-semibold">
        <GitCommit className="h-4 w-4" /> Work on this project
      </h3>
      <p className="mb-3 n-p3 text-text-muted">
        Commit metadata and change sizes only — the code itself stays in each member’s own
        checkout, and diffs are read there (Workbench or git), never here.
      </p>

      {changes === null ? (
        <p className="text-sm text-text-muted">
          <Loader2 className="mr-1 inline h-3.5 w-3.5 animate-spin" /> Loading changes…
        </p>
      ) : (
        <>
          {changes.inProgress.length > 0 && (
            <ul className="mb-3 flex flex-col gap-1">
              {changes.inProgress.map((w) => (
                <li key={w.memberId} className="text-sm">
                  <span className="rounded-md bg-sky-500/15 px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-sky-300">
                    in progress
                  </span>{' '}
                  <span className="font-medium">{w.memberName}</span>
                  <span className="text-text-muted">
                    {' '}
                    — {w.files} file(s), +{w.added} −{w.removed}, measured {day(w.at)}
                    {w.sessionTitle ? ` · ${w.sessionTitle}` : ''}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {!changes.workDetail && (
            <p className="mb-3 n-p3 text-text-muted">
              In-flight sizes are not collected — the organization has work detail off.
            </p>
          )}
          {changes.commits.length === 0 ? (
            <p className="mb-3 text-sm text-text-muted">No commits recorded yet.</p>
          ) : (
            <ul className="mb-3 flex flex-col gap-1">
              {changes.commits.slice(0, 8).map((c) => (
                <li key={c.sha} className="flex items-baseline gap-2 text-sm">
                  <code className="rounded bg-white/10 px-1 text-[11px]">{c.sha.slice(0, 8)}</code>
                  <span className="font-medium">{c.memberName}</span>
                  <span className="truncate text-text-muted">
                    {c.sessionTitle || 'committed work'} · {day(c.at)}
                    {c.branch ? ` · ${c.branch}` : ''}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </>
      )}

      <div className="mt-2 flex items-center gap-2">
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && void ask()}
          placeholder="Who worked on… (a feature, or a person)"
          className="w-full rounded-xl border border-white/10 bg-white/5 px-3 py-1.5 text-sm outline-none placeholder:text-text-muted"
        />
        <button
          type="button"
          onClick={() => void ask()}
          className="rounded-xl border border-white/10 p-1.5 text-text-muted hover:bg-white/10 hover:text-text-primary"
          aria-label="Ask who worked on this"
        >
          <Search className="h-4 w-4" />
        </button>
      </div>

      {result === 'loading' ? (
        <p className="mt-2 text-sm text-text-muted">
          <Loader2 className="mr-1 inline h-3.5 w-3.5 animate-spin" /> Checking the evidence…
        </p>
      ) : result ? (
        <div className="mt-3 flex flex-col gap-2 text-sm">
          {result.feature &&
            (result.feature.matched ? (
              result.feature.members.map((m) => (
                <div key={m.memberId} className="rounded-xl bg-white/[0.03] px-3 py-2">
                  <span
                    className={
                      m.confidence === 'confirmed'
                        ? 'mr-2 rounded-md bg-emerald-500/15 px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-emerald-300'
                        : 'mr-2 rounded-md bg-amber-500/15 px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-amber-300'
                    }
                    title={
                      m.confidence === 'confirmed'
                        ? 'A commit or a validated decision citation stands behind this.'
                        : 'Session text matches, but nothing committed — a lead, not a fact.'
                    }
                  >
                    {m.confidence}
                  </span>
                  <span className="font-medium">{m.memberName}</span>
                  <span className="text-text-muted">
                    {' '}
                    — {m.basis.committedSessions > 0 && `${m.basis.committedSessions} committed session(s)`}
                    {m.basis.committedSessions > 0 && m.basis.decisionCitations > 0 && ', '}
                    {m.basis.decisionCitations > 0 && `${m.basis.decisionCitations} decision citation(s)`}
                    {m.basis.committedSessions === 0 &&
                      m.basis.decisionCitations === 0 &&
                      `${m.basis.matchedSessions} matched session(s), nothing committed`}
                    ; last active {day(m.lastActiveAt)}
                    {m.inProgress ? ` · mid-change now (+${m.inProgress.added} −${m.inProgress.removed})` : ''}
                  </span>
                  {m.files && m.files.length > 0 && (
                    <div className="mt-1 truncate text-[12px] text-text-muted">
                      {m.files.join(', ')}
                      {m.moreFiles ? ` (+${m.moreFiles} more)` : ''}
                    </div>
                  )}
                </div>
              ))
            ) : (
              <p className="text-text-muted">
                No recorded session, commit or decision matches “{query.trim()}”. Nobody is guessed
                — absence of evidence is the answer.
              </p>
            ))}
          {result.member?.resolution === 'ok' && result.member.work && (
            <div className="rounded-xl bg-white/[0.03] px-3 py-2">
              <span className="font-medium">{result.member.memberName}</span>
              <span className="text-text-muted">
                {' '}
                — {result.member.work.totals.sessions} session(s), {result.member.work.totals.commits}{' '}
                commit(s), active {day(result.member.work.firstActiveAt)} →{' '}
                {day(result.member.work.lastActiveAt)}
                {result.member.work.inProgress
                  ? ` · currently +${result.member.work.inProgress.added} −${result.member.work.inProgress.removed} uncommitted`
                  : ''}
              </span>
            </div>
          )}
          {result.member?.resolution === 'ambiguous' && (
            <p className="text-text-muted">
              More than one person matches: {result.member.candidates?.join(', ')} — use a fuller
              name.
            </p>
          )}
        </div>
      ) : null}
    </section>
  );
};

export default WorkPanel;
