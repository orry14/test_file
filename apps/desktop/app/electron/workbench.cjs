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
    for (const block of obj.message.content || []) {
      if (block.type === 'text' && block.text) events.push({ type: 'text', text: block.text });
      else if (block.type === 'tool_use') {
        events.push({ type: 'tool', name: block.name || 'tool', input: block.input || {} });
      }
    }
    return events.length ? events : null;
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
function start({ prompt, cwd, model, resume } = {}, onEvent = () => {}) {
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

  const args = ['-p', '--output-format', 'stream-json', '--verbose', '--permission-mode', 'acceptEdits'];
  if (model) args.push('--model', model);
  if (resume) args.push('--resume', resume);

  let child;
  try {
    child = spawn(bin, args, { cwd, env: claudeCli.childEnv() });
  } catch (e) {
    return { error: `Could not start Claude: ${e?.message || e}` };
  }

  const runId = String(nextRunId++);
  runs.set(runId, { child, cwd });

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
    buf += chunk.toString('utf8');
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
    stderr = (stderr + c.toString('utf8')).slice(-4000);
  });

  child.on('error', (e) => finish({ ok: false, error: `Could not start Claude: ${e?.message || e}` }));
  child.on('close', (code) => {
    if (code === 0) finish({ ok: true });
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
function stop(runId) {
  const entry = runs.get(runId);
  if (!entry) return { stopped: false };
  try {
    entry.child.kill('SIGINT');
  } catch {
    /* already gone */
  }
  const timer = setTimeout(() => {
    try {
      entry.child.kill('SIGKILL');
    } catch {
      /* already gone */
    }
  }, KILL_GRACE_MS);
  if (typeof timer.unref === 'function') timer.unref();
  return { stopped: true };
}

/** Kill everything still running — called on app quit so no child outlives us. */
function stopAll() {
  for (const runId of [...runs.keys()]) stop(runId);
}

function activeCount() {
  return runs.size;
}

module.exports = { start, stop, stopAll, activeCount, normalize, MAX_LINE_BYTES, KILL_GRACE_MS };
