'use strict';

// Build-event screenshots: when a live session runs a build/dev command
// (vite build, npm run build, electron-builder, …), capture a screenshot of
// the app being developed and attach it to the session's feed with a caption
// of what was just updated.
//
// Window matching is conservative and staged. Title matching against project
// aliases comes first (project name, localhost/dev-server, the app's product
// name, titles learned from earlier confirmed matches). When that finds
// nothing, two local fallbacks run: the dev server is probed for the page
// title it actually serves, and running processes launched from the project
// are mined for app names (a dev build titled "Electron" or a native app
// carries no project name in its title, so those never matched before).
// Vision is the opt-in last resort: up to three candidate thumbnails go to
// the member's own Claude CLI, which says which window — if any — is the app
// being built. Whatever the stage, a window is only ever saved with a
// positive identity tie; ambiguity is a skip, never a guess. Requires macOS
// Screen Recording permission (the first attempt registers the app in
// System Settings → Privacy → Screen Recording).

const fs = require('fs');
const path = require('path');
const http = require('http');
const { execFile } = require('child_process');
const { repoRootOf } = require('./dataReader.cjs');
const visionMatch = require('./vision-match.cjs');
const { BUILD_RE, safeShotCaption } = require('./shot-caption.cjs');
const { desktopCapturer, systemPreferences, dialog, shell } = require('electron');
const LIVE_WINDOW_MS = 10 * 60 * 1000;
const COOLDOWN_MS = 5 * 60 * 1000;     // max one shot per session per 5 min
const RECENT_CMD_MS = 6 * 60 * 1000;   // build must be recent to matter

let dataDir = null;
let inFlight = false;

function init(userDataPath) {
  dataDir = path.join(userDataPath, 'screenshots');
  fs.mkdirSync(dataDir, { recursive: true });
  visionMatch.init(userDataPath);
}

const ledgerPath = () => path.join(dataDir, 'ledger.json');
function readLedger() {
  try { return JSON.parse(fs.readFileSync(ledgerPath(), 'utf8')); } catch { return { shots: [] }; }
}
function writeLedger(l) { fs.writeFileSync(ledgerPath(), JSON.stringify(l, null, 2)); }

// Attach existing screenshots to their sessions (sync, no capture).
function applyVisuals(sessions) {
  const shots = readLedger().shots;
  if (!shots.length) return sessions;
  const bySession = {};
  for (const sh of shots) (bySession[sh.sessionId] ||= []).push(sh);
  for (const s of sessions) {
    if (bySession[s.id]) s.visuals = bySession[s.id].sort((a, b) => (a.ts || '').localeCompare(b.ts || ''));
  }
  return sessions;
}

// Sync-sized copies of the latest shot per session, decorated as `s.shot` so
// the sync payload can carry them into work reports and stories. The full PNGs
// stay local; what leaves is a downscaled JPEG. Encoded once per file and
// cached — this runs on every refresh tick.
const SHOT_MAX_WIDTH = 720;
const SHOT_JPEG_QUALITY = 60;
const SHOT_MAX_SESSIONS = 8;
const shotCache = new Map(); // path -> { dataUrl }

function encodeShot(shotPath) {
  const hit = shotCache.get(shotPath);
  if (hit) return hit.dataUrl;
  try {
    const { nativeImage } = require('electron');
    let img = nativeImage.createFromPath(shotPath);
    if (img.isEmpty()) return null;
    const { width } = img.getSize();
    if (width > SHOT_MAX_WIDTH) img = img.resize({ width: SHOT_MAX_WIDTH });
    const dataUrl = `data:image/jpeg;base64,${img.toJPEG(SHOT_JPEG_QUALITY).toString('base64')}`;
    // A ledger holds ≤200 shots; caching every encode is bounded by that.
    shotCache.set(shotPath, { dataUrl });
    return dataUrl;
  } catch {
    return null;
  }
}

function attachSyncShots(sessions) {
  const withVisuals = sessions
    .filter((s) => (s.visuals || []).length)
    .map((s) => ({ s, latest: s.visuals[s.visuals.length - 1] }))
    .sort((a, b) => (b.latest.ts || '').localeCompare(a.latest.ts || ''));
  // Only the newest few sessions carry an image — older work is in the report
  // as text either way, and the payload stays small.
  for (const { s, latest } of withVisuals.slice(0, SHOT_MAX_SESSIONS)) {
    const dataUrl = encodeShot(latest.path);
    if (dataUrl) s.shot = { ts: latest.ts, caption: latest.caption, dataUrl };
  }
  return sessions;
}

// Score a window title against the project being built.
// Never capture these, whatever else matches.
const DENY_RE =
  /\b(slack|mail|gmail|outlook|messages?|whatsapp|telegram|signal|1password|keychain|bitwarden|lastpass|notes|calendar|zoom|meet|teams|banking?|paypal|stripe dashboard)\b/i;

// Generic tokens that identify nothing.
const STOP = new Set([
  'api', 'app', 'apps', 'web', 'www', 'src', 'lib', 'dev', 'test', 'tests', 'main',
  'client', 'server', 'site', 'code', 'work', 'repo', 'project', 'frontend', 'backend',
]);

// What this project calls itself, for matching a window title.
function projectAliases(projectName, projectPath) {
  const out = new Set();
  const add = (v) => {
    const x = String(v || '').trim().toLowerCase();
    if (x.length >= 3) out.add(x);
  };
  add(projectName);
  for (const tok of String(projectName || '').split(/[-_. ]+/)) {
    if (tok.length >= 4 && !STOP.has(tok.toLowerCase())) add(tok);
  }

  const root = (projectPath && repoRootOf(projectPath)) || projectPath;
  if (root) {
    try {
      const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
      add(pkg.name);
      add(pkg.productName);
      add(pkg.displayName);
      add(pkg.build && pkg.build.productName);
      // A dev server on a known port is a strong identity signal — far stronger
      // than a folder name, because the member only has one thing on that port.
      const scripts = Object.values(pkg.scripts || {}).join(' ');
      const m = scripts.match(/--port[= ](\d{4,5})/);
      if (m) out.add(`localhost:${m[1]}`);
    } catch { /* no package.json — fine, other aliases still apply */ }
    for (const rel of ['index.html', 'public/index.html', 'app/index.html']) {
      try {
        const html = fs.readFileSync(path.join(root, rel), 'utf8');
        const m = html.match(/<title>([^<]{2,60})<\/title>/i);
        if (m) { add(m[1]); break; }
      } catch { /* try the next candidate */ }
    }
  }
  return out;
}

// Identity match is required; localhost only boosts it.
function scoreWindow(title, aliases) {
  const t = (title || '').toLowerCase();
  if (!t || DENY_RE.test(t)) return 0;
  let hit = '';
  for (const a of aliases || []) {
    if (a && t.includes(a)) { if (a.length > hit.length) hit = a; }
  }
  if (!hit) return 0;
  // Longer aliases are less likely to be coincidence.
  let score = hit.length >= 6 ? 10 : 6;
  if (/localhost|127\.0\.0\.1|:\d{4}\b/.test(t)) score += 4;
  if (/vite|webpack|next\.js/.test(t)) score += 2;
  return score;
}

// Windows that may take part in fallback matching at all: named, not on the
// deny list, and never our own window.
function candidateWindows(sources, productName) {
  const own = String(productName || '').trim().toLowerCase();
  return (sources || []).filter((src) => {
    const t = String(src.name || '').trim();
    if (!t || DENY_RE.test(t)) return false;
    if (own && t.toLowerCase().includes(own)) return false;
    return true;
  });
}

// Ports the project DECLARED for itself — --port/PORT= in the build command
// or package.json scripts. Framework-default ports are deliberately not
// guessed: another project's dev server squatting 5173 would hand us its own
// page title as an identity and its window would match it, so a guessed port
// can capture the wrong project entirely.
function portsFromBuild(cmd, projectPath) {
  const out = [];
  const add = (port) => {
    const p = Number(port);
    if (p >= 1024 && p <= 65535 && !out.includes(p)) out.push(p);
  };
  let scripts = '';
  const root = (projectPath && repoRootOf(projectPath)) || projectPath;
  if (root) {
    try {
      scripts = Object.values(JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).scripts || {}).join(' ');
    } catch { /* no package.json */ }
  }
  for (const src of [String(cmd || ''), scripts]) {
    const m = src.match(/--port[= ](\d{4,5})/);
    if (m) add(m[1]);
    const e = src.match(/\bPORT=(\d{4,5})/);
    if (e) add(e[1]);
  }
  return out.slice(0, 3);
}

// Ask the dev server itself what it calls the page. Only project-declared
// ports are probed, and the served <title> still has to appear in an actual
// window title before anything is captured.
function probeDevServer(ports) {
  if (!ports.length) return Promise.resolve(null);
  const one = (port) =>
    new Promise((resolve) => {
      let body = '';
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        const m = body.match(/<title>([^<]{2,60})<\/title>/i);
        resolve({ port, title: m ? m[1].trim() : '' });
      };
      const req = http.get({ host: '127.0.0.1', port, path: '/', timeout: 500 }, (res) => {
        res.on('data', (d) => {
          body += d;
          if (body.length > 32768) res.destroy();
        });
        res.on('end', finish);
        res.on('close', finish);
      });
      req.on('timeout', () => { req.destroy(); if (!done) { done = true; resolve(null); } });
      req.on('error', () => { if (!done) { done = true; resolve(null); } });
    });
  return Promise.all(ports.map(one)).then((hits) => hits.find(Boolean) || null);
}

// App names mined from processes launched out of the project directory —
// the identity a dev build's window carries when its title doesn't. A .app
// bundle or a project-local binary gives a specific name; Electron run from
// the project's node_modules only proves "an Electron window is ours", so it
// lands in `generic` and needs the uniqueness rule.
const RUNNER_NAMES = new Set([
  'node', 'npm', 'npx', 'yarn', 'pnpm', 'bun', 'deno', 'python', 'python3', 'ruby',
  'java', 'sh', 'bash', 'zsh', 'make', 'cargo', 'go', 'dotnet', 'swift', 'flutter', 'electron',
]);

function processAliases(psOutput, root) {
  const specific = new Set();
  const generic = new Set();
  if (!root) return { specific, generic };
  for (const line of String(psOutput || '').split('\n')) {
    const idx = line.indexOf(root);
    if (idx === -1) continue;
    // Only the path token that starts at the root says anything about the
    // project — an editor opened WITH a project file must not become its
    // identity, and a truncated token (root itself contains a space) says
    // nothing reliable at all.
    const seg = line.slice(idx).split(/\s/)[0];
    if (seg.length < root.length) continue;
    if (/node_modules[/\\](\.bin[/\\])?electron\b|[/\\]Electron\.app[/\\]/.test(seg)) generic.add('electron');
    // A binary living in node_modules names a tool (vite, next…), never the project.
    if (/[/\\]node_modules[/\\]/.test(seg)) continue;
    for (const m of seg.matchAll(/[/\\]([^/\\]{2,60})\.app[/\\]/g)) {
      const name = m[1].trim().toLowerCase();
      if (name === 'electron') { generic.add('electron'); continue; }
      if (name.length >= 3 && !STOP.has(name) && !RUNNER_NAMES.has(name)) specific.add(name);
    }
    // Bare binary names count only when the executable itself lives under the
    // project — idx 0 means the command starts with the project path.
    if (idx === 0) {
      const base = (seg.split('/').pop() || '').toLowerCase();
      if (base && base.length >= 3 && !base.includes('.') && !STOP.has(base) && !RUNNER_NAMES.has(base)) {
        specific.add(base);
      }
    }
  }
  return { specific, generic };
}

function runningAppAliases(root) {
  return new Promise((resolve) => {
    const empty = { specific: new Set(), generic: new Set() };
    if (!root || process.platform === 'win32') return resolve(empty);
    execFile('ps', ['-axo', 'command='], { timeout: 1000, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) => {
      resolve(err ? empty : processAliases(stdout, root));
    });
  });
}

// Which unmatched windows are worth showing to the model first: ones a
// project-launched process vouches for, ones showing a local server, ones
// with short app-like titles. Long document titles sort last.
function rankVisionCandidates(candidates, generic = new Set()) {
  const rank = (src) => {
    const t = String(src.name || '').toLowerCase();
    let r = 0;
    for (const g of generic) if (t.includes(g)) r += 3;
    if (/localhost|127\.0\.0\.1|:\d{4}\b/.test(t)) r += 2;
    if (t.split(/\s+/).length <= 3) r += 1;
    return r;
  };
  return [...candidates].sort((a, b) => rank(b) - rank(a));
}

// Titles learned from confirmed matches, so the next build of the same
// project matches for free. Generic titles and host-app names are refused —
// a learned "Electron" or "Google Chrome" would claim every such window
// forever, and the vision model's app_name is free text we cannot trust to
// be the project's own name.
const HOST_APPS = new Set([
  'chrome', 'google chrome', 'safari', 'firefox', 'microsoft edge', 'edge', 'arc', 'brave', 'opera',
  'terminal', 'iterm', 'iterm2', 'warp', 'finder', 'code', 'visual studio code', 'cursor', 'xcode', 'electron',
]);

const aliasesPath = () => path.join(dataDir, 'window-aliases.json');
function readAliasFile() {
  try {
    const a = JSON.parse(fs.readFileSync(aliasesPath(), 'utf8'));
    return a && typeof a === 'object' && !Array.isArray(a) ? a : {};
  } catch { return {}; }
}

function isGenericTitle(t) {
  const x = String(t || '').trim().toLowerCase();
  return x.length < 4 || STOP.has(x) || HOST_APPS.has(x) || x === 'untitled';
}

function learnedAliases(projectKey) {
  if (!dataDir || !projectKey) return [];
  const list = readAliasFile()[projectKey];
  return (Array.isArray(list) ? list : [])
    .filter((t) => typeof t === 'string')
    .map((t) => t.toLowerCase());
}

function rememberAliases(projectKey, titles) {
  if (!dataDir || !projectKey) return;
  const fresh = [...new Set((titles || []).map((t) => String(t || '').trim()))]
    .filter((t) => t && !isGenericTitle(t) && !DENY_RE.test(t));
  if (!fresh.length) return;
  const all = readAliasFile();
  const cur = (Array.isArray(all[projectKey]) ? all[projectKey] : []).filter((x) => typeof x === 'string');
  for (const t of fresh) {
    if (!cur.some((x) => x.toLowerCase() === t.toLowerCase())) cur.push(t);
  }
  all[projectKey] = cur.slice(-8);
  try { fs.writeFileSync(aliasesPath(), JSON.stringify(all, null, 2)); } catch { /* best effort */ }
}

function saveShot(best, target, ledger, now, via) {
  const png = best.src.thumbnail.toPNG();
  if (!png || png.length < 4000) return { skipped: 'empty-thumbnail' }; // black frame = no permission yet
  const fname = `${target.s.id.slice(0, 8)}-${now}.png`;
  fs.writeFileSync(path.join(dataDir, fname), png);
  ledger.shots.push({
    sessionId: target.s.id,
    ts: new Date().toISOString(),
    path: path.join(dataDir, fname),
    windowTitle: best.src.name,
    via,
    // Never the sub-task label or the raw command — the caption syncs, and a
    // prompt or a `FOO_TOKEN=… npm run dev` line in it is code leaving the
    // machine. The whitelisted build phrase is the only detail that travels.
    caption: safeShotCaption(target.cmd),
  });
  // keep the newest 200 shots; remove files that fell off
  while (ledger.shots.length > 200) {
    const old = ledger.shots.shift();
    try { fs.unlinkSync(old.path); } catch {}
  }
  writeLedger(ledger);
  return { captured: fname, window: best.src.name, via };
}

// Find live sessions with a recent build command and capture at most one shot.
async function maybeCapture(sessions, opts = {}) {
  if (!dataDir || inFlight) return { skipped: 'busy' };
  if (process.platform === 'darwin') {
    const status = systemPreferences.getMediaAccessStatus('screen');
    if (status === 'denied' || status === 'restricted') return { skipped: 'no-permission' };
  }

  const now = Date.now();
  const ledger = readLedger();
  const lastBySession = {};
  for (const sh of ledger.shots) {
    const t = new Date(sh.ts).getTime();
    if (!lastBySession[sh.sessionId] || t > lastBySession[sh.sessionId]) lastBySession[sh.sessionId] = t;
  }

  // Find the most recent build step across live sessions.
  let target = null;
  for (const s of sessions) {
    if ((s.agentKind || 'main') !== 'main') continue;
    const si = (s.sittings || [])[0];
    if (!si || !si.endTs || now - new Date(si.endTs).getTime() > LIVE_WINDOW_MS) continue;
    if (lastBySession[s.id] && now - lastBySession[s.id] < COOLDOWN_MS) continue;
    for (const st of [...(si.steps || [])].reverse()) {
      const a = st.actions || {};
      const hit = (a.builds && a.builds[0]) || (a.cmds || []).find((c) => BUILD_RE.test(c));
      if (hit && now - new Date(st.lastTs || st.ts).getTime() < RECENT_CMD_MS) {
        if (!target || (st.lastTs || '') > (target.st.lastTs || '')) target = { s, si, st, cmd: hit };
        break;
      }
    }
  }
  if (!target) return { skipped: 'no-build-event' };

  inFlight = true;
  try {
    const sources = await desktopCapturer.getSources({
      types: ['window'],
      thumbnailSize: { width: 1280, height: 900 },
      fetchWindowIcons: false,
    });
    // Require an identity signal (project OR product name in the title) — not a
    // bare localhost match — so the on-screen promise "only the app you built"
    // is actually TRUE, never a stray window.
    // Not opts.productName — that is our own app.
    const aliases = projectAliases(target.s.projectName, target.s.projectPath);
    // A real path is required for ps mining — a bare project name would match
    // any command line that merely mentions the word.
    const procRoot = (target.s.projectPath && (repoRootOf(target.s.projectPath) || target.s.projectPath)) || null;
    const projectKey = procRoot || target.s.projectName || '';
    for (const t of learnedAliases(projectKey)) aliases.add(t);

    const rescore = () => sources
      .map((src) => ({ src, score: scoreWindow(src.name, aliases) }))
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score);

    let via = 'title';
    let scored = rescore();

    // The dev server knows what it serves even when no window title does.
    if (!scored.length) {
      const served = await probeDevServer(portsFromBuild(target.cmd, target.s.projectPath));
      if (served) {
        if (served.title && !isGenericTitle(served.title)) aliases.add(served.title.toLowerCase());
        aliases.add(`localhost:${served.port}`);
        scored = rescore();
        if (scored.length) via = 'probe';
      }
    }

    // Processes launched from the project carry the name its window may not.
    let generic = new Set();
    if (!scored.length && procRoot) {
      const found = await runningAppAliases(procRoot);
      generic = found.generic;
      if (found.specific.size) {
        for (const a of found.specific) aliases.add(a);
        scored = rescore();
        if (scored.length) via = 'process';
      }
      // A generic name ("Electron") only counts as an exact title, and only
      // when exactly one window bears it — anything else falls through,
      // never a guess. The window-to-process tie is still inferred, so a
      // second Electron project's default-titled window is the known residual.
      if (!scored.length && generic.size) {
        const hits = candidateWindows(sources, opts.productName)
          .filter((src) => generic.has(src.name.trim().toLowerCase()));
        if (hits.length === 1) {
          scored = [{ src: hits[0], score: 5 }];
          via = 'process';
        }
      }
    }

    // Last resort, opt-in: the member's own Claude looks at up to three
    // candidate thumbnails and picks the app being built — or nothing.
    if (!scored.length) {
      if (!opts.visionMatch) {
        return { skipped: 'no-window-match', aliases: [...aliases].slice(0, 6), windows: sources.length };
      }
      const candidates = rankVisionCandidates(candidateWindows(sources, opts.productName), generic).slice(0, 3);
      const vm = await visionMatch.matchWindow(candidates, {
        projectKey,
        projectName: target.s.projectName,
        aliases: [...aliases],
        cmd: target.cmd,
        audit: opts.audit,
      });
      if (!vm || !vm.src || DENY_RE.test(vm.src.name)) {
        return { skipped: (vm && vm.skipped) || 'vision-no-match', windows: sources.length };
      }
      scored = [{ src: vm.src, score: 5 }];
      via = 'vision';
      rememberAliases(projectKey, [vm.appName, vm.src.name]);
    }

    return saveShot(scored[0], target, ledger, now, via);
  } catch (e) {
    return { error: String(e.message || e) };
  } finally {
    inFlight = false;
  }
}

// Ask for Screen Recording permission with a popup.
// - status 'not-determined': one tiny getSources call triggers the native
//   macOS prompt ("…would like to record this computer's screen").
// - status 'denied': macOS never re-prompts, so we show our own dialog with a
//   deep link into System Settings → Privacy & Security → Screen Recording.
// Ask the OS for sources purely so it records that this app wants screen
// access. Nothing is captured and no prompt appears — the point is the row in
// System Settings, which cannot be switched on if it was never created.
async function registerWithScreenRecording() {
  if (process.platform !== 'darwin') return;
  try {
    await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: 1, height: 1 } });
  } catch { /* denied is the expected outcome; the entry is what we came for */ }
}

async function ensurePermission() {
  if (process.platform !== 'darwin') return 'granted';
  const status = systemPreferences.getMediaAccessStatus('screen');
  if (status === 'granted') return 'granted';

  if (status === 'not-determined') {
    try { await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: 1, height: 1 } }); } catch {}
    return 'os-prompted';
  }

  const { response } = await dialog.showMessageBox({
    type: 'info',
    title: 'Enable build screenshots',
    message: 'Allow this app to capture build screenshots?',
    detail:
      'When a session builds an app, a screenshot of what was built is saved into the activity feed — visual history of the work.\n\n' +
      'macOS requires Screen Recording permission for this. Enable it in System Settings → Privacy & Security → Screen Recording ' +
      '(the app appears as “Electron” when run from source, “Ropeteam” when installed), then relaunch.\n\n' +
      'Not in the list? macOS only lists an app after its first capture attempt, and unnotarized builds sometimes never stick — ' +
      'use the “+” button under the list and add Ropeteam from Applications yourself.',
    buttons: ['Open System Settings…', 'Not Now'],
    defaultId: 0,
    cancelId: 1,
  });
  if (response === 0) {
    shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture');
    return 'opened-settings';
  }
  return 'dismissed';
}

module.exports = {
  registerWithScreenRecording, init, applyVisuals, attachSyncShots, maybeCapture, scoreWindow, projectAliases, ensurePermission,
  candidateWindows, portsFromBuild, processAliases, rankVisionCandidates, learnedAliases, rememberAliases,
};
