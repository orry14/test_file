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
} from 'lucide-react';
import Md from '../lib/md.jsx';

/** Newest-first session list is capped in main; this is the display cap. */
const SESSION_LIMIT = 40;

function when(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const now = new Date();
  const mins = Math.round((now - d) / 60000);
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
function ToolLine({ tool }) {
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
          {subTurns.map((t, i) => (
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
function Turn({ turn }) {
  const [showThinking, setShowThinking] = useState(false);
  if (turn.role === 'user') {
    return (
      <div className="wb-turn user">
        <span className="wb-caret">&gt;</span>
        <span className="wb-turn-text">{turn.text}</span>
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
      {(turn.tools || []).map((t, i) => (
        <ToolLine key={t.id || i} tool={t} />
      ))}
    </div>
  );
}

export default function Workbench({ initialArg }) {
  const [projects, setProjects] = useState([]);
  const [cwd, setCwd] = useState(initialArg || '');
  const [sessions, setSessions] = useState([]);
  const [sessionId, setSessionId] = useState(null);
  const [turns, setTurns] = useState([]);
  const [live, setLive] = useState([]);
  const [prompt, setPrompt] = useState('');
  const [model, setModel] = useState('');
  const [runId, setRunId] = useState(null);
  const [status, setStatus] = useState('idle'); // idle | loading | running | error
  const [error, setError] = useState('');
  const [result, setResult] = useState(null);
  const [q, setQ] = useState('');
  const [renaming, setRenaming] = useState(false);
  const [renameVal, setRenameVal] = useState('');
  const scrollRef = useRef(null);
  const runIdRef = useRef(null);
  const taRef = useRef(null);

  // ── projects ────────────────────────────────────────────────────────────
  useEffect(() => {
    if (!window.tokenAPI?.workbenchProjects) return undefined;
    let alive = true;
    window.tokenAPI
      .workbenchProjects()
      .then((list) => {
        if (!alive) return;
        setProjects(list || []);
        setCwd((prev) => prev || (list && list[0] ? list[0].path : ''));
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

  // ── the open session's history ──────────────────────────────────────────
  useEffect(() => {
    if (!sessionId || !window.tokenAPI?.workbenchTranscript) {
      setTurns([]);
      return undefined;
    }
    let alive = true;
    setStatus('loading');
    window.tokenAPI
      .workbenchTranscript({ sessionId, cwd })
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
      })
      .catch(() => {
        if (alive) setStatus('idle');
      });
    return () => {
      alive = false;
    };
  }, [sessionId, cwd]);

  // ── the live run ────────────────────────────────────────────────────────
  useEffect(() => {
    if (!window.tokenAPI?.workbenchActive) return undefined;
    let alive = true;
    window.tokenAPI
      .workbenchActive()
      .then((run) => {
        if (!alive || !run) return;
        runIdRef.current = run.runId;
        setRunId(run.runId);
        setStatus('running');
        if (run.cwd) setCwd(run.cwd);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    if (!window.tokenAPI?.onWorkbenchEvent) return undefined;
    return window.tokenAPI.onWorkbenchEvent((evt) => {
      if (!evt) return;
      if (runIdRef.current && evt.runId && evt.runId !== runIdRef.current) return;
      if (evt.type === 'init') {
        setSessionId(evt.sessionId);
        return;
      }
      if (evt.type === 'result') {
        setResult(evt);
        if (evt.sessionId) setSessionId(evt.sessionId);
        return;
      }
      if (evt.type === 'end') {
        runIdRef.current = null;
        setRunId(null);
        setStatus(evt.stopped ? 'idle' : evt.ok ? 'idle' : 'error');
        if (!evt.ok && evt.error) setError(evt.error);
        return;
      }
      // Fold the stream into assistant turns so live output reads like history.
      setLive((prev) => {
        if (evt.type === 'text' || evt.type === 'thinking') {
          const field = evt.type === 'text' ? 'text' : 'thinking';
          const last = prev[prev.length - 1];
          if (last && last.role === 'assistant') {
            const next = [...prev];
            next[next.length - 1] = { ...last, [field]: (last[field] || '') + evt.text };
            return next;
          }
          return [...prev, { role: 'assistant', text: '', thinking: '', tools: [], [field]: evt.text }];
        }
        if (evt.type === 'tool') {
          const last = prev[prev.length - 1];
          const tool = {
            id: evt.id || null,
            name: evt.name,
            target: evt.input?.file_path || evt.input?.command || '',
            result: null,
            subTurns: [],
          };
          if (last && last.role === 'assistant') {
            const next = [...prev];
            next[next.length - 1] = { ...last, tools: [...(last.tools || []), tool] };
            return next;
          }
          return [...prev, { role: 'assistant', text: '', tools: [tool] }];
        }
        if (evt.type === 'toolResult') {
          // The result lands on the call that produced it, same as history.
          return prev.map((t) => {
            if (t.role !== 'assistant' || !(t.tools || []).some((x) => x.id && x.id === evt.id)) return t;
            return {
              ...t,
              tools: t.tools.map((x) =>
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
    const text = prompt.trim();
    if (!text || !cwd || status === 'running' || !window.tokenAPI?.workbenchStart) return;
    setLive((prev) => [...prev, { role: 'user', text }]);
    setResult(null);
    setError('');
    setStatus('running');
    setPrompt('');
    if (taRef.current) taRef.current.style.height = '';
    const res = await window.tokenAPI.workbenchStart({
      prompt: text,
      cwd,
      ...(model ? { model } : {}),
      ...(sessionId ? { resume: sessionId } : {}),
    });
    if (!res || res.error) {
      setStatus('error');
      setError((res && res.error) || 'Could not start.');
      return;
    }
    runIdRef.current = res.runId;
    setRunId(res.runId);
  }, [prompt, cwd, sessionId, model, status]);

  const stop = useCallback(() => {
    if (runId) window.tokenAPI?.workbenchStop?.(runId);
  }, [runId]);

  const attach = useCallback(async () => {
    if (!window.tokenAPI?.workbenchPickPaths) return;
    const picked = await window.tokenAPI.workbenchPickPaths({ cwd });
    if (!picked?.length) return;
    // Claude Code references files as @path; match that so the prompt is the
    // same thing the member would have typed in a terminal.
    setPrompt((prev) => `${prev}${prev && !prev.endsWith(' ') ? ' ' : ''}${picked.map((p) => `@${p}`).join(' ')} `);
    taRef.current?.focus();
  }, [cwd]);

  const openSession = useCallback((s) => {
    setCwd(s.projectPath);
    setSessionId(s.id);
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
    setSessionId(null);
    setTurns([]);
    setLive([]);
    setResult(null);
    setError('');
    taRef.current?.focus();
  }, []);

  const pickProject = useCallback((next) => {
    setCwd(next);
    setSessionId(null);
    setTurns([]);
    setLive([]);
    setResult(null);
    setError('');
    setRenaming(false);
  }, []);

  const busy = status === 'running';
  const projectName = useMemo(() => {
    const hit = projects.find((p) => p.path === cwd);
    return hit ? hit.name || hit.path : cwd;
  }, [projects, cwd]);
  const openSess = useMemo(
    () => sessions.find((s) => s.id === sessionId) || null,
    [sessions, sessionId],
  );

  // Projects with their sessions nested — the sidebar's whole data model. A
  // search matches project names and session titles; a project stays visible
  // when either side hits, showing only the sessions that matched.
  const groups = useMemo(() => {
    const byPath = new Map();
    for (const s of sessions) {
      if (!byPath.has(s.projectPath)) byPath.set(s.projectPath, []);
      byPath.get(s.projectPath).push(s);
    }
    const needle = q.trim().toLowerCase();
    const out = [];
    for (const p of projects) {
      const rows = (byPath.get(p.path) || []).slice(0, SESSION_LIMIT);
      if (!needle) {
        out.push({ ...p, sessions: rows, open: p.path === cwd });
        continue;
      }
      const nameHit = (p.name || p.path).toLowerCase().includes(needle);
      const hits = rows.filter((s) => s.title.toLowerCase().includes(needle));
      if (!nameHit && !hits.length) continue;
      out.push({ ...p, sessions: nameHit ? rows : hits, open: true });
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

        <button type="button" className="wb-new" onClick={newSession} disabled={busy}>
          <Plus size={13} strokeWidth={2} /> New session
        </button>

        <p className="wb-group">Projects</p>
        {projects.length === 0 ? <p className="wb-note">No projects yet.</p> : null}
        {q && groups.length === 0 ? <p className="wb-note">Nothing matches.</p> : null}
        {groups.map((g) => (
          <div key={g.path}>
            <button
              type="button"
              className={`wb-proj${g.path === cwd ? ' on' : ''}`}
              onClick={() => pickProject(g.path)}
              title={g.path}
              disabled={busy}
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

        <div className="wb-composer">
          <textarea
            ref={taRef}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            onInput={(e) => {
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
              <button type="button" className="wb-clip" onClick={attach} title="Add files or folders">
                <Paperclip size={14} strokeWidth={2} />
              </button>
              <span
                className="wb-mode"
                title="Claude can edit files in this project without asking. Commit or stash anything you are not ready to lose."
              >
                Accepts edits
              </span>
              {openSess?.branch ? <span className="wb-mode dim">{openSess.branch}</span> : null}
            </div>
            <div className="wb-composer-side">
              <select
                className="wb-model"
                value={model}
                onChange={(e) => setModel(e.target.value)}
                title="Model for the next run"
              >
                <option value="">Default model</option>
                <option value="fable">Fable</option>
                <option value="opus">Opus</option>
                <option value="sonnet">Sonnet</option>
                <option value="haiku">Haiku</option>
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
    </section>
  );
}
