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
let lastMissAt = 0;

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

// nvm and fnm keep one bin dir per installed Node version; list them newest
// first so the claude found tracks the version the member actually uses.
function versionedBinDirs(root, tail) {
  let entries = [];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return [];
  }
  const num = (name) => name.replace(/^v/, '').split('.').map((p) => Number(p) || 0);
  return entries
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort((a, b) => {
      const pa = num(a);
      const pb = num(b);
      return pb[0] - pa[0] || pb[1] - pa[1] || pb[2] - pa[2];
    })
    .map((name) => path.join(root, name, ...tail));
}

// Bin dirs where `claude` commonly lands, across the version managers and
// package managers people actually use. One list so augmentedPath() (env) and
// locateBinary() (direct file probe) can never drift out of agreement.
function claudeDirs() {
  const home = os.homedir();
  return [
    path.join(home, '.claude', 'local'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    path.join(home, '.local', 'bin'),
    ...versionedBinDirs(path.join(home, '.nvm', 'versions', 'node'), ['bin']),
    ...versionedBinDirs(path.join(home, 'Library', 'Application Support', 'fnm', 'node-versions'), ['installation', 'bin']),
    ...versionedBinDirs(path.join(home, '.local', 'share', 'fnm', 'node-versions'), ['installation', 'bin']),
    path.join(home, '.npm-global', 'bin'),
    path.join(home, '.yarn', 'bin'),
    path.join(home, '.nodenv', 'shims'),
    path.join(home, '.bun', 'bin'),
    path.join(home, '.deno', 'bin'),
    path.join(home, '.volta', 'bin'),
    path.join(home, '.asdf', 'shims'),
    path.join(home, '.local', 'share', 'mise', 'shims'),
    path.join(home, 'Library', 'pnpm'),
    path.join(home, '.local', 'share', 'pnpm'),
    path.join(home, 'bin'),
    '/usr/bin',
    '/bin',
  ];
}

// The member's real login-shell PATH — the one their terminal sees. A GUI-
// launched app inherits a minimal PATH that omits every version manager, so a
// member with `claude` on their shell PATH still reads as "not installed". Ask
// the login shell once (interactive + login, so rc files that add to PATH run)
// and cache it; the sentinels fence the value off from shell banner noise.
let shellPath; // undefined = not probed; null = probed, unavailable; string = value
function loginShellPath() {
  if (shellPath !== undefined) return shellPath;
  shellPath = null;
  if (process.platform === 'win32') return shellPath;
  const shell = process.env.SHELL || '/bin/zsh';
  try {
    const raw = execFileSync(
      shell,
      ['-lic', "printf '%s%s%s' '__ROPE_PATH__' \"$PATH\" '__ROPE_PATH__'"],
      { timeout: 4000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
    );
    const m = raw.split('__ROPE_PATH__');
    if (m.length >= 3 && m[1].trim()) shellPath = m[1].trim();
  } catch { /* no login shell / timed out — fall back to the static dirs */ }
  return shellPath;
}

// GUI-launched apps inherit a minimal PATH; augment it so `claude` and `which`
// resolve the same way they do in the user's terminal.
function augmentedPath() {
  return [process.env.PATH || '', loginShellPath() || '', ...claudeDirs()]
    .filter(Boolean)
    .join(path.delimiter);
}

// Provider routing (Microsoft Foundry, Bedrock, Vertex) env vars. A member
// runs different Claude setups side by side — Foundry in one editor, the
// plain subscription in a terminal — and whichever terminal happened to
// launch this app would otherwise decide, invisibly, which one the app's
// generation bills. So ambient copies are stripped like an accidental API
// key: the app routes through a gateway ONLY when the member says so in
// Settings → Model access.
const PROVIDER_VARS = [
  'CLAUDE_CODE_USE_FOUNDRY', 'ANTHROPIC_FOUNDRY_RESOURCE', 'ANTHROPIC_FOUNDRY_API_KEY',
  'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX',
  'ANTHROPIC_VERTEX_PROJECT_ID', 'CLOUD_ML_REGION',
  'ANTHROPIC_MODEL', 'ANTHROPIC_SMALL_FAST_MODEL',
  'ANTHROPIC_DEFAULT_HAIKU_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL', 'ANTHROPIC_DEFAULT_OPUS_MODEL',
];

// Model-access env from the APP's own settings — KEY=VALUE lines a member
// pastes in Settings to point the app's background generation at their gateway
// (Foundry, Bedrock, a direct key). Injected into the app's child CLI runs
// ONLY: Claude Code in a terminal or editor never sees any of it. An entry
// here is explicit intent, so it survives the accidental-key strip below.
let modelEnvText = '';
let modelEnvCache = null;

// A direct Anthropic API key the member typed into its OWN Settings field,
// kept separate from the freeform Model access box so a plain key isn't mixed
// in with gateway routing. Explicit intent, so it survives the strip below.
let anthropicKey = '';

function parseModelEnv(text) {
  const out = {};
  for (const line of String(text || '').split('\n')) {
    const s = line.trim();
    if (!s || s.startsWith('#')) continue;
    const i = s.indexOf('=');
    if (i <= 0) continue;
    const k = s.slice(0, i).trim();
    const v = s.slice(i + 1).trim();
    if (/^[A-Z][A-Z0-9_]*$/.test(k) && v) out[k] = v;
  }
  return out;
}

function setModelEnv(text) {
  const t = typeof text === 'string' ? text : '';
  if (t === modelEnvText) return;
  modelEnvText = t;
  modelEnvCache = null;
  // A different credential is a different account: stale auth or limit state
  // must not keep gating (or greenlighting) the new one.
  authCache = null;
  clearLimit();
}

function setAnthropicKey(key) {
  const k = typeof key === 'string' ? key.trim() : '';
  if (k === anthropicKey) return;
  anthropicKey = k;
  // A different credential is a different account (same reset as setModelEnv).
  authCache = null;
  clearLimit();
}

function appModelEnv() {
  if (!modelEnvCache) modelEnvCache = parseModelEnv(modelEnvText);
  return modelEnvCache;
}

// Child env: inherit, force the member's OWN access (the logged-in
// subscription, or exactly what they typed into Model access), a fixed PATH.
function childEnv() {
  const env = { ...process.env, PATH: augmentedPath() };
  // Any of these would make `claude -p` bill the API directly instead of the
  // member's subscription. Removing them forces the logged-in session.
  delete env.ANTHROPIC_API_KEY;
  delete env.ANTHROPIC_AUTH_TOKEN;
  delete env.CLAUDE_CODE_OAUTH_TOKEN;
  // Ambient provider routing is stripped too — the launching terminal must
  // not decide which account the app bills (see PROVIDER_VARS above).
  for (const k of PROVIDER_VARS) delete env[k];
  // The dedicated Anthropic key is explicit intent, so it goes back in past the
  // strip — but BEFORE the advanced map, so a raw ANTHROPIC_API_KEY line in
  // Model access still wins (advanced overrides simple).
  if (anthropicKey) env.ANTHROPIC_API_KEY = anthropicKey;
  // Applied last: the app's own Model access setting is deliberate config,
  // including a gateway or a direct key the member chose for the app.
  Object.assign(env, appModelEnv());
  return env;
}

// Locate the `claude` binary even when the member only ever launched Claude
// Code from the VSCode extension or the app (no `claude` on the GUI PATH).
// Cached across calls; returns an absolute path or 'claude' (PATH) or null.
function locateBinary() {
  if (binaryPath !== undefined) return binaryPath;
  binaryPath = null;
  const home = os.homedir();

  const direct = claudeDirs().map((d) => path.join(d, 'claude'));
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

  lastMissAt = Date.now();
  return binaryPath; // null
}

// A cached miss is retryable — a found path is not. The single probe often
// fires seconds after login (the renderer's first poll), exactly when a slow
// shell rc can blow loginShellPath's 4s budget; cached forever, that race read
// as "not installed" for the whole app lifetime on a machine that has claude.
// Two throttles: window focus is a member looking at the verdict, background
// ticks ride through available() forever — the app lives in the tray, so the
// heal cannot depend on the window ever being raised.
const REPROBE_MIN_MS = 60 * 1000;
const BG_REPROBE_MIN_MS = 10 * 60 * 1000;

function shouldReprobe(cached, missedAt, now, minAgeMs) {
  return cached === null && now - missedAt >= minAgeMs;
}

function reprobeIfMissing(minAgeMs = REPROBE_MIN_MS) {
  if (!shouldReprobe(binaryPath, lastMissAt, Date.now(), minAgeMs)) return false;
  binaryPath = undefined;
  // Only a FAILED shell probe is worth retrying: a good PATH already covers
  // any dir a later install lands in, and re-running the probe is the one
  // recurring cost a claude-less machine would otherwise keep paying.
  if (shellPath === null) shellPath = undefined;
  return true;
}

function reprobe(minAgeMs) {
  if (!reprobeIfMissing(minAgeMs)) return;
  const found = locateBinary();
  if (found) console.log(`[claude-cli] claude found at ${found} on re-probe`);
}

/** True when the binary exists. Says NOTHING about whether it can authenticate. */
function available() {
  reprobe(BG_REPROBE_MIN_MS);
  return !!locateBinary();
}

// ---------------------------------------------------------------------------
// Can this machine actually generate?
//
// `available()` only ever meant "the binary is on disk", and for a long time
// that was the only gate. Measured on the live fleet: 13 of 36 members have an
// enrolled, active desktop app whose local generation has NEVER once run — the
// binary is there, `claude -p` cannot authenticate, and the server quietly
// generates instead. Nothing told the member and nothing counted the cost, so
// the failure was invisible from both ends for as long as it has existed.
//
// The probe runs under childEnv(), so it answers the only question that matters:
// can the command WE run authenticate. Asking any other way would report on a
// credential that generation does not use.
// ---------------------------------------------------------------------------

const AUTH_TTL_MS = 5 * 60 * 1000;
const AUTH_PROBE_TIMEOUT_MS = 10 * 1000;
let authCache = null;

function cacheAuth(value) {
  authCache = { at: Date.now(), value };
  return value;
}

// A real run that failed to authenticate outranks any cached probe: it is the
// operation itself reporting, not a question about it.
function noteAuthFailure(text) {
  if (!/authenticat|oauth session expired/i.test(String(text || ''))) return;
  cacheAuth({ ok: false, loggedIn: false, method: null, email: null, reason: 'auth-failed' });
}

// A quota reply is not an auth problem: the account is signed in, the binary
// works, and every call still fails until the subscription window resets.
// Remember it so callers stop hammering (the live line retries every 20s all
// day) and the UI can say why generation is paused. The backoff is generous
// rather than parsed from the reset text — one probing call per window is the
// cost of not parsing a human sentence; a successful run clears it early.
const LIMIT_BACKOFF_MS = 30 * 60 * 1000;
let limitUntil = 0;
let limitMessage = null;

function noteLimitFailure(text) {
  const s = String(text || '');
  if (!/hit your .{0,24}limit|usage limit reached|limit resets/i.test(s)) return;
  if (Date.now() >= limitUntil) console.error(`[claude-cli] ${s.slice(0, 140)} — pausing local generation`);
  limitMessage = s.slice(0, 200);
  limitUntil = Date.now() + LIMIT_BACKOFF_MS;
}

function limited() {
  return Date.now() < limitUntil;
}

function clearLimit() {
  limitUntil = 0;
  limitMessage = null;
}

// Signed-in but out of quota is still "cannot generate" — and not fixable by
// signing in, so it carries its own reason.
function withLimit(v) {
  return limited() ? { ...v, ok: false, reason: 'limit', limitMessage } : v;
}

function authStatus({ force = false } = {}) {
  // Window focus arrives as force:true — the moment a boot-time miss can heal.
  if (force) reprobe(REPROBE_MIN_MS);
  if (!force && authCache && Date.now() - authCache.at < AUTH_TTL_MS) {
    return Promise.resolve(withLimit(authCache.value));
  }
  const bin = locateBinary();
  if (!bin) return Promise.resolve(withLimit(cacheAuth({ ok: false, loggedIn: false, reason: 'no-claude-binary' })));

  return new Promise((resolve) => {
    let out = '';
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolve(cacheAuth(v)); } };
    let child;
    try {
      child = spawn(bin, ['auth', 'status'], { env: childEnv(), stdio: ['ignore', 'pipe', 'pipe'] });
    } catch {
      return finish({ ok: false, loggedIn: false, reason: 'probe-failed' });
    }
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } }, AUTH_PROBE_TIMEOUT_MS);
    child.stdout.on('data', (d) => { out += d; });
    child.on('error', () => { clearTimeout(timer); finish({ ok: false, loggedIn: false, reason: 'probe-failed' }); });
    // Exit code is 1 when signed out, but the JSON still arrives — read stdout,
    // not the status code.
    child.on('close', () => {
      clearTimeout(timer);
      let j = null;
      try { j = JSON.parse(out.trim()); } catch { /* no JSON on old CLIs */ }
      if (!j) return finish({ ok: false, loggedIn: false, reason: 'unreadable' });
      finish({
        ok: Boolean(j.loggedIn),
        loggedIn: Boolean(j.loggedIn),
        method: j.authMethod || null,
        email: j.email || null,
        reason: j.loggedIn ? null : 'signed-out',
      });
    });
  }).then(withLimit);
}

/** Binary present AND able to authenticate — the honest gate for generation. */
async function usable() {
  if (!locateBinary()) return false;
  return (await authStatus()).ok;
}

// Start the sign-in flow. The member never types a command: the CLI prints a
// verification URL, main opens it, and they approve in a browser they are
// already signed in to. No --email — pre-filling their Ropeteam address would
// push anyone whose Claude account is personal into the wrong account.
const SIGNIN_TIMEOUT_MS = 5 * 60 * 1000;

function signIn({ onUrl } = {}) {
  const bin = locateBinary();
  if (!bin) return Promise.resolve({ ok: false, error: 'no-claude-binary' });

  return new Promise((resolve) => {
    let seen = '';
    let sent = false;
    let child;
    try {
      child = spawn(bin, ['auth', 'login', '--claudeai'], {
        env: childEnv(),
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (e) {
      return resolve({ ok: false, error: String(e.message || e) });
    }
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } }, SIGNIN_TIMEOUT_MS);
    const watch = (buf) => {
      seen += buf;
      const url = (seen.match(/https:\/\/[^\s'"]+/) || [])[0];
      if (url && !sent) { sent = true; try { onUrl && onUrl(url); } catch { /* renderer gone */ } }
    };
    child.stdout.on('data', watch);
    child.stderr.on('data', watch);
    child.on('error', (e) => { clearTimeout(timer); resolve({ ok: false, error: String(e.message || e) }); });
    child.on('close', async () => {
      clearTimeout(timer);
      const st = await authStatus({ force: true });
      resolve({ ok: st.ok, error: st.ok ? null : 'not-completed' });
    });
  });
}

// Feed `prompt` on stdin, pin `model`, ask for JSON, return the assistant text.
// Resolves { text } on success or { error } on any failure (missing binary,
// non-zero exit, timeout, empty output) — never rejects, so callers can treat
// Pull the first complete `{...}` out of stdout so a stray notice or update
// banner sharing the pipe can't break the envelope parse.
function firstJsonObject(s) {
  const start = s.indexOf('{');
  if (start < 0) return null;
  let depth = 0, inStr = false, esc = false;
  for (let i = start; i < s.length; i += 1) {
    const c = s[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') inStr = false;
    } else if (c === '"') inStr = true;
    else if (c === '{') depth += 1;
    else if (c === '}') { depth -= 1; if (depth === 0) return s.slice(start, i + 1); }
  }
  return null;
}

// A result envelope is telemetry, not an answer — never let it become a summary.
function looksLikeEnvelope(s) {
  return /^\{/.test(s) && /"(is_error|session_id|num_turns|duration_api_ms)"\s*:/.test(s);
}

// every failure as a quiet skip. `extraArgs` lets a caller tighten the run,
// e.g. --allowedTools Read for a call that must only look at files.
function run(prompt, model, timeoutMs = DEFAULT_TIMEOUT_MS, extraArgs = []) {
  return new Promise((resolve) => {
    const bin = locateBinary();
    if (!bin) return resolve({ error: 'no-claude-binary' });

    const args = ['-p', '--output-format', 'json', ...extraArgs];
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
    const finish = (v) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (v && v.error) { noteAuthFailure(v.error); noteLimitFailure(v.error); }
      else clearLimit();
      resolve(v);
    };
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
      // Preferred: pull `.result` from the JSON envelope, even when a banner
      // shares the pipe and breaks a whole-stdout parse. Fallback: plain stdout
      // (a CLI that ignored/lacked --output-format json) — but never the
      // envelope itself, which is how raw `{"is_error":…}` leaked into cards.
      let text = '';
      const obj = firstJsonObject(out);
      if (obj) {
        try {
          const j = JSON.parse(obj);
          // An auth or quota failure can arrive as a well-formed envelope with a
          // ZERO exit code: `is_error` is the only thing that says so.
          if (j && j.is_error) return finish({ error: String(j.result || 'cli-error').slice(0, 200) });
          text = (j && (j.result || j.text) ? (j.result || j.text) : '').trim();
        } catch { /* fall through to plain-text */ }
      }
      if (!text) {
        const raw = out.trim();
        text = looksLikeEnvelope(raw) ? '' : raw;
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
async function runJson(prompt, model, timeoutMs, extraArgs) {
  const r = await run(prompt, model, timeoutMs, extraArgs);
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
  authStatus,
  usable,
  signIn,
  init,
  run,
  runJson,
  extractJson,
  available,
  limited,
  noteLimitFailure,
  clearLimit,
  parseModelEnv,
  setModelEnv,
  setAnthropicKey,
  locateBinary,
  shouldReprobe,
  reprobeIfMissing,
  versionedBinDirs,
  claudeDirs,
  scratchCwd,
  childEnv,
  cleanupScratchTranscripts,
  DEFAULT_TIMEOUT_MS,
};
