'use strict';

// Build-event screenshots: when a live session runs a build/dev command
// (vite build, npm run build, electron-builder, …), capture a screenshot of
// the app being developed and attach it to the session's feed with a caption
// of what was just updated.
//
// Window matching is conservative — we only capture a window whose title
// looks like the project being built (project name, localhost/dev-server,
// or the app's product name). If nothing matches, we skip: never grab an
// unrelated window. Requires macOS Screen Recording permission (the first
// attempt registers the app in System Settings → Privacy → Screen Recording).

const fs = require('fs');
const path = require('path');
const { repoRootOf } = require('./dataReader.cjs');
const { desktopCapturer, systemPreferences, dialog, shell } = require('electron');

const BUILD_RE = /\b(vite build|npm run build|npm run dev|yarn (?:build|dev)|pnpm (?:build|dev)|electron-builder|next (?:build|dev)|webpack|tsc -b|cargo build|xcodebuild)\b/i;
const LIVE_WINDOW_MS = 10 * 60 * 1000;
const COOLDOWN_MS = 5 * 60 * 1000;     // max one shot per session per 5 min
const RECENT_CMD_MS = 6 * 60 * 1000;   // build must be recent to matter

let dataDir = null;
let inFlight = false;

function init(userDataPath) {
  dataDir = path.join(userDataPath, 'screenshots');
  fs.mkdirSync(dataDir, { recursive: true });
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
// Windows we never capture, whatever else matches. Broadening identity is only
// safe if the obvious private surfaces are excluded outright.
const DENY_RE =
  /\b(slack|mail|gmail|outlook|messages?|whatsapp|telegram|signal|1password|keychain|bitwarden|lastpass|notes|calendar|zoom|meet|teams|banking?|paypal|stripe dashboard)\b/i;

// Generic path tokens that identify nothing — "api" would match half the
// windows on a developer's screen.
const STOP = new Set([
  'api', 'app', 'apps', 'web', 'www', 'src', 'lib', 'dev', 'test', 'tests', 'main',
  'client', 'server', 'site', 'code', 'work', 'repo', 'project', 'frontend', 'backend',
]);

/**
 * Every name this project could plausibly put in a window title.
 *
 * Matching a window title against the REPO FOLDER name was the reason build
 * screenshots almost never fired: the repo is `ropeteam-ui`, the browser tab
 * says "Ropeteam", and `"ropeteam".includes("ropeteam-ui")` is false. Measured
 * on a real team: 1 shot across 229 sessions.
 *
 * So ask the project what it calls itself. `projectPath` is already on every
 * session, so package.json and index.html are right there — those hold the name
 * a user actually sees. The repo name contributes its own tokens too, minus the
 * generic ones.
 */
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

/**
 * Score a window for "is this the thing that was just built".
 *
 * An identity match is still REQUIRED — the on-screen promise is that we only
 * ever capture the app being worked on, and a bare localhost hit does not
 * establish that. What changed is the breadth of what counts as identity.
 */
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
    // NOT opts.productName — that was `app.getName()`, i.e. OUR app, so the
    // only title that reliably passed the old gate was our own product's.
    const aliases = projectAliases(target.s.projectName, target.s.projectPath);
    const scored = sources
      .map((src) => ({ src, score: scoreWindow(src.name, aliases) }))
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score);
    if (!scored.length) {
      return { skipped: 'no-window-match', aliases: [...aliases].slice(0, 6), windows: sources.length };
    }

    const best = scored[0];
    const png = best.src.thumbnail.toPNG();
    if (!png || png.length < 4000) return { skipped: 'empty-thumbnail' }; // black frame = no permission yet

    const fname = `${target.s.id.slice(0, 8)}-${now}.png`;
    fs.writeFileSync(path.join(dataDir, fname), png);
    ledger.shots.push({
      sessionId: target.s.id,
      ts: new Date().toISOString(),
      path: path.join(dataDir, fname),
      windowTitle: best.src.name,
      caption: `After: “${target.st.label.slice(0, 120)}” — built via \`${target.cmd.slice(0, 60)}\``,
    });
    // keep the newest 200 shots; remove files that fell off
    while (ledger.shots.length > 200) {
      const old = ledger.shots.shift();
      try { fs.unlinkSync(old.path); } catch {}
    }
    writeLedger(ledger);
    return { captured: fname, window: best.src.name };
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

module.exports = { init, applyVisuals, attachSyncShots, maybeCapture, scoreWindow, projectAliases, ensurePermission };
