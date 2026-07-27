'use strict';

// Progress-story generation on the MEMBER'S OWN Claude — no shared API key.
//
// Instead of the server generating each Individual Progress Story with one
// shared Anthropic key, the member's machine runs it through their own Claude
// Code CLI (their subscription) and pushes the finished narrative back. The
// server stays the source of truth for the EVIDENCE and the PROMPT (so the
// story's format is byte-identical to the old server path); this module only:
//   1. asks the server for the exact prompt (or a skip verdict),
//   2. runs `claude -p` locally, in a dedicated throwaway cwd,
//   3. posts the narrative back for caching.
//
// Two things make this safe:
//  - Subscription, not API billing: we strip ANTHROPIC_API_KEY (and friends)
//    from the child env so `claude -p` falls back to the logged-in subscription.
//  - Invisible to metrics: the run happens in a cwd whose basename is the
//    STORY_SCRATCH_MARKER, and dataReader.cjs skips any transcript under it — so
//    generating a summary never inflates the member's sessions/tokens/activity.
//
// Proactive + only-on-new-activity + throttled: on each refresh tick we ask the
// server whether the (member, window) story is stale; it answers `up_to_date` /
// `insufficient` / `ok`. We only spend a generation on `ok`. No Claude on the
// machine → we simply do nothing (the manager view falls back / shows the last
// story with a staleness label).

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const sync = require('./sync.cjs');
const { STORY_SCRATCH_MARKER } = require('./dataReader.cjs');

// EVERY window the manager UI offers is generated proactively, so any filter a
// manager picks (Today … All available) has a fresh story to read — a manager
// viewing someone ELSE can't trigger generation, so the member's own machine
// must produce them all ahead of time. This stays cheap: the server's
// only-on-new-activity gate returns "up_to_date" for unchanged windows (no CLI
// run, no cost), so spend happens only for windows that new work actually
// touched. Labels + from-bounds MUST match the shared WINDOWS/windowStart so
// each generated story lands in the exact cache slot the manager reads.
function midnightDate() { const d = new Date(); d.setHours(0, 0, 0, 0); return d; }
function mondayThisWeekDate() {
  const d = midnightDate();
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); // Monday = 0
  return d;
}
// SAME windows + from-bounds (and labels) as WINDOWS/windowStart in
// src/lib/aggregate.js and ProgressStory.jsx, so each generated story keys to
// the exact cache slot the manager's filter reads.
function storyWindows() {
  const now = new Date();
  const q = Math.floor(now.getMonth() / 3);
  return [
    { label: 'Today', from: midnightDate().toISOString() },
    { label: 'This Week', from: mondayThisWeekDate().toISOString() },
    { label: 'This Month', from: new Date(now.getFullYear(), now.getMonth(), 1).toISOString() },
    { label: 'Quarter', from: new Date(now.getFullYear(), q * 3, 1).toISOString() },
    { label: 'Year', from: new Date(now.getFullYear(), 0, 1).toISOString() },
    { label: 'All Time', from: new Date(0).toISOString() },
  ];
}

// Don't generate while the member is still actively working (mid-session): wait
// until they've been idle a few minutes, so a session's worth of changes folds
// into one generation and we never compete with their real work for rate limits.
const IDLE_GAP_MS = 5 * 60 * 1000;
// The proactive pass generates ONE window per call and rotates through them, so
// a full sweep is many short steps rather than one long 6-call batch that gets
// cut off (sleep / going active) after the first window. This is the pacing
// between those steps — roughly one window per refresh tick.
const PER_WINDOW_GAP_MS = 25 * 1000;
// A single generation shouldn't run long; kill a wedged CLI so the loop recovers.
const RUN_TIMEOUT_MS = 90 * 1000;

let dataDir = null;
let inFlight = false;
let windowCursor = 0;        // which window the next proactive step generates
let lastStepAt = 0;          // paces the one-window-per-step cadence
let coveredActivityMs = 0;   // activity level for which a full sweep is already done
let binaryPath; // undefined = not yet probed; null = probed, not found; string = found
// Last proactive step's result — pushed up on the heartbeat so a MANAGER can see
// whether this member's machine is actually generating, and why not if it isn't
// (e.g. no Claude binary), instead of just silence.
let lastStatus = { at: 0, window: '', outcome: 'none' };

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

  const candidates = [
    path.join(home, '.claude', 'local', 'claude'),
    '/opt/homebrew/bin/claude',
    '/usr/local/bin/claude',
    path.join(home, '.local', 'bin', 'claude'),
    path.join(home, '.bun', 'bin', 'claude'),
  ];
  for (const c of candidates) {
    try {
      if (fs.existsSync(c)) { binaryPath = c; return binaryPath; }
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

// Run one generation: feed `prompt` on stdin, pin `model`, ask for JSON, return
// the assistant text. Resolves { text } on success or { error } on any failure
// (missing binary, non-zero exit, timeout, empty output) — never rejects, so the
// proactive loop treats every failure as a quiet skip.
function runClaude(prompt, model) {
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
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* */ } finish({ error: 'timeout' }); }, RUN_TIMEOUT_MS);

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
      try { fs.rmSync(path.join(root, e.name), { recursive: true, force: true }); } catch { /* */ }
    }
  }
}

// Core: fetch the server-assembled prompt for (from, window), generate on the
// member's own Claude, push the narrative back, and return the saved story.
// Returns { story } (either the still-fresh cached one or a freshly generated +
// pushed one), { skipped } (nothing to do), or { error } (generation failed).
async function generateForWindow({ settings, from, window }) {
  const prep = await sync.fetchStoryEvidence({ settings, from, window });
  // Server says the cached story still reflects the latest work — reuse it,
  // don't spend a generation.
  if (prep && prep.status === 'up_to_date') return { story: prep.story };
  if (!prep || prep.status !== 'ok') {
    return { skipped: (prep && (prep.status || prep.reason)) || 'no-evidence' };
  }

  const gen = await runClaude(prep.prompt, prep.model);
  if (gen.error) return { error: gen.error };

  const saved = await sync.pushStory({
    settings,
    from: prep.from,
    to: prep.to,
    window: prep.windowLabel || window,
    narrative: gen.text,
    counts: prep.evidence,
    model: `${prep.model || 'claude'} (member CLI)`,
  });
  cleanupScratchTranscripts();
  // pushStory returns the saved ProgressStory; fall back to a local shape if the
  // server response was unexpected, so the caller always gets a usable story.
  const story = saved && saved.narrative ? saved : {
    narrative: gen.text,
    createdAt: new Date().toISOString(),
    windowFrom: prep.from,
    windowTo: prep.to,
    windowLabel: prep.windowLabel || window,
    model: prep.model,
  };
  return { story };
}

// Proactive entry point — call on each refresh tick. The member does NOTHING;
// this quietly keeps ALL their story windows generated on their own Claude.
//
// Reliability by design: it generates ONE window per call and rotates through
// them, instead of a single 6-call batch. So a full sweep is many short,
// independent steps — if the machine sleeps or the member goes active, at most
// one in-progress window is lost, and the next tick simply continues the
// rotation. Each generated window persists on its own.
//
// It also stops working once every window covers the latest activity, and only
// wakes again when the member does new work — so an idle member costs nothing
// (no polling), while new work triggers a fresh sweep automatically.
//
// No-ops unless: sync is enabled+enrolled (checked inside fetchStoryEvidence),
// a Claude binary exists, the member is idle (not mid-session), and there's new
// work to cover. Best-effort; returns a small status object for logging only.
async function refreshStories({ settings, lastActivityMs } = {}) {
  if (inFlight) return { skipped: 'in-flight' };
  const now = Date.now();
  const activity = typeof lastActivityMs === 'number' ? lastActivityMs : 0;

  // Don't compete with the member's real work — only sweep while they're idle.
  if (activity && now - activity < IDLE_GAP_MS) return { skipped: 'active' };
  // Every window already covers the latest activity → nothing to do until they
  // do new work. This is what keeps an idle member from polling forever.
  if (activity && activity <= coveredActivityMs) return { skipped: 'covered' };
  // Pace: one window per step (~one per refresh tick), so `claude -p` calls are
  // spread out rather than fired six-at-once.
  if (now - lastStepAt < PER_WINDOW_GAP_MS) return { skipped: 'paced' };

  const windows = storyWindows();
  const w = windows[windowCursor];
  windowCursor += 1;
  if (windowCursor >= windows.length) {
    // Completed a full sweep for this activity level → rest until new work.
    windowCursor = 0;
    coveredActivityMs = activity;
  }

  inFlight = true;
  lastStepAt = now;
  try {
    const r = await generateForWindow({ settings, from: w.from, window: w.label });
    const outcome = r && r.story ? 'ok' : r && r.error ? `err:${r.error}` : (r && r.skipped) || 'none';
    lastStatus = { at: now, window: w.label, outcome };
    return { window: w.label, generated: !!(r && r.story) };
  } catch (e) {
    lastStatus = { at: now, window: w.label, outcome: `err:${e && e.message ? e.message : e}` };
    return { skipped: `error:${e && e.message ? e.message : e}` };
  } finally {
    inFlight = false;
  }
}

// Generator health for the heartbeat: whether a Claude binary was found, and the
// last proactive step's outcome (ok / a skip reason / err:<reason>). Lets a
// manager see why a member's stories aren't appearing without touching their
// machine. Cheap — locateBinary() is cached.
function getStatus() {
  return {
    binary: locateBinary() ? 'found' : 'missing',
    lastAt: lastStatus.at,
    lastWindow: lastStatus.window,
    lastOutcome: lastStatus.outcome,
  };
}

// On-demand entry point — for a member generating their OWN story right now
// (self-view / Regenerate). No throttle/idle gate; returns { story } or
// { error } for the UI. Only the caller's OWN machine can do this (it has the
// member's Claude); a manager viewing someone else reads the cache instead.
async function generateNow({ settings, from, window } = {}) {
  if (inFlight) return { error: 'busy' };
  inFlight = true;
  try {
    // from/window come from the UI's selected filter, so on-demand self-gen
    // targets the exact window the member is viewing.
    return await generateForWindow({ settings, from: from || mondayThisWeekDate().toISOString(), window: window || 'This Week' });
  } catch (e) {
    return { error: e && e.message ? e.message : String(e) };
  } finally {
    inFlight = false;
  }
}

module.exports = { init, refreshStories, generateNow, getStatus, locateBinary };
