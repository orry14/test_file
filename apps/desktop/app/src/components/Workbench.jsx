/**
 * Workbench — run a Claude session in one of your own projects and watch it work.
 *
 * IPC contract (electron/workbench.cjs via preload):
 *   window.tokenAPI.workbenchProjects() -> [{ path, name, lastAt }]
 *   window.tokenAPI.workbenchStart({ prompt, cwd, model, resume }) -> { runId } | { error }
 *   window.tokenAPI.workbenchStop(runId)
 *   window.tokenAPI.workbenchActive() -> { runId, cwd } | null
 *   window.tokenAPI.onWorkbenchEvent(cb) -> unsubscribe
 *
 * The run happens in the REAL project directory, so its transcript lands in
 * ~/.claude/projects like any terminal session and the work reports itself
 * through the pipeline that already exists. Nothing here syncs on its own.
 *
 * Usage: <Workbench initialArg={nav.arg} />
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Square, Play, FolderGit2, Wrench, KeyRound, Plus } from 'lucide-react';
import { WinHeader } from './WinChrome.jsx';

/** One streamed item. Tool calls render as a compact card, text as prose. */
function StreamItem({ item }) {
  if (item.type === 'tool') {
    const target = item.input?.file_path || item.input?.command || item.input?.pattern || '';
    return (
      <div className="wb-tool">
        <Wrench size={13} strokeWidth={2} />
        <span className="wb-tool-name">{item.name}</span>
        {target ? <span className="wb-tool-target">{String(target).slice(0, 120)}</span> : null}
      </div>
    );
  }
  if (item.type === 'auth') {
    return (
      <div className="wb-auth">
        <KeyRound size={14} strokeWidth={2} />
        <span>Sign in to Claude on this machine, then run this again.</span>
      </div>
    );
  }
  return <div className="wb-text">{item.text}</div>;
}

export default function Workbench({ initialArg }) {
  const [projects, setProjects] = useState([]);
  const [cwd, setCwd] = useState(initialArg || '');
  const [prompt, setPrompt] = useState('');
  const [items, setItems] = useState([]);
  const [runId, setRunId] = useState(null);
  const [status, setStatus] = useState('idle'); // idle | running | done | error
  const [error, setError] = useState('');
  const [result, setResult] = useState(null);
  const [sessionId, setSessionId] = useState(null);
  const scrollRef = useRef(null);
  // Mirrors runId for the event handler, which is registered once and would
  // otherwise close over a stale value.
  const runIdRef = useRef(null);

  useEffect(() => {
    let alive = true;
    if (!window.tokenAPI || !window.tokenAPI.workbenchProjects) return undefined;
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

  // A run lives in the main process, not in this component. Re-adopt it on
  // mount, or navigating away and back would strand it: no Stop button, and a
  // second claude launchable into the same repo.
  useEffect(() => {
    if (!window.tokenAPI || !window.tokenAPI.workbenchActive) return undefined;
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
    if (!window.tokenAPI || !window.tokenAPI.onWorkbenchEvent) return undefined;
    return window.tokenAPI.onWorkbenchEvent((evt) => {
      if (!evt) return;
      // Events carry their runId; drop anything from a run this view is not
      // showing, so a stale run cannot write into a fresh transcript.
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
        setStatus(evt.stopped ? 'idle' : evt.ok ? 'done' : 'error');
        if (!evt.ok && evt.error) setError(evt.error);
        return;
      }
      setItems((prev) => [...prev, evt]);
    });
  }, []);

  // Follow the stream as it grows.
  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [items.length]);

  const run = useCallback(async () => {
    if (!window.tokenAPI || !window.tokenAPI.workbenchStart) {
      setStatus('error');
      setError('The workbench is unavailable in this window.');
      return;
    }
    setItems([]);
    setResult(null);
    setError('');
    setStatus('running');
    const res = await window.tokenAPI.workbenchStart({
      prompt,
      cwd,
      ...(sessionId ? { resume: sessionId } : {}),
    });
    if (!res || res.error) {
      setStatus('error');
      setError((res && res.error) || 'Could not start.');
      return;
    }
    runIdRef.current = res.runId;
    setRunId(res.runId);
    setPrompt('');
  }, [prompt, cwd, sessionId]);

  const stop = useCallback(() => {
    if (runId && window.tokenAPI?.workbenchStop) window.tokenAPI.workbenchStop(runId);
  }, [runId]);

  // A session id belongs to ONE project directory. Carrying it across a project
  // change would make every later run fail with --resume against a session
  // Claude Code cannot find there.
  const pickProject = useCallback((next) => {
    setCwd(next);
    setSessionId(null);
    setItems([]);
    setResult(null);
    setError('');
  }, []);

  const newSession = useCallback(() => {
    setSessionId(null);
    setItems([]);
    setResult(null);
    setError('');
  }, []);

  const projectLabel = useMemo(() => {
    const hit = projects.find((p) => p.path === cwd);
    return hit ? hit.name || hit.path : cwd;
  }, [projects, cwd]);

  const busy = status === 'running';

  return (
    <section className="card workbench">
      <WinHeader
        title="Workbench"
        subtitle={projectLabel ? `Claude, in ${projectLabel}` : 'Powered by Claude'}
        eyebrow="On this machine"
      />

      <div className="wb-body">
        <aside className="wb-side">
          <p className="wb-group">Projects</p>
          {projects.length === 0 ? (
            <p className="wb-empty-note">No projects yet — run Claude Code once in a repo.</p>
          ) : null}
          {projects.map((p) => (
            <button
              key={p.path}
              type="button"
              className={`wb-proj${p.path === cwd ? ' on' : ''}`}
              onClick={() => pickProject(p.path)}
              disabled={busy}
              title={p.path}
            >
              <FolderGit2 size={14} strokeWidth={2} />
              <span className="wb-proj-body">
                <span className="wb-proj-name">{p.name || p.path}</span>
                <span className="wb-proj-path">{p.path}</span>
              </span>
            </button>
          ))}

          <p className="wb-group">Session</p>
          <button type="button" className="wb-new" onClick={newSession} disabled={busy}>
            <Plus size={13} strokeWidth={2} /> New session
          </button>
          <p className="wb-session-state">
            {sessionId ? 'Continuing this session' : 'A fresh session starts on your next run'}
          </p>
        </aside>

        <div className="wb-main">
      <div className="wb-stream" ref={scrollRef}>
        {items.length === 0 && !busy ? (
          <p className="panel-sub wb-empty">
            Describe what you want done in this project. It runs here on your machine, on your own
            Claude subscription — nothing is shared unless you choose to share it.
            <br />
            <strong>It edits files in the project you pick.</strong> Commit or stash anything you
            are not ready to lose first.
          </p>
        ) : null}
        {items.map((item, i) => (
          <StreamItem key={i} item={item} />
        ))}
        {busy ? <div className="ps-loading wb-working">Working…</div> : null}
      </div>

      {result ? (
        <div className="wb-result">
          {result.turns != null ? <span>{result.turns} turns</span> : null}
          {result.costUsd != null ? <span>${result.costUsd.toFixed(3)}</span> : null}
          {result.durationMs != null ? <span>{Math.round(result.durationMs / 1000)}s</span> : null}
        </div>
      ) : null}

      {status === 'error' && error ? <div className="ps-error wb-error">{error}</div> : null}

      <div className="wb-compose">
        <textarea
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          placeholder="What should Claude do in this project?"
          rows={3}
          disabled={busy}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && prompt.trim() && cwd) run();
          }}
        />
        {busy ? (
          <button type="button" className="wb-stop" onClick={stop}>
            <Square size={14} strokeWidth={2} /> Stop
          </button>
        ) : (
          <button type="button" className="wb-run" onClick={run} disabled={!prompt.trim() || !cwd}>
            <Play size={14} strokeWidth={2} /> Run
          </button>
        )}
      </div>
        </div>
      </div>
    </section>
  );
}
