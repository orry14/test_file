'use strict';

// Runs the MEMBER'S OWN Claude Code CLI — the app's only route to a model.
//
// There is no shared Anthropic key anywhere in Ropeteam: every summary, title
// and narrative comes from the CLI the member is already logged into, on their
// own subscription. Two things make that safe:
//
//  - Subscription, not API billing: ANTHROPIC_API_KEY and friends are stripped
//    from the child env, so `claude -p` falls back to the logged-in session.
//  - Invisible to metrics: runs happen in a cwd whose basename is the
//    STORY_SCRATCH_MARKER, and dataReader.cjs skips any transcript under it —
//    so summarising work never inflates the member's own sessions or tokens.
//
// Extracted from story-gen.cjs so titler.cjs shares one binary probe, one env
// policy and one scratch dir rather than reimplementing them.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const { STORY_SCRATCH_MARKER } = require('./dataReader.cjs');

// A single call shouldn't run long; kill a wedged CLI so callers recover.
const DEFAULT_TIMEOUT_MS = 90 * 1000;

let dataDir = null;
let binaryPath; // undefined = not yet probed; null = probed, not found; string = found

function init(userDataPath) {
  dataDir = userDataPath;
}

// The throwaway working directory the CLI runs in. Its basename IS the marker,
// so Claude Code's cwd-encoded transcript path carries the marker and
// dataReader.cjs excludes it. Created on demand.
function scratchCwd() {
  const dir = path.join(dataDir || os.tmpdir(), STORY_SCRATCH_MARKER);
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch {
    /* best effort */
  }
  return dir;
}

// GUI-launched apps inherit a minimal PATH; augment it so `claude` and `which`
// resolve the same way they do in the user's terminal.
function augmentedPath() {
  const home = os.homedir();
  const extra = [
    path.join(home, '.claude', 'local'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    path.join(home, '.local', 'bin'),
    path.join(home, '.bun', 'bin'),
    '/usr/bin',
    '/bin',
  ];
  return [process.env.PATH || '', ...extra].filter(Boolean).join(path.delimiter);
}

// Child env: inherit, force the SUBSCRIPTION (not an API key), and a fixed PATH.
function childEnv() {
  const env = { ...process.env, PATH: augmentedPath() };
  // Any of these would make `claude -p` bill the API / a gateway instead of the
  // member's subscription. Removing them forces the logged-in subscription.
  delete env.ANTHROPIC_API_KEY;
  delete env.ANTHROPIC_AUTH_TOKEN;
  delete env.CLAUDE_CODE_OAUTH_TOKEN;
  return env;
}

// Locate the `claude` binary even when the member only ever launched Claude
// Code from the VSCode extension or the app (no `claude` on the GUI PATH).
// Cached across calls; returns an absolute path or 'claude' (PATH) or null.
function locateBinary() {
  if (binaryPath !== undefined) return binaryPath;
  binaryPath = null;
  const home = os.homedir();

  const direct = [
    path.join(home, '.claude', 'local', 'claude'),
    '/opt/homebrew/bin/claude',
    '/usr/local/bin/claude',
    path.join(home, '.local', 'bin', 'claude'),
    path.join(home, '.bun', 'bin', 'claude'),
  ];
  for (const p of direct) {
    try {
      if (fs.existsSync(p)) { binaryPath = p; return binaryPath; }
    } catch { /* keep looking */ }
  }

  // VSCode / Cursor / Insiders extension native binary.
  const extRoots = [
    path.join(home, '.vscode', 'extensions'),
    path.join(home, '.vscode-insiders', 'extensions'),
    path.join(home, '.cursor', 'extensions'),
  ];
  for (const root of extRoots) {
    let entries = [];
    try {
      entries = fs.readdirSync(root, { withFileTypes: true });
    } catch { continue; }
    // Newest-versioned dir last after sort → prefer it.
    const dirs = entries
      .filter((e) => e.isDirectory() && e.name.startsWith('anthropic.claude-code'))
      .map((e) => e.name)
      .sort();
    for (const name of dirs.reverse()) {
      const bin = path.join(root, name, 'resources', 'native-binary', 'claude');
      try {
        if (fs.existsSync(bin)) { binaryPath = bin; return binaryPath; }
      } catch { /* keep looking */ }
    }
  }

  // Last resort: rely on PATH resolution via `which`.
  try {
    const found = execFileSync('which', ['claude'], { env: childEnv() }).toString().trim();
    if (found) { binaryPath = found; return binaryPath; }
  } catch { /* not on PATH either */ }

  return binaryPath; // null
}

/** True when this machine can run a model at all. Cheap — the probe is cached. */
function available() {
  return !!locateBinary();
}

// Feed `prompt` on stdin, pin `model`, ask for JSON, return the assistant text.
// Resolves { text } on success or { error } on any failure (missing binary,
// non-zero exit, timeout, empty output) — never rejects, so callers can treat
// every failure as a quiet skip.
function run(prompt, model, timeoutMs = DEFAULT_TIMEOUT_MS) {
  return new Promise((resolve) => {
    const bin = locateBinary();
    if (!bin) return resolve({ error: 'no-claude-binary' });

    const args = ['-p', '--output-format', 'json'];
    if (model) args.push('--model', model);

    let child;
    try {
      child = spawn(bin, args, { cwd: scratchCwd(), env: childEnv() });
    } catch (e) {
      return resolve({ error: `spawn: ${e && e.message ? e.message : e}` });
    }

    let out = '';
    let err = '';
    let done = false;
    const finish = (v) => { if (!done) { done = true; clearTimeout(timer); resolve(v); } };
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* */ } finish({ error: 'timeout' }); }, timeoutMs);

    child.stdout.on('data', (d) => { out += d.toString(); });
    child.stderr.on('data', (d) => { err += d.toString(); });
    child.on('error', (e) => finish({ error: `run: ${e && e.message ? e.message : e}` }));
    child.on('close', (code) => {
      // The CLI writes some failures (auth, quota) to stdout, not stderr — fall
      // back to it, or `exit 1:` arrives with nothing after the colon.
      if (code !== 0) {
        const detail = (err.trim() || out.trim() || 'no output').slice(0, 200);
        return finish({ error: `exit ${code}: ${detail}` });
      }
      // Preferred: JSON envelope → `.result`. Fallback: treat stdout as text
      // (covers a CLI that ignored/lacked --output-format json).
      let text = '';
      try {
        const j = JSON.parse(out);
        text = (j && (j.result || j.text) ? (j.result || j.text) : '').trim();
      } catch {
        text = out.trim();
      }
      finish(text ? { text } : { error: 'empty-output' });
    });

    try {
      child.stdin.write(prompt);
      child.stdin.end();
    } catch (e) {
      finish({ error: `stdin: ${e && e.message ? e.message : e}` });
    }
  });
}

/**
 * Pull the first balanced JSON object/array out of a reply. The CLI often wraps
 * JSON in prose or a fenced block, so trusting the whole reply to parse loses
 * otherwise-good answers. String-aware, so a brace inside a quoted value
 * doesn't end the scan early. Returns { data } or { error }.
 */
function extractJson(text) {
  const start = (text || '').search(/[[{]/);
  if (start < 0) return { error: 'no-json' };
  const open = text[start];
  const close = open === '{' ? '}' : ']';
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (esc) { esc = false; continue; }
    if (ch === '\\') { esc = true; continue; }
    if (ch === '"') { inStr = !inStr; continue; }
    if (inStr) continue;
    if (ch === open) depth++;
    else if (ch === close) {
      depth--;
      if (depth === 0) {
        try {
          return { data: JSON.parse(text.slice(start, i + 1)) };
        } catch (e) {
          return { error: `bad-json: ${e && e.message ? e.message : e}` };
        }
      }
    }
  }
  return { error: 'unterminated-json' };
}

/** run() + extractJson(). Resolves { data } or { error }. */
async function runJson(prompt, model, timeoutMs) {
  const r = await run(prompt, model, timeoutMs);
  if (r.error) return r;
  return extractJson(r.text);
}

// Best-effort: clear any leftover scratch transcript project dirs so they don't
// accumulate on disk. They're already excluded from metrics; this is hygiene.
function cleanupScratchTranscripts() {
  const root = path.join(os.homedir(), '.claude', 'projects');
  let entries = [];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch { return; }
  for (const e of entries) {
    if (e.isDirectory() && e.name.includes(STORY_SCRATCH_MARKER)) {
      try {
        fs.rmSync(path.join(root, e.name), { recursive: true, force: true });
      } catch { /* best effort */ }
    }
  }
}

module.exports = {
  init,
  run,
  runJson,
  extractJson,
  available,
  locateBinary,
  scratchCwd,
  childEnv,
  cleanupScratchTranscripts,
  DEFAULT_TIMEOUT_MS,
};
