/**
 * The Workbench runner — an interactive `claude` session streamed into the app.
 *
 * Sibling of claude-cli.cjs, and it borrows that module's two load-bearing
 * pieces: `locateBinary()` (a GUI app inherits a minimal PATH) and `childEnv()`
 * (which strips ANTHROPIC_API_KEY / ANTHROPIC_AUTH_TOKEN / CLAUDE_CODE_OAUTH_TOKEN
 * so a run bills the member's own subscription, never a key).
 *
 * ONE DELIBERATE DIFFERENCE, and it is the whole point of this file: claude-cli
 * runs in a scratch cwd that dataReader excludes, because summarising a member's
 * work must never inflate their own metrics. The Workbench does the opposite —
 * it runs in the member's REAL project directory, so the transcript lands in
 * ~/.claude/projects like any terminal session and the work self-reports through
 * the pipeline that already exists. `cwd` is therefore REQUIRED here; there is no
 * default and no scratch fallback. A test pins that.
 *
 * Output is `--output-format stream-json --verbose`: newline-delimited JSON,
 * normalized here into a small event vocabulary the renderer understands.
 */

const { spawn } = require('child_process');
const fs = require('fs');
const claudeCli = require('./claude-cli.cjs');

/**
 * What `claude --permission-mode` accepts, verbatim. The renderer names one but
 * never decides — an unknown value falls back to the safe default rather than
 * reaching the CLI, so a stale window cannot widen its own permissions.
 */
const PERMISSION_MODES = ['acceptEdits', 'auto', 'bypassPermissions', 'manual', 'dontAsk', 'plan'];
const DEFAULT_PERMISSION_MODE = 'acceptEdits';
/** What `claude --effort` accepts. Omitted entirely unless asked for. */
const EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'];

/** A single NDJSON line past this is treated as unparseable rather than buffered. */
const MAX_LINE_BYTES = 8 * 1024 * 1024;
/** Grace between SIGINT and SIGKILL when a run is stopped. */
const KILL_GRACE_MS = 3000;

/** runId → { child, cwd } */
const runs = new Map();
let nextRunId = 1;

/**
 * Normalize one stream-json object into the renderer's vocabulary.
 * Returns null for lines that carry nothing worth showing.
 */
function normalize(obj) {
  if (!obj || typeof obj !== 'object') return null;

  if (obj.type === 'system') {
    if (obj.subtype === 'init') {
      return {
        type: 'init',
        sessionId: obj.session_id || null,
        cwd: obj.cwd || null,
        model: obj.model || null,
        tools: Array.isArray(obj.tools) ? obj.tools.length : 0,
      };
    }
    // Hook chatter fires on every session because the member's own .claude
    // config loads. It is noise to a reader, so it is dropped, not surfaced.
    return null;
  }

  if (obj.type === 'assistant' && obj.message) {
    // An auth failure arrives as a normal assistant message carrying an error
    // field — the stream still completes, so without this it would render as
    // ordinary text instead of "sign in".
    if (obj.error === 'authentication_failed' || obj.is_api_error_message) {
      return { type: 'auth', message: textOf(obj.message) };
    }
    const events = [];
    const content = Array.isArray(obj.message.content) ? obj.message.content : [];
    for (const block of content) {
      if (block.type === 'text' && block.text) events.push({ type: 'text', text: block.text });
      else if (block.type === 'thinking' && block.thinking) {
        events.push({ type: 'thinking', text: block.thinking });
      } else if (block.type === 'tool_use') {
        events.push({
          type: 'tool',
          id: block.id || null,
          name: block.name || 'tool',
          input: block.input || {},
        });
      }
    }
    if (!events.length) return null;
    // Message boundaries and subagent parentage both matter to the reader: the
    // first flag lets the renderer start a fresh turn per message instead of
    // welding a whole run into one, and the parent id keeps a subagent's words
    // out of the main transcript's voice.
    events[0].first = true;
    if (obj.parent_tool_use_id) {
      for (const e of events) e.parentToolUseId = obj.parent_tool_use_id;
    }
    return events;
  }

  // Tool results come back as user-typed lines. Carrying them through is what
  // lets a live run read like its own history — result attached to the call.
  if (obj.type === 'user' && obj.message) {
    const events = [];
    const content = Array.isArray(obj.message.content) ? obj.message.content : [];
    for (const block of content) {
      if (block.type !== 'tool_result' || !block.tool_use_id) continue;
      const text =
        typeof block.content === 'string'
          ? block.content
          : Array.isArray(block.content)
            ? block.content.map((b) => (b && b.type === 'text' ? b.text : '')).join('')
            : '';
      events.push({
        type: 'toolResult',
        id: block.tool_use_id,
        text: text.slice(0, 4000),
        isError: Boolean(block.is_error),
      });
    }
    if (!events.length) return null;
    if (obj.parent_tool_use_id) {
      for (const e of events) e.parentToolUseId = obj.parent_tool_use_id;
    }
    return events;
  }

  if (obj.type === 'result') {
    return {
      type: 'result',
      ok: !obj.is_error,
      sessionId: obj.session_id || null,
      costUsd: typeof obj.total_cost_usd === 'number' ? obj.total_cost_usd : null,
      durationMs: typeof obj.duration_ms === 'number' ? obj.duration_ms : null,
      turns: typeof obj.num_turns === 'number' ? obj.num_turns : null,
      error: obj.is_error ? String(obj.result || 'run failed') : null,
    };
  }

  return null;
}

function textOf(message) {
  const blocks = (message && message.content) || [];
  return blocks
    .filter((b) => b && b.type === 'text')
    .map((b) => b.text)
    .join('')
    .trim();
}

/**
 * Start a run. `onEvent(evt)` receives normalized events; it is never called
 * after the `end` event. Returns `{ runId }` or `{ error }` — never throws.
 */
// A session records the directory it ran in, and for a git worktree that
// directory is temporary — measured on one machine, 8 of 64 sessions point at a
// worktree that has since been removed. Resuming one failed the run outright
// with "that project folder is missing", which reads as though the PROJECT were
// gone rather than one throwaway checkout of it. Fall back to the repo the
// worktree belonged to: the same code, and still on disk.
function runnableCwd(cwd, rootOf, exists = fs.existsSync) {
  if (!cwd) return null;
  if (exists(cwd)) return cwd;
  const root = typeof rootOf === 'function' ? rootOf(cwd) : null;
  return root && root !== cwd && exists(root) ? root : null;
}

function start({ prompt, cwd, model, resume, permissionMode, effort, addDirs } = {}, onEvent = () => {}) {
  if (!prompt || !String(prompt).trim()) return { error: 'Nothing to send.' };
  // No default and no scratch fallback: a Workbench session must be attributable
  // to a real project or it should not run at all.
  if (!cwd) return { error: 'Pick a project first.' };
  try {
    if (!fs.statSync(cwd).isDirectory()) return { error: 'That project folder is missing.' };
  } catch {
    return { error: 'That project folder is missing.' };
  }

  const bin = claudeCli.locateBinary();
  if (!bin) return { error: 'Claude Code is not installed on this machine.' };

  const mode = PERMISSION_MODES.includes(permissionMode) ? permissionMode : DEFAULT_PERMISSION_MODE;
  const args = ['-p', '--output-format', 'stream-json', '--verbose', '--permission-mode', mode];
  if (model) args.push('--model', model);
  if (EFFORT_LEVELS.includes(effort)) args.push('--effort', effort);
  if (resume) args.push('--resume', resume);
  // Attached paths outside the project. Main decides this list; a run can only
  // ever reach a directory the member picked in the native dialog.
  for (const d of Array.isArray(addDirs) ? addDirs : []) args.push('--add-dir', d);

  let child;
  try {
    // detached: its own process group, so a stop signals the tool
    // subprocesses claude spawned too — not just claude itself.
    child = spawn(bin, args, { cwd, env: claudeCli.childEnv(), detached: true });
  } catch (e) {
    return { error: `Could not start Claude: ${e?.message || e}` };
  }

  const runId = String(nextRunId++);
  const entry = { child, cwd, stopped: false };
  runs.set(runId, entry);

  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  let buf = '';
  let ended = false;
  const emit = (evt) => {
    if (ended) return;
    if (Array.isArray(evt)) evt.forEach((e) => onEvent({ runId, ...e }));
    else if (evt) onEvent({ runId, ...evt });
  };
  const finish = (payload) => {
    if (ended) return;
    ended = true;
    runs.delete(runId);
    onEvent({ runId, type: 'end', ...payload });
  };

  child.stdout.on('data', (chunk) => {
    buf += chunk;
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl);
      buf = buf.slice(nl + 1);
      if (!line.trim()) continue;
      if (line.length > MAX_LINE_BYTES) continue;
      try {
        emit(normalize(JSON.parse(line)));
      } catch {
        /* a partial or non-JSON line is not worth surfacing */
      }
    }
    // A single unterminated line must not grow without bound.
    if (buf.length > MAX_LINE_BYTES) buf = '';
  });

  // stderr is diagnostic only. It never reaches the renderer as copy — raw
  // upstream text is not something a person should be shown.
  let stderr = '';
  child.stderr.on('data', (c) => {
    stderr = (stderr + c).slice(-4000);
  });

  child.on('error', (e) => finish({ ok: false, error: `Could not start Claude: ${e?.message || e}` }));
  child.on('close', (code) => {
    // A final line can arrive without its newline — and that line is the
    // terminal result, carrying cost and the session id.
    const tail = buf.trim();
    if (tail && tail.length <= MAX_LINE_BYTES) {
      try {
        emit(normalize(JSON.parse(tail)));
      } catch {
        /* partial JSON at exit is expected when a run is stopped */
      }
    }
    if (entry.stopped) finish({ ok: true, stopped: true });
    else if (code === 0) finish({ ok: true });
    else finish({ ok: false, error: 'The session ended unexpectedly.', detail: stderr.slice(-500) });
  });

  try {
    child.stdin.write(String(prompt));
    child.stdin.end();
  } catch (e) {
    finish({ ok: false, error: `Could not send the prompt: ${e?.message || e}` });
  }

  return { runId };
}

/** Stop a run: SIGINT, escalating to SIGKILL if it does not exit. */
function signalGroup(child, sig) {
  // Negative pid = the whole group, so tool subprocesses die with the run.
  try {
    process.kill(-child.pid, sig);
  } catch {
    try {
      child.kill(sig);
    } catch {
      /* already gone */
    }
  }
}

function stop(runId) {
  const entry = runs.get(runId);
  if (!entry) return { stopped: false };
  entry.stopped = true;
  signalGroup(entry.child, 'SIGINT');
  const timer = setTimeout(() => signalGroup(entry.child, 'SIGKILL'), KILL_GRACE_MS);
  if (typeof timer.unref === 'function') timer.unref();
  return { stopped: true };
}

/** Kill everything still running — called on app quit so no child outlives us. */
function stopAll() {
  // Quit path: there is no later. SIGKILL the group immediately rather than
  // scheduling an escalation the exiting process will never run — otherwise a
  // run keeps editing the member's files with no window and no way to stop it.
  for (const [runId, entry] of [...runs.entries()]) {
    entry.stopped = true;
    signalGroup(entry.child, 'SIGKILL');
    runs.delete(runId);
  }
}

function activeCount() {
  return runs.size;
}

/** The run in flight, so a renderer that remounts mid-run can re-adopt it. */
function activeRun() {
  const [runId, entry] = [...runs.entries()][0] || [];
  return runId ? { runId, cwd: entry.cwd } : null;
}

module.exports = {
  runnableCwd,
  start,
  stop,
  stopAll,
  activeCount,
  activeRun,
  normalize,
  PERMISSION_MODES,
  DEFAULT_PERMISSION_MODE,
  EFFORT_LEVELS,
  MAX_LINE_BYTES,
  KILL_GRACE_MS,
};
