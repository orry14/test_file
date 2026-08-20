import React, { useCallback, useEffect, useState } from 'react';
import type {
  CollabCommit,
  CollabCommitDiff,
  CollabDataSource,
  CollabDecision,
  CollabOverlap,
  CollabPathPerson,
  CollabProjectContext,
  CollabRefCompare,
} from './types.js';
import { DiffViewer, markOverlaps, overlapSet, parseUnifiedDiff } from '../diff/index.js';

/**
 * The Collab context rail — what a project already knows, beside the work.
 *
 * Everything here was previously reachable only by asking Claude. The rail puts
 * it one glance away without spending a model turn, and it is deliberately
 * READ-ONLY: nothing in it writes, grants, or changes state.
 *
 * Presentational by construction. It fetches nothing itself — the host injects
 * a {@link CollabDataSource} — so the desktop drives it over IPC and the web
 * could drive it over HTTP without this file changing. Authorization lives at
 * the server doors those calls already run through; a section that comes back
 * empty renders as unavailable rather than guessing why.
 *
 * Live overlap is passed IN rather than fetched: Workbench already polls it for
 * the collision banner, and a second poller would double the load to say the
 * same thing.
 */

const SECTIONS = ['context', 'decisions', 'people', 'file', 'commits'] as const;
type SectionKey = (typeof SECTIONS)[number];

export interface ContextRailProps {
  /** Canonical project key and display name, from the host. */
  projectName: string;
  source: CollabDataSource;
  /** Live overlaps, already polled by the host. */
  overlaps?: CollabOverlap[];
  /** The file the session is currently touching, if known. */
  currentPath?: string | null;
  collapsed: boolean;
  onToggleCollapsed: () => void;
}

const Chevron: React.FC<{ open: boolean }> = ({ open }) => (
  <span
    aria-hidden="true"
    className={`inline-block transition-transform ${open ? 'rotate-90' : ''}`}
    style={{ fontSize: 10, opacity: 0.55 }}
  >
    ▶
  </span>
);

const Section: React.FC<{
  title: string;
  count?: number | string;
  open: boolean;
  onToggle: () => void;
  children: React.ReactNode;
}> = ({ title, count, open, onToggle, children }) => (
  <div className="border-b border-white/[0.06] last:border-b-0">
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={open}
      className="flex w-full items-center gap-2 px-3 py-2 text-left hover:bg-white/[0.04]"
    >
      <Chevron open={open} />
      <span className="flex-1 text-[11px] font-semibold uppercase tracking-wider opacity-70">
        {title}
      </span>
      {count !== undefined && count !== '' ? (
        <span className="rounded bg-white/10 px-1.5 py-0.5 text-[10px] opacity-70">{count}</span>
      ) : null}
    </button>
    {open ? <div className="px-3 pb-3 text-[12.5px] leading-relaxed">{children}</div> : null}
  </div>
);

const Empty: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <p className="m-0 opacity-55">{children}</p>
);

const shortDate = (iso?: string | null) =>
  iso ? new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : '';

export const ContextRail: React.FC<ContextRailProps> = ({
  projectName,
  source,
  overlaps = [],
  currentPath,
  collapsed,
  onToggleCollapsed,
}) => {
  const [open, setOpen] = useState<Record<SectionKey, boolean>>({
    context: true,
    decisions: false,
    people: false,
    file: true,
    commits: false,
  });
  const toggle = (k: SectionKey) => setOpen((p) => ({ ...p, [k]: !p[k] }));

  const [ctx, setCtx] = useState<CollabProjectContext | null | 'loading' | 'error'>('loading');
  const [decisions, setDecisions] = useState<CollabDecision[] | 'loading' | 'error'>('loading');
  const [people, setPeople] = useState<CollabPathPerson[] | 'loading' | null>(null);
  const [collaborators, setCollaborators] = useState<
    Awaited<ReturnType<CollabDataSource['collaborators']>> | 'loading' | 'error'
  >('loading');
  const [commits, setCommits] = useState<CollabCommit[] | 'loading' | 'error'>('loading');
  const [expandedPrd, setExpandedPrd] = useState(false);
  const [openDecision, setOpenDecision] = useState<string | null>(null);
  const [openCommit, setOpenCommit] = useState<string | null>(null);
  const [diff, setDiff] = useState<CollabCommitDiff | 'loading' | null>(null);

  // One effect per source, all keyed on the project: switching projects resets
  // every section rather than leaving the previous project's answers on screen.
  useEffect(() => {
    if (collapsed) return;
    let dead = false;
    const settle = <T,>(p: Promise<T>, set: (v: T | 'error') => void) => {
      p.then(
        (v) => !dead && set(v),
        () => !dead && set('error'),
      );
    };
    setCtx('loading');
    setDecisions('loading');
    setCollaborators('loading');
    setCommits('loading');
    setExpandedPrd(false);
    setOpenDecision(null);
    setOpenCommit(null);
    setDiff(null);
    settle(source.projectContext(), setCtx as never);
    settle(source.decisions(), setDecisions as never);
    settle(source.collaborators(), setCollaborators as never);
    settle(source.commits(), setCommits as never);
    return () => {
      dead = true;
    };
  }, [source, projectName, collapsed]);

  // The current file changes as Claude works; only this section re-reads.
  useEffect(() => {
    if (collapsed || !currentPath) {
      setPeople(null);
      return;
    }
    let dead = false;
    setPeople('loading');
    source.whoKnows(currentPath).then(
      (v) => !dead && setPeople(v),
      () => !dead && setPeople([]),
    );
    return () => {
      dead = true;
    };
  }, [source, currentPath, collapsed]);

  const inspect = useCallback(
    async (sha: string) => {
      if (openCommit === sha) {
        setOpenCommit(null);
        setDiff(null);
        setCompare(null);
        return;
      }
      setOpenCommit(sha);
      setCompare(null);
      setDiff('loading');
      try {
        // The newest commit we already hold, so the host can answer "is this
        // checkout behind?" from local git. Nothing is fetched to supply it.
        const newest = Array.isArray(commits) && commits.length ? commits[0] : undefined;
        setDiff(
          await source.showCommit(
            sha,
            newest ? { sha: newest.sha, remote: newest.remote } : undefined,
          ),
        );
      } catch {
        setDiff({ ok: false, reason: 'show-failed' });
      }
    },
    [openCommit, source, commits],
  );

  /**
   * The reader's own recently-edited files, taken from the live-overlap data the
   * host already polls. No request is made for this: it is the same array the
   * Overlap section renders, read a second way.
   *
   * It is the files this reader SHARES with a peer, which is a subset of
   * everything they edited — so a file can go unmarked, never wrongly marked.
   */
  /**
   * "What does their commit have that my checkout doesn't?"
   *
   * base = my HEAD, head = their commit, so the diff reads as what THEY add
   * relative to me. Produced entirely by this machine's git; the rail only asks
   * the host to run it and never fetches a diff from anywhere.
   */
  const [compare, setCompare] = useState<CollabRefCompare | 'loading' | null>(null);
  const compareWithMine = useCallback(
    async (sha: string) => {
      if (!source.compareRefs) return;
      setCompare('loading');
      try {
        setCompare(await source.compareRefs('HEAD', sha));
      } catch {
        setCompare({ ok: false, reason: 'diff-failed' });
      }
    },
    [source],
  );

  const myEditedFiles = React.useMemo(
    () => overlapSet((overlaps ?? []).flatMap((o) => o.sharedFiles ?? [])),
    [overlaps],
  );

  if (collapsed) {
    return (
      <button
        type="button"
        onClick={onToggleCollapsed}
        title="Show project context"
        aria-label="Show project context"
        className="flex w-8 shrink-0 flex-col items-center gap-2 border-l border-white/[0.06] py-3 hover:bg-white/[0.04]"
      >
        <span style={{ writingMode: 'vertical-rl', fontSize: 10, letterSpacing: '0.14em' }}
          className="uppercase opacity-60">
          Context
        </span>
        {overlaps.length ? (
          <span className="h-1.5 w-1.5 rounded-full" style={{ background: '#E0A33A' }} />
        ) : null}
      </button>
    );
  }

  const prdSections = ctx && ctx !== 'loading' && ctx !== 'error' ? (ctx.prd?.sections ?? []) : [];
  const shown = expandedPrd ? prdSections : prdSections.slice(0, 1);

  return (
    <aside
      className="flex w-[280px] shrink-0 flex-col overflow-y-auto border-l border-white/[0.06]"
      aria-label="Project context"
    >
      <div className="flex items-center gap-2 px-3 py-2.5">
        <span className="flex-1 truncate text-[12px] font-semibold" title={projectName}>
          {projectName}
        </span>
        <button
          type="button"
          onClick={onToggleCollapsed}
          title="Hide project context"
          aria-label="Hide project context"
          className="rounded px-1.5 py-0.5 text-[13px] opacity-50 hover:bg-white/10 hover:opacity-100"
        >
          ›
        </button>
      </div>

      {/* Live overlap — passed in from the host's existing poller. */}
      {overlaps.length ? (
        <div className="mx-3 mb-2 rounded-lg border px-2.5 py-2 text-[12px]"
          style={{ borderColor: 'rgba(224,163,58,0.35)', background: 'rgba(224,163,58,0.08)' }}>
          {overlaps.map((o) => (
            <div key={o.peerId} className="leading-snug">
              <b>{o.peerName}</b> is also in{' '}
              {o.sharedFiles.slice(0, 2).map((f, i) => {
                // Counts only, and only for THIS file. A file with no entry has
                // no known shape — rendering a zero would claim the peer had
                // changed nothing, which is a different and untrue statement.
                const shape = (o.sharedFileShapes ?? []).find((x) => x.path === f);
                return (
                  <span key={f}>
                    {i > 0 ? ', ' : ''}
                    <code className="break-all">{f}</code>
                    {shape ? (
                      <span className="ml-1 whitespace-nowrap tabular-nums text-[11px]">
                        {shape.added > 0 ? <span className="text-emerald-400">+{shape.added}</span> : null}
                        {shape.added > 0 && shape.removed > 0 ? ' ' : null}
                        {shape.removed > 0 ? <span className="text-rose-400">−{shape.removed}</span> : null}
                        {shape.added === 0 && shape.removed === 0 ? (
                          <span className="opacity-50">no uncommitted change</span>
                        ) : (
                          <span className="opacity-50"> uncommitted</span>
                        )}
                      </span>
                    ) : null}
                  </span>
                );
              })}
              {o.sharedFiles.length > 2 ? ` +${o.sharedFiles.length - 2}` : ''}
              {/* C0 — a HANDOFF, not a messaging feature. Ropeteam names the
                  person and stops: no room, no DM, no free text, and
                  deliberately no email or other contact detail. The org already
                  has a place to talk; this only makes clear that talking is the
                  next step, and who with. */}
              <div className="mt-0.5 text-[11px] opacity-55">
                Ask {o.peerName.split(' ')[0] || 'them'} in your usual channel before
                large changes there.
              </div>
            </div>
          ))}
        </div>
      ) : null}

      <Section title="Project" open={open.context} onToggle={() => toggle('context')}
        count={ctx && ctx !== 'loading' && ctx !== 'error' && ctx.prd ? `rev ${ctx.prd.rev}` : ''}>
        {ctx === 'loading' ? (
          <Empty>Loading…</Empty>
        ) : ctx === 'error' || ctx === null ? (
          <Empty>Project context is not available to you.</Empty>
        ) : !ctx.prd ? (
          <Empty>No spec written yet. Ropeteam writes one once work has synced.</Empty>
        ) : (
          <>
            {ctx.prd.status === 'draft' ? (
              <p className="m-0 mb-1.5 text-[11.5px] opacity-55">
                Draft — AI-written, not human-reviewed.
              </p>
            ) : null}
            {shown.map((s) => (
              <div key={s.key} className="mb-2 last:mb-0">
                <p className="m-0 text-[11px] font-semibold uppercase tracking-wide opacity-55">
                  {s.title}
                </p>
                <p className="m-0 whitespace-pre-wrap">{s.body}</p>
              </div>
            ))}
            {prdSections.length > 1 ? (
              <button type="button" onClick={() => setExpandedPrd((v) => !v)}
                className="mt-1 rounded px-1.5 py-0.5 text-[11.5px] opacity-70 hover:bg-white/10 hover:opacity-100">
                {expandedPrd ? 'Show less' : `Show all ${prdSections.length} sections`}
              </button>
            ) : null}
          </>
        )}
      </Section>

      <Section title="Decisions" open={open.decisions} onToggle={() => toggle('decisions')}
        count={Array.isArray(decisions) ? decisions.length : ''}>
        {decisions === 'loading' ? (
          <Empty>Loading…</Empty>
        ) : decisions === 'error' ? (
          <Empty>Decisions are not available to you.</Empty>
        ) : !decisions.length ? (
          <Empty>No decisions recorded yet.</Empty>
        ) : (
          decisions.slice(0, 8).map((d) => {
            const id = `${d.date}|${d.title}`;
            const isOpen = openDecision === id;
            return (
              <div key={id} className="mb-1.5 last:mb-0">
                <button type="button" onClick={() => setOpenDecision(isOpen ? null : id)}
                  aria-expanded={isOpen}
                  className="w-full rounded px-1 py-0.5 text-left hover:bg-white/[0.05]">
                  <span className="opacity-50">{shortDate(d.date)}</span>{' '}
                  <span>{d.title}</span>
                </button>
                {isOpen ? <p className="m-0 px-1 pt-1 opacity-75">{d.detail}</p> : null}
              </div>
            );
          })
        )}
      </Section>

      <Section title="Collaborators" open={open.people} onToggle={() => toggle('people')}
        count={Array.isArray(collaborators) ? collaborators.length : ''}>
        {collaborators === 'loading' ? (
          <Empty>Loading…</Empty>
        ) : collaborators === 'error' ? (
          <Empty>Not available.</Empty>
        ) : !collaborators.length ? (
          <Empty>Nobody outside the project team.</Empty>
        ) : (
          collaborators.map((c) => (
            <div key={c.memberId} className="flex items-center gap-2 py-0.5">
              <span className="flex-1 truncate">{c.name}</span>
              <span className="rounded px-1.5 py-0.5 text-[10px] uppercase tracking-wide opacity-70"
                style={{ background: c.status === 'active' ? 'rgba(80,200,120,0.15)' : 'rgba(224,163,58,0.15)' }}>
                {c.status}
              </span>
            </div>
          ))
        )}
      </Section>

      <Section title="Who knows this file" open={open.file} onToggle={() => toggle('file')}>
        {!currentPath ? (
          <Empty>Open or edit a file to see who has worked on it.</Empty>
        ) : (
          <>
            <p className="m-0 mb-1 break-all text-[11.5px] opacity-55">{currentPath}</p>
            {people === 'loading' || people === null ? (
              // `null` is "the read has not returned yet", not "there is
              // nothing" — claiming an empty result before asking would be a
              // lie, and it is the state the very first render is in.
              <Empty>Loading…</Empty>
            ) : !people.length ? (
              <Empty>No recorded edits to this file.</Empty>
            ) : (
              people.slice(0, 5).map((p) => (
                <div key={p.name} className="flex items-baseline gap-2 py-0.5">
                  <span className="flex-1 truncate">{p.name}</span>
                  <span className="text-[11.5px] opacity-55">
                    {p.sessionCount} session{p.sessionCount === 1 ? '' : 's'}
                  </span>
                </div>
              ))
            )}
          </>
        )}
      </Section>

      <Section title="Committed changes" open={open.commits} onToggle={() => toggle('commits')}
        count={Array.isArray(commits) ? commits.length : ''}>
        {commits === 'loading' ? (
          <Empty>Loading…</Empty>
        ) : commits === 'error' ? (
          <Empty>Not available.</Empty>
        ) : !commits.length ? (
          <Empty>No commits recorded yet.</Empty>
        ) : (
          commits.slice(0, 8).map((c) => (
            <div key={c.sha} className="mb-1 last:mb-0">
              <button type="button" onClick={() => inspect(c.sha)} aria-expanded={openCommit === c.sha}
                title="Show this commit from your own clone"
                className="flex w-full items-baseline gap-2 rounded px-1 py-0.5 text-left hover:bg-white/[0.05]">
                <code className="text-[11px] opacity-80">{c.sha.slice(0, 7)}</code>
                <span className="flex-1 truncate">{c.memberName}</span>
                {c.branch ? <span className="text-[10.5px] opacity-50">{c.branch}</span> : null}
                <span className="text-[11px] opacity-45">{shortDate(c.at)}</span>
              </button>
              {openCommit === c.sha ? (
                <div className="px-1 pt-1">
                  {diff === 'loading' ? (
                    <Empty>Reading from your local clone…</Empty>
                  ) : diff && diff.ok ? (
                    // Parsed into the shared DiffDocument rather than dumped as
                    // text: same renderer a session patch or a PR diff will use.
                    // The text still comes from THIS machine's clone — the model
                    // says nothing about where a diff was produced.
                    <div className="max-h-72 overflow-auto rounded bg-white/[0.03] p-1.5">
                      <DiffViewer
                        doc={{
                          ...markOverlaps(
                            parseUnifiedDiff(diff.text, {
                              source: 'local-commit',
                              truncated: diff.truncated === true,
                            }),
                            myEditedFiles,
                          ),
                          ...(diff.freshness ? { freshness: diff.freshness } : {}),
                        }}
                      />
                      {source.compareRefs ? (
                        <div className="mt-1.5 border-t border-white/10 pt-1.5">
                          {compare === null ? (
                            <button
                              type="button"
                              onClick={() => compareWithMine(c.sha)}
                              title="Diff this commit against your own checkout, locally"
                              className="rounded px-1 text-[10.5px] opacity-60 hover:bg-white/[0.06] hover:opacity-90">
                              compare with my checkout
                            </button>
                          ) : compare === 'loading' ? (
                            <Empty>Comparing in your local clone…</Empty>
                          ) : compare.ok ? (
                            <DiffViewer
                              doc={{
                                ...markOverlaps(
                                  parseUnifiedDiff(compare.text, {
                                    source: 'branch-compare',
                                    truncated: compare.truncated === true,
                                  }),
                                  myEditedFiles,
                                ),
                                ...(compare.headIsAncestor
                                  ? {
                                      note:
                                        'Your checkout already contains this commit — nothing here ' +
                                        'that you do not have.',
                                    }
                                  : {}),
                              }}
                            />
                          ) : (
                            <Empty>
                              {compare.reason === 'unknown-ref'
                                ? 'Not in your clone yet — pull, or ask them to push.'
                                : compare.reason === 'unrelated'
                                  ? 'No shared history with your checkout.'
                                  : compare.reason === 'no-repo'
                                    ? 'This project has no git clone on this machine.'
                                    : 'Could not compare in your local clone.'}
                            </Empty>
                          )}
                        </div>
                      ) : null}
                    </div>
                  ) : (
                    <Empty>
                      {diff && !diff.ok && diff.reason === 'unknown-sha'
                        ? 'Not in your clone yet — pull, or ask them to push. Ropeteam stores the commit id, never the change.'
                        : diff && !diff.ok && diff.reason === 'no-repo'
                          ? 'No git repository here on this machine.'
                          : 'Git could not read that commit here.'}
                    </Empty>
                  )}
                </div>
              ) : null}
            </div>
          ))
        )}
      </Section>
    </aside>
  );
};
