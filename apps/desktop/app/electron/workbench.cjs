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
 * The run is driven through the Agent SDK rather than by spawning `claude -p`
 * ourselves, for one reason: `-p` has nobody to ask, so anything needing
 * approval is auto-denied and `manual` mode could never work. `canUseTool` hands
 * the decision back here, so a permission prompt becomes a real question in the
 * Workbench. Messages arrive in the same stream-json shape either way, so
 * `normalize()` is unchanged.
 */

const fs = require('fs');
const claudeCli = require('./claude-cli.cjs');
const sdk = require('@anthropic-ai/claude-agent-sdk');
// Ropeteam project context over MCP. Gated on the org's own Collab knob.
const mcpContext = require('./mcp-context.cjs');

/**
 * What `claude --permission-mode` accepts, verbatim. The renderer names one but
 * never decides — an unknown value falls back to the safe default rather than
 * reaching the CLI, so a stale window cannot widen its own permissions.
 */
const PERMISSION_MODES = ['acceptEdits', 'auto', 'bypassPermissions', 'manual', 'dontAsk', 'plan'];
const DEFAULT_PERMISSION_MODE = 'acceptEdits';
/** What `claude --effort` accepts. Omitted entirely unless asked for. */
const EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'];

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
        // MCP connection status, straight from the SDK. A server that fails to
        // connect does NOT fail the run — the session just quietly lacks its
        // tools (measured in the Step 2 probe), which is invisible and
        // undebuggable unless this is carried through. `[]` when none are
        // registered, so a reader can tell "none configured" from "failed".
        mcpServers: Array.isArray(obj.mcp_servers)
          ? obj.mcp_servers.map((m) => ({ name: m && m.name, status: m && m.status }))
          : [],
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
/**
 * The `mcpServers` option for a run.
 *
 * Always a server: with Collab enabled it carries the context tools, and with it
 * disabled it carries a single marker that says so. Registering nothing was
 * measurably worse — a session that does not know the surface exists goes
 * looking for it in the member's own configuration.
 */
function mcpServersFor() {
  const servers = mcpContext.contextServer();
  return servers && Object.keys(servers).length ? { mcpServers: servers } : null;
}

function runnableCwd(cwd, rootOf, exists = fs.existsSync) {
  if (!cwd) return null;
  if (exists(cwd)) return cwd;
  const root = typeof rootOf === 'function' ? rootOf(cwd) : null;
  return root && root !== cwd && exists(root) ? root : null;
}

// ---------------------------------------------------------------------------
// Permission prompts.
//
// `claude -p` has nobody to ask, so anything needing approval is auto-denied —
// the SDK names this case "headless-agent auto-deny". The member saw "Edit tool
// permission isn't granted for that path" and then a Bash fallback blocked
// "pending approval that isn't coming through in this session", with no way to
// approve anything. `manual` mode could therefore never work here at all.
//
// The SDK's canUseTool hands the decision back to us, so the prompt becomes a
// real question in the Workbench. Answers travel by runId + request id; main
// validates both, and a run nobody is watching denies rather than hanging for
// ever holding an editing subprocess open.
// ---------------------------------------------------------------------------

const PERMISSION_TIMEOUT_MS = 10 * 60 * 1000;
const MAX_INPUT_PREVIEW = 2000;
let nextPermId = 1;

// Tool input carries whole file bodies. The renderer needs enough to decide,
// never the payload.
function previewInput(input) {
  const out = {};
  for (const [k, v] of Object.entries(input || {})) {
    if (v == null) continue;
    const str = typeof v === 'string' ? v : JSON.stringify(v);
    if (typeof str !== 'string') continue;
    out[k] = str.length > MAX_INPUT_PREVIEW ? `${str.slice(0, MAX_INPUT_PREVIEW)}…` : str;
  }
  return out;
}

function askPermission(entry, emit, toolName, input, opts = {}) {
  return new Promise((resolve) => {
    const id = String(nextPermId++);
    let settled = false;
    const settle = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      entry.pending.delete(id);
      resolve(result);
    };
    const timer = setTimeout(
      () => settle({ behavior: 'deny', message: 'Nobody answered, so this was not allowed.' }),
      PERMISSION_TIMEOUT_MS,
    );
    if (typeof timer.unref === 'function') timer.unref();

    entry.pending.set(id, { settle, suggestions: opts.suggestions });
    // Stopping a run must not leave the model waiting on a question.
    try {
      opts.signal?.addEventListener(
        'abort',
        () => settle({ behavior: 'deny', message: 'The run was stopped.' }),
        { once: true },
      );
    } catch { /* no signal on older SDKs */ }

    emit({
      type: 'permission',
      id,
      tool: String(toolName || 'tool'),
      input: previewInput(input),
      blockedPath: opts.blockedPath || null,
      reason: opts.decisionReason || null,
      canAlways: Array.isArray(opts.suggestions) && opts.suggestions.length > 0,
    });
  });
}

/** Answer a prompt. `decision` is 'allow' | 'always' | 'deny'. */
function answerPermission(runId, id, decision) {
  const entry = runs.get(runId);
  const pending = entry && entry.pending.get(String(id));
  if (!pending) return { ok: false };
  if (decision === 'allow') pending.settle({ behavior: 'allow' });
  else if (decision === 'always') {
    // The SDK's own suggestions are what "always" has to carry, or the next
    // identical call asks again.
    pending.settle(
      pending.suggestions?.length
        ? { behavior: 'allow', updatedPermissions: pending.suggestions }
        : { behavior: 'allow' },
    );
  } else pending.settle({ behavior: 'deny', message: 'You did not allow this.' });
  return { ok: true };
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
  const runId = String(nextRunId++);
  const abort = new AbortController();
  const entry = { cwd, stopped: false, abort, pending: new Map(), query: null };
  runs.set(runId, entry);

  let ended = false;
  let stderr = '';
  const emit = (evt) => {
    if (ended) return;
    if (Array.isArray(evt)) evt.forEach((e) => onEvent({ runId, ...e }));
    else if (evt) onEvent({ runId, ...evt });
  };
  const finish = (payload) => {
    if (ended) return;
    ended = true;
    for (const p of entry.pending.values()) p.settle({ behavior: 'deny', message: 'The run ended.' });
    entry.pending.clear();
    runs.delete(runId);
    onEvent({ runId, type: 'end', ...payload });
  };

  // Streaming input, not a plain string: interrupt() and the permission control
  // requests are only available in streaming mode.
  async function* input() {
    yield {
      type: 'user',
      parent_tool_use_id: null,
      session_id: resume || '',
      message: { role: 'user', content: String(prompt) },
    };
  }

  let q;
  try {
    q = sdk.query({
      prompt: input(),
      options: {
        cwd,
        permissionMode: mode,
        abortController: abort,
        pathToClaudeCodeExecutable: bin,
        env: claudeCli.childEnv(),
        canUseTool: (tool, toolInput, opts) => askPermission(entry, emit, tool, toolInput, opts),
        stderr: (d) => { stderr = (stderr + d).slice(-4000); },
        ...(model ? { model } : {}),
        ...(resume ? { resume } : {}),
        // Attached paths outside the project. Main decides this list; a run can
        // only ever reach a directory the member picked in the native dialog.
        ...(Array.isArray(addDirs) && addDirs.length ? { additionalDirectories: addDirs } : {}),
        ...(EFFORT_LEVELS.includes(effort) ? { extraArgs: { effort } } : {}),
        // Ropeteam project context over MCP — see mcp-context.cjs.
        ...(mcpServersFor() ?? {}),
      },
    });
  } catch (e) {
    runs.delete(runId);
    return { error: `Could not start Claude: ${e?.message || e}` };
  }
  entry.query = q;

  void (async () => {
    try {
      for await (const msg of q) emit(normalize(msg));
      finish(entry.stopped ? { ok: true, stopped: true } : { ok: true });
    } catch (e) {
      if (entry.stopped || abort.signal.aborted) finish({ ok: true, stopped: true });
      // stderr is diagnostic only. It never reaches the renderer as copy — raw
      // upstream text is not something a person should be shown.
      else finish({ ok: false, error: 'The session ended unexpectedly.', detail: stderr.slice(-500) });
    }
  })();

  return { runId };
}

/** Stop a run. interrupt() first so the CLI unwinds; abort is the hard stop. */
function stop(runId) {
  const entry = runs.get(runId);
  if (!entry) return { stopped: false };
  entry.stopped = true;
  for (const p of entry.pending.values()) p.settle({ behavior: 'deny', message: 'The run was stopped.' });
  entry.pending.clear();
  try {
    const r = entry.query?.interrupt?.();
    if (r && typeof r.catch === 'function') r.catch(() => entry.abort.abort());
  } catch {
    entry.abort.abort();
  }
  const timer = setTimeout(() => entry.abort.abort(), KILL_GRACE_MS);
  if (typeof timer.unref === 'function') timer.unref();
  return { stopped: true };
}

/** Kill everything still running — called on app quit so no run outlives us. */
function stopAll() {
  // Quit path: there is no later. Abort immediately rather than waiting on an
  // interrupt this process will not be alive to see through — otherwise a run
  // keeps editing the member's files with no window and no way to stop it.
  for (const [runId, entry] of [...runs.entries()]) {
    entry.stopped = true;
    for (const p of entry.pending.values()) p.settle({ behavior: 'deny', message: 'Quitting.' });
    entry.pending.clear();
    entry.abort.abort();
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
  answerPermission,
  start,
  stop,
  stopAll,
  activeCount,
  activeRun,
  normalize,
  PERMISSION_MODES,
  DEFAULT_PERMISSION_MODE,
  EFFORT_LEVELS,
  KILL_GRACE_MS,
};
