/**
 * Workbench — Claude Code, in the app.
 *
 * It is the member's own `claude` binary on their own subscription, running in
 * a real project directory, so a session here is indistinguishable from one
 * started in a terminal: the transcript lands in ~/.claude/projects and the
 * work reports itself through the pipeline that already exists.
 *
 * IPC contract (electron/workbench*.cjs via preload):
 *   workbenchProjects()                  -> [{ path, name, lastAt }]
 *   workbenchSessions({ cwd })           -> [{ id, title, lastTs, prompts, cost }]
 *   workbenchTranscript({ sessionId })   -> { turns } | { error }
 *   workbenchPickPaths({ cwd })          -> ['src/foo.ts', …]
 *   workbenchStart({ prompt, cwd, resume }) -> { runId } | { error }
 *   workbenchStop(runId) · workbenchActive() · onWorkbenchEvent(cb)
 *   onWorkbenchSessionsUpdated(cb)
 *
 * Sessions and their titles come from the scan the app already runs — the same
 * history `claude --resume` offers, which is why nothing needed inventing here.
 *
 * Usage: <Workbench initialArg={nav.arg} />
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Square,
  FolderGit2,
  Wrench,
  KeyRound,
  Plus,
  Paperclip,
  ArrowUp,
  ChevronRight,
  ChevronDown,
  Search,
  Pencil,
  FileText,
  X,
  ShieldQuestion,
} from 'lucide-react';
import { ContextRail } from '@ropeteam/ui';
import Md from '../lib/md';

/** Sessions shown per project group; the search filters BEFORE this cap. */
const SESSION_LIMIT = 40;

/**
 * How the CLI's own option values read to a person. Main serves the ACCEPTED
 * values (straight from the runner's allowlist) and these only supply wording —
 * an unknown value still renders, so a CLI that grows a mode is not hidden.
 */
const MODE_LABEL = {
  acceptEdits: 'Accepts edits',
  auto: 'Auto',
  bypassPermissions: 'Bypass permissions',
  manual: 'Ask every time',
  dontAsk: "Don't ask",
  plan: 'Plan only',
};
const MODE_HELP = {
  acceptEdits: 'Edits files in this project without asking. Other tools still follow your rules.',
  auto: 'Claude decides what it can run on its own.',
  bypassPermissions: 'Every permission check is skipped, including commands that change your machine.',
  manual: 'Asks before each tool. A run here has no way to answer, so it will stall.',
  dontAsk: 'Never asks — anything it may not do is refused instead.',
  plan: 'Writes a plan and changes nothing.',
};
const EFFORT_LABEL = {
  low: 'Low effort',
  medium: 'Medium effort',
  high: 'High effort',
  xhigh: 'Extra high effort',
  max: 'Max effort',
};
/** A live turn's text stops growing here — same order as history's cap. */
const MAX_LIVE_TEXT = 40000;

function when(iso?: string) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const now = new Date();
  const mins = Math.round(((now as any) - (d as any)) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  if (d.toDateString() === now.toDateString()) return `${Math.round(mins / 60)}h ago`;
  const yest = new Date(now);
  yest.setDate(now.getDate() - 1);
  if (d.toDateString() === yest.toDateString()) return 'yesterday';
  return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

/**
 * A tool call: verb, target, and — when we have them — its result and any
 * subagent conversation, collapsed. Nothing is hidden, it is folded, which is
 * the difference between losing information and keeping it readable.
 */
function ToolLine({ tool }: { tool: any }) {
  const [open, setOpen] = useState(false);
  const hasResult = Boolean(tool.result && tool.result.text);
  const subTurns = tool.subTurns || [];
  const expandable = hasResult || subTurns.length > 0;
  const Chevron = open ? ChevronDown : ChevronRight;

  return (
    <div className="wb-toolwrap">
      <button
        type="button"
        className={`wb-tool${expandable ? ' can' : ''}${tool.result?.isError ? ' bad' : ''}`}
        onClick={() => expandable && setOpen((v) => !v)}
        disabled={!expandable}
        aria-label={`${tool.name}${tool.target ? ` ${tool.target}` : ''}`}
      >
        {expandable ? <Chevron size={12} strokeWidth={2} /> : <Wrench size={12} strokeWidth={2} />}
        <span className="wb-tool-name">{tool.name}</span>
        {tool.target ? (
          <span className="wb-tool-target">{String(tool.target).slice(0, 140)}</span>
        ) : null}
        {subTurns.length ? (
          <span className="wb-tool-badge">
            {subTurns.length} agent {subTurns.length === 1 ? 'turn' : 'turns'}
          </span>
        ) : null}
        {tool.result?.isError ? <span className="wb-tool-badge bad">error</span> : null}
      </button>

      {open && subTurns.length ? (
        <div className="wb-subagent">
          {subTurns.map((t: any, i: number) => (
            <div key={i} className="wb-subturn">
              <Md text={t.text} />
            </div>
          ))}
        </div>
      ) : null}
      {open && hasResult ? <pre className="wb-toolresult">{tool.result.text}</pre> : null}
    </div>
  );
}

/** One turn — the member's prompt, or Claude's reply with its tool calls. */
function Turn({ turn }: { turn: any }) {
  const [showThinking, setShowThinking] = useState(false);

  // A slash command is something the member RAN, not something they said. It
  // reads as a terminal line, with its own output folded underneath.
  if (turn.role === 'command') {
    return (
      <div className="wb-cmd">
        <span className="wb-cmd-name">{turn.name}</span>
        {turn.args ? <span className="wb-cmd-args">{turn.args}</span> : null}
        {turn.output ? (
          <span className={`wb-cmd-out${turn.isError ? ' bad' : ''}`}>{turn.output}</span>
        ) : null}
      </div>
    );
  }
  if (turn.role === 'commandOutput') {
    return <div className={`wb-cmd-solo${turn.isError ? ' bad' : ''}`}>{turn.text}</div>;
  }
  if (turn.role === 'note') {
    return <div className="wb-cmd-solo">{turn.text}</div>;
  }

  if (turn.role === 'user') {
    // The member's own words get a card of their own. A bare caret was too
    // quiet next to pages of assistant prose — you could not tell at a glance
    // who was speaking, which is the one thing a transcript has to make obvious.
    return (
      <div className="wb-turn user">
        <div className="wb-you">You</div>
        <div className="wb-userbox">{turn.text}</div>
      </div>
    );
  }
  return (
    <div className="wb-turn assistant">
      {turn.thinking ? (
        <button
          type="button"
          className="wb-think-toggle"
          onClick={() => setShowThinking((v) => !v)}
        >
          {showThinking ? <ChevronDown size={11} strokeWidth={2} /> : <ChevronRight size={11} strokeWidth={2} />}
          Thinking
        </button>
      ) : null}
      {turn.thinking && showThinking ? (
        <div className="wb-think">
          <Md text={turn.thinking} />
        </div>
      ) : null}
      {turn.text ? (
        <div className="wb-turn-text">
          <Md text={turn.text} />
        </div>
      ) : null}
      {(turn.tools || []).map((t: any, i: number) => (
        <ToolLine key={t.id || i} tool={t} />
      ))}
    </div>
  );
}

const baseName = (p: string) => String(p).replace(/\/+$/, '').split('/').pop() || p;

export default function Workbench({ initialArg }: { initialArg?: string }) {
  const [projects, setProjects] = useState<any[]>([]);
  const [cwd, setCwd] = useState(initialArg || '');
  const [sessions, setSessions] = useState<any[]>([]);
  const [sessionId, setSessionId] = useState<string | null>(null);
  // The session's REAL cwd — the SDK keys transcripts by the exact directory
  // claude ran from, so a session started in a subdirectory opens empty if we
  // hand it the repo root. The repo root stays the PROJECT identity.
  const [sessionCwd, setSessionCwd] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);
  const [turns, setTurns] = useState<any[]>([]);
  const [live, setLive] = useState<any[]>([]);
  const [prompt, setPrompt] = useState('');
  const [attachments, setAttachments] = useState<{ path: string }[]>([]);
  const [permission, setPermission] = useState<any>(null);
  const [plusOpen, setPlusOpen] = useState(false);
  const [projMenu, setProjMenu] = useState(false);
  const [gitStat, setGitStat] = useState<any>(null);
  const [model, setModel] = useState('');
  const [permissionMode, setPermissionMode] = useState('acceptEdits');
  const [effort, setEffort] = useState('');
  const [options, setOptions] = useState<any>({ permissionModes: [], effortLevels: [] });
  // The project scan walks every transcript on the machine — on a big tree that
  // is seconds, and an empty rail in the meantime reads as "no projects".
  const [projectsState, setProjectsState] = useState('loading');

  /**
   * Live collision heads-up: who else is editing the files this project is in.
   *
   * Dismissal is keyed on the exact set of shared paths, so dismissing a warning
   * silences THAT collision and a genuinely new one still speaks up. Nothing is
   * persisted — a warning you dismissed is gone for this sitting, which is the
   * behaviour a dismissible banner should have.
   */
  const [overlaps, setOverlaps] = useState<any[]>([]);
  const [dismissedOverlaps, setDismissedOverlaps] = useState<Set<string>>(new Set());
  const overlapKey = (o: any) => `${o.peerId}:${(o.sharedFiles || []).join('|')}`;

  useEffect(() => {
    if (!cwd) {
      setOverlaps([]);
      return;
    }
    let cancelled = false;
    const load = () => {
      // Failure is silence, never an error surface: a heads-up that cannot be
      // computed must not cost anyone their composer.
      void (window as any).tokenAPI
        ?.workbenchOverlaps?.({ cwd })
        .then((r: any) => {
          if (!cancelled) setOverlaps(r && r.ok && r.available ? r.overlaps || [] : []);
        })
        .catch(() => {
          if (!cancelled) setOverlaps([]);
        });
    };
    load();
    // Slow poll — a collision is a nudge, not a live cursor.
    const t = setInterval(load, 120000);
    return () => {
      cancelled = true;
      clearInterval(t);
    };
  }, [cwd]);

  const liveOverlaps = overlaps.filter((o) => !dismissedOverlaps.has(overlapKey(o)));

  // ── Collab context rail ──────────────────────────────────────────────────
  // The rail is presentational and lives in @ropeteam/ui; everything it shows
  // comes through the authorized reads this app already makes. Overlaps are
  // passed IN from the poller above rather than fetched again.
  const [railCollapsed, setRailCollapsed] = useState(true);
  const [currentPath, setCurrentPath] = useState<string | null>(null);

  // Switching project drops the file the previous one was in.
  useEffect(() => setCurrentPath(null), [cwd]);

  const api = () => (window as any).tokenAPI;
  // One in-flight overview per project, shared by the two sections that need it.
  const overviewCache = React.useRef<{ cwd: string; p: Promise<any> } | null>(null);
  const railSource = React.useMemo(() => {
    const overview = () => {
      if (overviewCache.current?.cwd !== cwd) {
        overviewCache.current = { cwd, p: Promise.resolve(api()?.collabOverview?.({ cwd })) };
      }
      return overviewCache.current.p;
    };
    return ({
      // One call serves both: /doc-cached returns the PRD and the decision log
      // together, and the rail used to pay two serialized round trips for it.
      // Cached per open so the two consumers share the single request.
      projectContext: async () => {
        const r = await overview();
        return r?.context?.ok ? r.context : null;
      },
      decisions: async () => (await overview())?.decisions?.entries ?? [],
      collaborators: async () => (await api()?.collabCollaborators?.({ cwd }))?.collaborators ?? [],
      commits: async () => (await api()?.workbenchCommits?.({ cwd }))?.commits ?? [],
      whoKnows: async (path: string) =>
        (await api()?.collabWhoKnows?.({ cwd, path }))?.people ?? [],
      // `latest` is the newest commit the rail already holds. It travels only to
      // this app's main process, which answers freshness from LOCAL git — no
      // request is made to Ropeteam, and nothing about this checkout is sent.
      showCommit: async (sha: string, latest?: { sha: string; remote?: string }) => {
        const r = await api()?.workbenchShowCommit?.({ cwd, sha, latest });
        return r || { ok: false, reason: 'show-failed' };
      },
      // Two refs, diffed by THIS machine's git. Nothing is sent to Ropeteam to
      // produce it and no diff text is ever returned to Ropeteam.
      compareRefs: async (base: string, head: string) => {
        const r = await api()?.workbenchCompareRefs?.({ cwd, base, head });
        return r || { ok: false, reason: 'diff-failed' };
      },
    });
  }, [cwd]);

  const railProjectName = React.useMemo(
    () => projects.find((p: any) => p.path === cwd)?.name || cwd.split('/').pop() || 'Project',
    [projects, cwd],
  );

  /**
   * Recent committed changes on this project.
   *
   * Ropeteam supplies METADATA — sha, branch, who, when. Opening one runs
   * `git show` against THIS machine's clone, so the diff is read locally and no
   * source code ever travels through Ropeteam for this feature.
   */
  const [commits, setCommits] = useState<any[]>([]);
  const [openCommit, setOpenCommit] = useState<string | null>(null);
  const [commitBody, setCommitBody] = useState<any>(null);

  useEffect(() => {
    if (!cwd) {
      setCommits([]);
      return;
    }
    let cancelled = false;
    void (window as any).tokenAPI
      ?.workbenchCommits?.({ cwd })
      .then((r: any) => {
        if (!cancelled) setCommits(r && r.ok ? r.commits || [] : []);
      })
      .catch(() => {
        if (!cancelled) setCommits([]);
      });
    return () => {
      cancelled = true;
    };
  }, [cwd]);

  const inspectCommit = async (sha: string) => {
    if (openCommit === sha) {
      setOpenCommit(null);
      setCommitBody(null);
      return;
    }
    setOpenCommit(sha);
    setCommitBody({ loading: true });
    try {
      const r = await (window as any).tokenAPI?.workbenchShowCommit?.({ cwd, sha });
      setCommitBody(r || { ok: false, reason: 'show-failed' });
    } catch {
      setCommitBody({ ok: false, reason: 'show-failed' });
    }
  };

  /** Why a local lookup failed, in words a reader can act on. */
  const commitProblem = (reason: string) =>
    ({
      'unknown-sha':
        'Not in your clone yet — pull, or ask them to push. Ropeteam only stores the commit id, never the change itself.',
      'no-repo': 'No git repository at this project path on this machine.',
      'bad-sha': 'That commit id is not valid.',
      'show-failed': 'Git could not read that commit here.',
    })[reason] || 'Git could not read that commit here.';
  const [runId, setRunId] = useState<string | null>(null);
  const [status, setStatus] = useState('idle'); // idle | loading | running | error
  const [error, setError] = useState('');
  const [result, setResult] = useState<any>(null);
  const [q, setQ] = useState('');
  const [renaming, setRenaming] = useState(false);
  const [renameVal, setRenameVal] = useState('');
  const [orgId, setOrgId] = useState('');
  const [docsBusy, setDocsBusy] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const runIdRef = useRef<any>(null);
  const taRef = useRef<HTMLTextAreaElement>(null);
  const statusRef = useRef('idle');
  statusRef.current = status;
  // A resumed run gets a NEW session id from the CLI. Adopting it mid-run would
  // re-fetch the transcript under the live stream and duplicate every turn, so
  // it is parked here and applied when the run ends.
  const pendingSessionRef = useRef<string | null>(null);

  // ── projects ────────────────────────────────────────────────────────────
  useEffect(() => {
    if (!window.tokenAPI?.workbenchProjects) return undefined;
    let alive = true;
    window.tokenAPI
      .workbenchProjects()
      .then((list) => {
        if (!alive) return;
        setProjects(list || []);
        setProjectsState('ready');
        setCwd((prev) => prev || (list && list[0] ? list[0].path : ''));
      })
      .catch(() => {
        if (alive) setProjectsState('ready');
      });
    return () => {
      alive = false;
    };
  }, []);

  // ── what this machine's CLI actually accepts ─────────────────────────────
  useEffect(() => {
    if (!window.tokenAPI?.workbenchOptions) return undefined;
    let alive = true;
    window.tokenAPI
      .workbenchOptions()
      .then((o) => {
        if (!alive || !o) return;
        setOptions(o);
        if (o.defaultPermissionMode) setPermissionMode(o.defaultPermissionMode);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  // ── every project's sessions, grouped in the sidebar ─────────────────────
  const loadSessions = useCallback(() => {
    if (!window.tokenAPI?.workbenchSessions) return;
    window.tokenAPI
      .workbenchSessions()
      .then((list) => setSessions(list || []))
      .catch(() => {});
  }, []);

  useEffect(() => {
    loadSessions();
  }, [loadSessions, runId]);

  // Sessions Claude Code never named are named on this machine, in the
  // background — re-read once a batch lands rather than making the list wait.
  useEffect(() => {
    if (!window.tokenAPI?.onWorkbenchSessionsUpdated) return undefined;
    return window.tokenAPI.onWorkbenchSessionsUpdated(() => loadSessions());
  }, [loadSessions]);

  // ── the open session's history ──────────────────────────────────────────
  useEffect(() => {
    if (statusRef.current === 'running') return undefined;
    if (!sessionId || !window.tokenAPI?.workbenchTranscript) {
      setTurns([]);
      return undefined;
    }
    let alive = true;
    setStatus('loading');
    window.tokenAPI
      .workbenchTranscript({ sessionId })
      .then((res) => {
        if (!alive) return;
        setStatus('idle');
        if (!res || res.error) {
          setTurns([]);
          setError((res && res.error) || 'Could not open that session.');
          return;
        }
        setTurns(res.turns || []);
        setError('');
        // A post-run reload now holds the finished work; the live copy of the
        // same turns would double everything on screen.
        if (!runIdRef.current) setLive([]);
      })
      .catch(() => {
        if (alive) setStatus('idle');
      });
    return () => {
      alive = false;
    };
  }, [sessionId, sessionCwd, cwd, reloadTick]);

  // ── the live run ────────────────────────────────────────────────────────
  useEffect(() => {
    if (!window.tokenAPI?.workbenchActive) return undefined;
    let alive = true;
    let recheck = null;
    window.tokenAPI
      .workbenchActive()
      .then((run) => {
        if (!alive || !run) return;
        runIdRef.current = run.runId;
        setRunId(run.runId);
        setStatus('running');
        if (run.cwd) setCwd(run.cwd);
        // The run can end in the gap before our event listener attached; that
        // 'end' is gone for good, so confirm the run still exists once.
        recheck = setTimeout(() => {
          window.tokenAPI
            .workbenchActive()
            .then((still) => {
              if (!alive || still || runIdRef.current !== run.runId) return;
              runIdRef.current = null;
              setRunId(null);
              setStatus('idle');
              setReloadTick((t) => t + 1);
            })
            .catch(() => {});
        }, 1500);
      })
      .catch(() => {});
    return () => {
      alive = false;
      if (recheck) clearTimeout(recheck);
    };
  }, []);

  useEffect(() => {
    if (!window.tokenAPI?.onWorkbenchEvent) return undefined;
    return window.tokenAPI.onWorkbenchEvent((evt: any) => {
      if (!evt) return;
      if (runIdRef.current && evt.runId && evt.runId !== runIdRef.current) return;
      if (evt.type === 'init') {
        if (evt.sessionId) pendingSessionRef.current = evt.sessionId;
        return;
      }
      // The run is blocked until this is answered, so it takes the floor rather
      // than scrolling past in the transcript.
      if (evt.type === 'permission') {
        setPermission(evt);
        return;
      }
      if (evt.type === 'end') setPermission(null);
      if (evt.type === 'result') {
        setResult(evt);
        if (evt.sessionId) pendingSessionRef.current = evt.sessionId;
        return;
      }
      if (evt.type === 'end') {
        runIdRef.current = null;
        setRunId(null);
        setStatus(evt.stopped ? 'idle' : evt.ok ? 'idle' : 'error');
        if (!evt.ok && evt.error) setError(evt.error);
        if (pendingSessionRef.current) {
          setSessionId(pendingSessionRef.current);
          pendingSessionRef.current = null;
        }
        setReloadTick((t) => t + 1);
        return;
      }
      // Fold the stream into assistant turns so live output reads like history.
      setLive((prev) => {
        // A subagent's words nest under the Task that spawned it, same as a
        // reloaded transcript — never inline in the main Claude's voice.
        if (evt.parentToolUseId) {
          if (evt.type !== 'text') return prev;
          return prev.map((t: any) => {
            if (t.role !== 'assistant' || !(t.tools || []).some((x: any) => x.id === evt.parentToolUseId)) return t;
            return {
              ...t,
              tools: t.tools.map((x: any) => {
                if (x.id !== evt.parentToolUseId) return x;
                const subTurns = [...(x.subTurns || [])];
                if (evt.first || !subTurns.length) subTurns.push({ role: 'assistant', text: evt.text });
                else {
                  const lastSub = subTurns[subTurns.length - 1];
                  subTurns[subTurns.length - 1] = {
                    ...lastSub,
                    text: (lastSub.text + evt.text).slice(0, MAX_LIVE_TEXT),
                  };
                }
                return { ...x, subTurns };
              }),
            };
          });
        }
        if (evt.type === 'text' || evt.type === 'thinking') {
          const field = evt.type === 'text' ? 'text' : 'thinking';
          const last = prev[prev.length - 1];
          // `first` marks a new assistant message — a fresh turn, so a long
          // agentic run reads as its parts instead of one welded block.
          if (last && last.role === 'assistant' && !evt.first) {
            const next = [...prev];
            next[next.length - 1] = {
              ...last,
              [field]: ((last[field] || '') + evt.text).slice(0, MAX_LIVE_TEXT),
            };
            return next;
          }
          return [...prev, { role: 'assistant', text: '', thinking: '', tools: [], [field]: evt.text }];
        }
        if (evt.type === 'tool') {
          // The file the session is touching right now — read off the tool
          // stream rather than collected separately, so the rail follows the
          // work without any new plumbing or storage.
          if (evt.input?.file_path) setCurrentPath(String(evt.input.file_path));
          const tool = {
            id: evt.id || null,
            name: evt.name,
            target: evt.input?.file_path || evt.input?.command || '',
            result: null,
            subTurns: [],
          };
          const last = prev[prev.length - 1];
          if (last && last.role === 'assistant' && !evt.first) {
            const next = [...prev];
            next[next.length - 1] = { ...last, tools: [...(last.tools || []), tool] };
            return next;
          }
          return [...prev, { role: 'assistant', text: '', thinking: '', tools: [tool] }];
        }
        if (evt.type === 'toolResult') {
          // The result lands on the call that produced it, same as history.
          return prev.map((t: any) => {
            if (t.role !== 'assistant' || !(t.tools || []).some((x: any) => x.id && x.id === evt.id)) return t;
            return {
              ...t,
              tools: t.tools.map((x: any) =>
                x.id === evt.id ? { ...x, result: { text: evt.text, isError: evt.isError } } : x,
              ),
            };
          });
        }
        if (evt.type === 'auth') return [...prev, { role: 'auth' }];
        return prev;
      });
    });
  }, []);

  const all = useMemo(() => [...turns, ...live], [turns, live]);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [all.length, live]);

  // ── actions ─────────────────────────────────────────────────────────────
  const send = useCallback(async () => {
    const typed = prompt.trim();
    const mentions = attachments.map((a) => `@${a.path}`).join(' ');
    const text = [mentions, typed].filter(Boolean).join(' ');
    if (!text || status === 'running' || !window.tokenAPI?.workbenchStart) return;
    // "New session" deliberately clears the project so a run cannot inherit
    // one silently — but returning quietly here made Enter do nothing at all
    // and say nothing, which reads as a broken key rather than a missing
    // choice. Name it.
    if (!cwd) {
      setError('Pick a project first — choose one from the list on the left.');
      return;
    }
    setLive((prev) => [...prev, { role: 'user', text }]);
    setResult(null);
    setError('');
    setStatus('running');
    setPrompt('');
    setAttachments([]);
    if (taRef.current) taRef.current.style.height = '';
    const res = await window.tokenAPI.workbenchStart({
      // Resume must run from the directory the session actually lives in, or
      // the CLI cannot find it; main re-checks it maps into a known repo.
      prompt: text,
      cwd: (sessionId && sessionCwd) || cwd,
      // Main grants these directories; it ignores anything the member did not
      // pick, so sending them cannot widen what a run may touch.
      ...(attachments.length ? { attachments: attachments.map((a) => a.path) } : {}),
      ...(model ? { model } : {}),
      ...(effort ? { effort } : {}),
      permissionMode,
      ...(sessionId ? { resume: sessionId } : {}),
    });
    if (!res || res.error) {
      setStatus('error');
      setError((res && res.error) || 'Could not start.');
      return;
    }
    runIdRef.current = res.runId;
    setRunId(res.runId);
  }, [prompt, attachments, cwd, sessionId, sessionCwd, model, effort, permissionMode, status]);

  const stop = useCallback(() => {
    if (runId) window.tokenAPI?.workbenchStop?.(runId);
  }, [runId]);

  // Attachments are chips, not text. An absolute path pasted into the typing
  // area pushed what the member was writing off-screen — and a file outside the
  // project has no short form to fall back to, so it was the FULL path every
  // time. The mention is still what the CLI receives; it is just assembled at
  // send time instead of being typed into the box.
  const attach = useCallback(async (kind: string) => {
    if (!window.tokenAPI?.workbenchPickPaths) return;
    setPlusOpen(false);
    const picked = await window.tokenAPI.workbenchPickPaths({ cwd, kind });
    if (!picked?.length) return;
    setAttachments((prev) => {
      const seen = new Set(prev.map((a) => a.path));
      return [...prev, ...picked.filter((p: string) => !seen.has(p)).map((p: string) => ({ path: p }))];
    });
    taRef.current?.focus();
  }, [cwd]);

  const answerPermission = useCallback((decision: string) => {
    setPermission((cur: any) => {
      if (cur) window.tokenAPI?.workbenchPermission?.({ runId: cur.runId, id: cur.id, decision });
      return null;
    });
  }, []);

  const unattach = useCallback((p: string) => {
    setAttachments((prev) => prev.filter((a) => a.path !== p));
  }, []);

  // Browsing while a run is going is fine: the run lives in the main process
  // and keeps going regardless. Disabling the whole sidebar made a working
  // agent look like a frozen app, and left no way back to what it was doing.
  const openSession = useCallback((s: any) => {
    setCwd(s.projectPath);
    setSessionCwd(s.cwd || null);
    setSessionId(s.id);
    setTurns([]);
    setLive([]);
    setResult(null);
    setError('');
    setRenaming(false);
  }, []);

  const saveRename = useCallback(async () => {
    const title = renameVal.trim();
    setRenaming(false);
    if (!title || !sessionId || !window.tokenAPI?.workbenchRename) return;
    const res = await window.tokenAPI.workbenchRename({ sessionId, title });
    if (res?.ok) loadSessions();
  }, [renameVal, sessionId, loadSessions]);

  const newSession = useCallback(() => {
    // Clear the PROJECT too. Leaving it set meant "New session" silently
    // started in whatever project was last open — the member picked nothing
    // and the run landed somewhere they had not chosen.
    setCwd('');
    setSessionId(null);
    setSessionCwd(null);
    setTurns([]);
    setLive([]);
    setResult(null);
    setError('');
    taRef.current?.focus();
  }, []);

  const pickProject = useCallback((next: string) => {
    setCwd(next);
    setSessionId(null);
    setSessionCwd(null);
    setTurns([]);
    setLive([]);
    setResult(null);
    setError('');
    setRenaming(false);
  }, []);

  const busy = status === 'running';
  // Uncommitted work in the open project. Refreshed when the project changes
  // and when a run finishes — the only two moments the number can have moved.
  useEffect(() => {
    if (!cwd || !window.tokenAPI?.projectGitStat) {
      setGitStat(null);
      return undefined;
    }
    let alive = true;
    window.tokenAPI
      .projectGitStat(cwd)
      .then((r) => alive && setGitStat(r && r.ok ? r : null))
      .catch(() => alive && setGitStat(null));
    return () => {
      alive = false;
    };
  }, [cwd, status]);

  const projectName = useMemo(() => {
    const hit = projects.find((p) => p.path === cwd);
    return hit ? hit.name || hit.path : cwd;
  }, [projects, cwd]);
  const openSess = useMemo(
    () => sessions.find((s) => s.id === sessionId) || null,
    [sessions, sessionId],
  );

  // The signed-in org keys this project's chat room, where the docs live.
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

  // Project names are manifest-derived, so the lowercased name is the
  // canonical key for anything this machine synced under it.
  const projectKey = ((projectName || cwd.split('/').pop() || '') as string).trim().toLowerCase();

  const openProjectDocs = useCallback(() => {
    if (!orgId || !projectKey) return;
    window.tokenAPI.openWindow('chat', {
      threadKey: `channel:project:${orgId}:${projectKey}`,
      tab: 'docs',
    });
  }, [orgId, projectKey]);

  // Runs on THIS member's own CLI; the server still holds the staleness and
  // membership gates, force only skips the age cooldown.
  const refreshProjectDocs = useCallback(() => {
    if (!projectKey || docsBusy || !window.tokenAPI?.docsGenerateNow) return;
    setDocsBusy(true);
    window.tokenAPI
      .docsGenerateNow({ projectKey })
      .catch(() => {})
      .then(() => setDocsBusy(false));
  }, [projectKey, docsBusy]);

  // Projects with their sessions nested — the sidebar's whole data model. A
  // search matches project names and session titles; a project stays visible
  // when either side hits, showing only the sessions that matched.
  const groups = useMemo(() => {
    const byPath = new Map<string, any[]>();
    for (const s of sessions) {
      if (!byPath.has(s.projectPath)) byPath.set(s.projectPath, []);
      byPath.get(s.projectPath).push(s);
    }
    const needle = q.trim().toLowerCase();
    const out: any[] = [];
    // Projects the scanner knows come first (recency order); a repo that only
    // exists in transcripts still gets a group rather than vanishing.
    const known = new Set(projects.map((p) => p.path));
    const extras = [...byPath.keys()]
      .filter((path) => !known.has(path))
      .map((path) => ({ path, name: byPath.get(path)[0]?.projectName || path }));
    for (const p of [...projects, ...extras]) {
      const rows = byPath.get(p.path) || [];
      if (!needle) {
        out.push({ ...p, sessions: rows.slice(0, SESSION_LIMIT), open: p.path === cwd });
        continue;
      }
      const nameHit = (p.name || p.path).toLowerCase().includes(needle);
      const hits = rows.filter((s: any) => s.title.toLowerCase().includes(needle));
      if (!nameHit && !hits.length) continue;
      out.push({ ...p, sessions: (nameHit ? rows : hits).slice(0, SESSION_LIMIT), open: true });
    }
    return out;
  }, [projects, sessions, cwd, q]);

  return (
    <section className="wb">
      <aside className="wb-side">
        <label className="wb-search">
          <Search size={13} strokeWidth={2} />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search projects and sessions"
          />
        </label>

        <button type="button" className="wb-new" onClick={newSession}>
          <Plus size={13} strokeWidth={2} /> New session
        </button>

        <p className="wb-group">Projects</p>
        {projectsState === 'loading' ? (
          <p className="wb-note wb-loading">
            <span className="wb-spin" aria-hidden="true" />
            Reading your projects…
          </p>
        ) : null}
        {projectsState === 'ready' && projects.length === 0 ? (
          <p className="wb-note">No projects yet.</p>
        ) : null}
        {q && groups.length === 0 ? <p className="wb-note">Nothing matches.</p> : null}
        {groups.map((g) => (
          <div key={g.path}>
            <button
              type="button"
              className={`wb-proj${g.path === cwd ? ' on' : ''}`}
              onClick={() => pickProject(g.path)}
              title={g.path}
            >
              <FolderGit2 size={13} strokeWidth={2} />
              <span className="wb-proj-name">{g.name || g.path}</span>
              {g.sessions.length ? <span className="wb-proj-count">{g.sessions.length}</span> : null}
            </button>
            {g.open
              ? g.sessions.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    className={`wb-sess${s.id === sessionId ? ' on' : ''}`}
                    onClick={() => openSession(s)}
                    title={s.title}
                  >
                    <span className="wb-sess-title">{s.title}</span>
                    <span className="wb-sess-meta">
                      {when(s.lastTs)}
                      {s.branch ? ` · ${s.branch}` : ''}
                    </span>
                  </button>
                ))
              : null}
            {g.open && !g.sessions.length && !q ? (
              <p className="wb-note">No sessions here yet.</p>
            ) : null}
          </div>
        ))}
      </aside>

      <div className="wb-main">
        <header className="wb-head">
          {renaming ? (
            <input
              className="wb-rename-input"
              value={renameVal}
              autoFocus
              onChange={(e) => setRenameVal(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') saveRename();
                if (e.key === 'Escape') setRenaming(false);
              }}
              onBlur={saveRename}
            />
          ) : (
            <span className="wb-head-titlerow">
              <span className="wb-head-title">{openSess?.title || projectName || 'Workbench'}</span>
              {openSess ? (
                <button
                  type="button"
                  className="wb-rename"
                  title="Rename session"
                  onClick={() => {
                    setRenameVal(openSess.title);
                    setRenaming(true);
                  }}
                >
                  <Pencil size={12} strokeWidth={2} />
                </button>
              ) : null}
            </span>
          )}
          <span className="wb-head-sub">
            {openSess ? `${projectName} · ` : ''}
            {sessionId ? 'continuing this session' : 'new session'} · your Claude, on this machine
          </span>
        </header>

        <div className="wb-stream" ref={scrollRef}>
          {all.length === 0 && status !== 'loading' ? (
            <div className="wb-welcome">
              <p className="wb-welcome-title">What are we working on?</p>
              <p className="wb-welcome-sub">
                Claude runs here, in {projectName || 'this project'}, on your own subscription.
                It reads and <strong>edits files</strong> in that folder — commit or stash anything
                you are not ready to lose.
              </p>
              <p className="wb-welcome-hint">
                Attach files with the clip, or type <code>@</code> paths yourself.
              </p>
            </div>
          ) : null}
          {status === 'loading' ? <p className="wb-note">Opening session…</p> : null}
          {all.map((t, i) =>
            t.role === 'auth' ? (
              <div key={i} className="wb-auth">
                <KeyRound size={14} strokeWidth={2} />
                <span>Sign in to Claude on this machine, then send this again.</span>
              </div>
            ) : (
              <Turn key={i} turn={t} />
            ),
          )}
          {busy ? <div className="wb-working">Working…</div> : null}
        </div>

        {result ? (
          <div className="wb-result">
            {result.turns != null ? <span>{result.turns} turns</span> : null}
            {result.costUsd != null ? <span>${result.costUsd.toFixed(3)}</span> : null}
            {result.durationMs != null ? <span>{Math.round(result.durationMs / 1000)}s</span> : null}
          </div>
        ) : null}
        {error ? <div className="ps-error wb-error">{error}</div> : null}

        {permission ? (
          <div className="wb-perm">
            <div className="wb-perm-head">
              <ShieldQuestion size={14} strokeWidth={2} />
              <strong>{permission.tool}</strong>
              <span>needs your permission</span>
            </div>
            {permission.blockedPath ? (
              <p className="wb-perm-path" title={permission.blockedPath}>
                {permission.blockedPath}
              </p>
            ) : null}
            {permission.reason ? <p className="wb-perm-why">{permission.reason}</p> : null}
            {Object.keys(permission.input || {}).length ? (
              <pre className="wb-perm-input">
                {Object.entries(permission.input)
                  .map(([k, v]) => `${k}: ${v}`)
                  .join('\n')}
              </pre>
            ) : null}
            <div className="wb-perm-actions">
              <button type="button" className="wb-perm-allow" onClick={() => answerPermission('allow')}>
                Allow once
              </button>
              {permission.canAlways ? (
                <button type="button" className="wb-perm-always" onClick={() => answerPermission('always')}>
                  Always allow
                </button>
              ) : null}
              <button type="button" className="wb-perm-deny" onClick={() => answerPermission('deny')}>
                Don&rsquo;t allow
              </button>
            </div>
          </div>
        ) : null}

        {commits.length ? (
          <div className="wb-commits">
            <p className="wb-commits-title">Recent committed changes</p>
            {commits.slice(0, 8).map((c) => (
              <div key={c.sha} className="wb-commit">
                <button
                  type="button"
                  className="wb-commit-row"
                  onClick={() => inspectCommit(c.sha)}
                  aria-expanded={openCommit === c.sha}
                  title="Show this commit from your own clone"
                >
                  <code className="wb-commit-sha">{c.sha.slice(0, 8)}</code>
                  <span className="wb-commit-who">{c.memberName}</span>
                  {c.branch ? <span className="wb-commit-branch">{c.branch}</span> : null}
                  <span className="wb-commit-when">
                    {c.at ? new Date(c.at).toLocaleDateString() : ''}
                  </span>
                </button>
                {openCommit === c.sha ? (
                  <div className="wb-commit-body">
                    {commitBody?.loading ? (
                      <span className="wb-commit-note">Reading from your local clone…</span>
                    ) : commitBody?.ok ? (
                      <pre className="wb-commit-diff">
                        {commitBody.text}
                        {commitBody.truncated ? '\n… truncated' : ''}
                      </pre>
                    ) : (
                      <span className="wb-commit-note">
                        {commitProblem(commitBody?.reason)}
                      </span>
                    )}
                  </div>
                ) : null}
              </div>
            ))}
          </div>
        ) : null}

        {liveOverlaps.length ? (
          <div className="wb-overlaps" role="status" aria-live="polite">
            {liveOverlaps.map((o) => (
              <div key={overlapKey(o)} className="wb-overlap">
                <span className="wb-overlap-dot" aria-hidden="true" />
                <span className="wb-overlap-text">
                  <b>{o.peerName}</b> is also working on{' '}
                  {(o.sharedFiles || []).slice(0, 3).map((f: string, i: number) => (
                    <span key={f}>
                      {i > 0 ? ', ' : ''}
                      <code>{f}</code>
                    </span>
                  ))}
                  {o.sharedFiles && o.sharedFiles.length > 3
                    ? ` and ${o.sharedFiles.length - 3} more`
                    : ''}
                  {o.moreSharedFiles ? ` (+${o.moreSharedFiles})` : ''}
                  .
                </span>
                <button
                  type="button"
                  className="wb-overlap-x"
                  aria-label={`Dismiss overlap with ${o.peerName}`}
                  title="Dismiss"
                  onClick={() =>
                    setDismissedOverlaps((prev) => new Set([...prev, overlapKey(o)]))
                  }
                >
                  ×
                </button>
              </div>
            ))}
          </div>
        ) : null}

        <div className="wb-composer">
          {attachments.length ? (
            <div className="wb-attachments">
              {attachments.map((a) => (
                <span key={a.path} className="wb-chip" title={a.path}>
                  <FileText size={12} strokeWidth={2} />
                  <span className="wb-chip-name">{baseName(a.path)}</span>
                  <button
                    type="button"
                    className="wb-chip-x"
                    onClick={() => unattach(a.path)}
                    aria-label={`Remove ${baseName(a.path)}`}
                  >
                    <X size={11} strokeWidth={2.5} />
                  </button>
                </span>
              ))}
            </div>
          ) : null}
          <textarea
            ref={taRef}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            onInput={(e: any) => {
              e.target.style.height = 'auto';
              e.target.style.height = `${Math.min(e.target.scrollHeight, 180)}px`;
            }}
            rows={1}
            placeholder={
              sessionId
                ? 'Send a follow-up — continues this session'
                : 'Ask Claude to build, fix or explain something'
            }
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                send();
              }
            }}
          />
          <div className="wb-composer-row">
            <div className="wb-composer-side">
              <span className="wb-plus-wrap">
                <button
                  type="button"
                  className="wb-clip"
                  onClick={() => setPlusOpen((v) => !v)}
                  title="Add to this message"
                >
                  <Plus size={15} strokeWidth={2} />
                </button>
                {plusOpen ? (
                  <>
                    <div className="wb-menu-scrim" onClick={() => setPlusOpen(false)} />
                    <div className="wb-menu">
                      <button type="button" onClick={() => attach('file')}>
                        <Paperclip size={13} strokeWidth={2} /> Add files or photos
                      </button>
                      <button type="button" onClick={() => attach('folder')}>
                        <FolderGit2 size={13} strokeWidth={2} /> Add folder
                      </button>
                    </div>
                  </>
                ) : null}
              </span>
              <select
                className={`wb-mode wb-modesel${permissionMode === 'bypassPermissions' ? ' warn' : ''}`}
                value={permissionMode}
                onChange={(e) => setPermissionMode(e.target.value)}
                title={MODE_HELP[permissionMode] || 'Permission mode for the next run'}
              >
                {(options.permissionModes || []).map((m: string) => (
                  <option key={m} value={m}>
                    {MODE_LABEL[m] || m}
                  </option>
                ))}
              </select>
              {cwd ? (
                <span className="wb-plus-wrap">
                  <button
                    type="button"
                    className="wb-mode wb-projchip"
                    onClick={() => setProjMenu((v) => !v)}
                    title={cwd}
                  >
                    {projectName || cwd.split('/').pop()}
                  </button>
                  {projMenu ? (
                    <>
                      <div className="wb-menu-scrim" onClick={() => setProjMenu(false)} />
                      <div className="wb-menu">
                        <button
                          type="button"
                          onClick={() => {
                            setProjMenu(false);
                            window.tokenAPI?.projectReveal?.(cwd);
                          }}
                        >
                          Show in Finder
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setProjMenu(false);
                            navigator.clipboard?.writeText(cwd).catch(() => {});
                          }}
                        >
                          Copy path
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setProjMenu(false);
                            window.tokenAPI?.projectOpenTerminal?.(cwd);
                          }}
                        >
                          Open in terminal
                        </button>
                        {window.tokenAPI?.chatProjectDocs ? (
                          <button
                            type="button"
                            onClick={() => {
                              setProjMenu(false);
                              openProjectDocs();
                            }}
                          >
                            Project docs
                          </button>
                        ) : null}
                        {window.tokenAPI?.docsGenerateNow ? (
                          <button
                            type="button"
                            onClick={() => {
                              setProjMenu(false);
                              refreshProjectDocs();
                            }}
                          >
                            {docsBusy ? 'Writing docs…' : 'Refresh docs now'}
                          </button>
                        ) : null}
                      </div>
                    </>
                  ) : null}
                </span>
              ) : null}
              {gitStat && (gitStat.added || gitStat.removed || gitStat.untracked) ? (
                <span
                  className="wb-diffstat"
                  title={`${gitStat.files} file${gitStat.files === 1 ? '' : 's'} changed${
                    gitStat.untracked ? `, ${gitStat.untracked} untracked` : ''
                  } — uncommitted`}
                >
                  <span className="wb-add">+{gitStat.added.toLocaleString()}</span>
                  <span className="wb-del">&minus;{gitStat.removed.toLocaleString()}</span>
                  {gitStat.untracked ? <span className="wb-untracked">+{gitStat.untracked} new</span> : null}
                </span>
              ) : null}
              {openSess?.branch ? <span className="wb-mode dim">{openSess.branch}</span> : null}
            </div>
            <div className="wb-composer-side">
              <select
                className="wb-model"
                value={effort}
                onChange={(e) => setEffort(e.target.value)}
                title="How hard Claude works the problem"
              >
                <option value="">Default effort</option>
                {(options.effortLevels || []).map((l: string) => (
                  <option key={l} value={l}>
                    {EFFORT_LABEL[l] || l}
                  </option>
                ))}
              </select>
              <select
                className="wb-model"
                value={model}
                onChange={(e) => setModel(e.target.value)}
                title="Model for the next run"
              >
                <option value="">Default model</option>
                {/* Aliases are what the CLI takes; the labels are what the
                    alias actually resolves to, measured: opus -> claude-opus-5,
                    sonnet -> claude-sonnet-5, haiku -> claude-haiku-4-5.
                    "Opus" alone does not say which Opus. */}
                <option value="fable">Fable 5</option>
                <option value="opus">Opus 5</option>
                <option value="sonnet">Sonnet 5</option>
                <option value="haiku">Haiku 4.5</option>
              </select>
              {busy ? (
                <button type="button" className="wb-stopbtn" onClick={stop} title="Stop">
                  <Square size={13} strokeWidth={2} />
                </button>
              ) : (
                <button
                  type="button"
                  className="wb-sendbtn"
                  onClick={send}
                  disabled={!prompt.trim() || !cwd}
                  title="Send — Enter"
                >
                  <ArrowUp size={14} strokeWidth={2.2} />
                </button>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Collab context rail — read-only, collapsible, and non-blocking: it
          sits beside the conversation and never gates a run. Overlaps come from
          the poller above rather than a second one. */}
      {cwd ? (
        <ContextRail
          projectName={railProjectName}
          source={railSource}
          overlaps={liveOverlaps}
          currentPath={currentPath}
          collapsed={railCollapsed}
          onToggleCollapsed={() => setRailCollapsed((v) => !v)}
        />
      ) : null}
    </section>
  );
}
