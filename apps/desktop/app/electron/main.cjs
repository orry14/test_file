'use strict';

const { app, BrowserWindow, Tray, Menu, nativeImage, ipcMain, nativeTheme, screen, systemPreferences, session, shell, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const { execFile } = require('child_process');
const { gitStat, gitShow, gitCompare } = require('./git-stat.cjs');
// The whole module, for the freshness assessment's { localRepoIdentity, containsCommit }.
const gitLocal = require('./git-stat.cjs');
const { assessFreshness, renderFreshness } = require('./freshness.cjs');
const mcpContext = require('./mcp-context.cjs');
const mcpRegister = require('./mcp-register.cjs');
const { Worker } = require('worker_threads');
const logger = require('./logger.cjs');
const { hasClaudeCodeData, PROJECTS_DIR, repoRootOf, collapseWorktree, STORY_SCRATCH_MARKER } = require('./dataReader.cjs');
const store = require('./store.cjs');
const autostart = require('./autostart.cjs');
const titler = require('./titler.cjs');
const capture = require('./capture.cjs');
const teamhub = require('./teamhub.cjs');
const syncClient = require('./sync.cjs');
const storyGen = require('./story-gen.cjs');
const reportGen = require('./report-gen.cjs');
const docGen = require('./doc-gen.cjs');
const claudeCli = require('./claude-cli.cjs');
const workbench = require('./workbench.cjs');
const workbenchHistory = require('./workbench-history.cjs');
const contextClient = require('./context-client.cjs');
const chatAgent = require('./chat-agent.cjs');
const napster = require('./napster.cjs');
app.setName('Ropeteam');
// Start file logging as early as possible so startup issues are captured too.
try { logger.init(app.getPath('userData')); } catch { /* best-effort */ }
// Log the version; crash reports are ambiguous without it.
try { console.log(`[main] version ${app.getVersion()} · electron ${process.versions.electron} · node ${process.versions.node}`); } catch { /* best-effort */ }

// A background failure must not take the app down without saying why.
//
// Node terminates on an unhandled rejection, and this process is full of
// fire-and-forget async work — the 30s tray rebuild, sync, story and report
// generation. One rejected promise anywhere in that meant "Ropeteam quit
// unexpectedly" with nothing in the log and nothing to go on, which is the
// worst possible failure for software running on someone else's machine.
//
// These handlers keep the app alive and write the reason to the log file, so a
// recurring crash becomes something a teammate can send us in one line instead
// of a screenshot of macOS's dialog.
process.on('unhandledRejection', (reason) => {
  const e = reason instanceof Error ? reason : new Error(String(reason));
  console.error('[main] unhandled rejection (app kept alive):', e.stack || e.message);
});
process.on('uncaughtException', (err) => {
  console.error('[main] uncaught exception (app kept alive):', err?.stack || err?.message || err);
});

// Pull the shared companion config (Napster key / companion / voice) from the
// backend and cache it, so members get the keys centrally instead of pasting
// their own. Best-effort and no-op unless enrolled + an endpoint is configured.
// One network writer at a time for the project-routing setting: the member's
// edits push up, the web's edits pull down through companion-config, and
// interleaving the two (a fetch read before a push landed) is what would let a
// stale server row silently revert an explicit local choice. Local writes stay
// synchronous and instant — only the network halves queue here.
let projectSyncChain = Promise.resolve();
function chainProjectSync(job) {
  const run = projectSyncChain.then(job, job);
  projectSyncChain = run.catch(() => {});
  return run;
}

// Push one project's rule, derived from the local map AT PUSH TIME so a burst
// of edits collapses into the latest state: a pin to the current org is 'sync',
// 'off' stays 'off', a pin to ANOTHER org reads as 'off' here (not synced to
// this org), and an absent row follows the default. Dirty marks are edit
// STAMPS, not booleans — success clears the mark only if no newer edit landed
// while the push was in flight, or that edit would lose its protection and the
// next refresh's server-wins would silently revert it.
async function pushProjectSyncRule(name) {
  const settings = store.getSettings();
  const endpoint = settings.sync?.endpoint;
  if (!endpoint || !syncClient.getStatus().enrolled) return;
  const stamp = (settings.projectSyncDirty || {})[name];
  const cur = syncClient.getIdentity()?.orgId || null;
  const r = syncClient.projectSyncMap(settings)[name] || '';
  const rule = !r ? 'follow' : r === 'off' ? 'off' : r === cur ? 'sync' : 'off';
  await syncClient.setProjectSyncForDevice({ endpoint, project: name, rule });
  const s = store.getSettings();
  const dirty = { ...(s.projectSyncDirty || {}) };
  if (dirty[name] === stamp) {
    delete dirty[name];
    store.setSettings({ projectSyncDirty: dirty });
  }
}

async function refreshCompanionConfig() {
  try {
    const s0 = store.getSettings();
    if (!s0.sync?.endpoint || !syncClient.getStatus().enrolled) return;
    await chainProjectSync(async () => {
      const orgId = syncClient.getIdentity()?.orgId;
      // Re-push edits an earlier push missed (offline, restart, a failed call)
      // so the fetch below already reflects them; anything still dirty after
      // this is protected from server-wins in the merge.
      for (const name of Object.keys(store.getSettings().projectSyncDirty || {})) {
        try { await pushProjectSyncRule(name); } catch (e) { console.warn('[main] project-sync re-push failed:', e?.message || e); }
      }
      const cfg = await syncClient.fetchCompanionConfig({ endpoint: s0.sync.endpoint });
      if (!cfg || typeof cfg !== 'object') return;
      // An org switch mid-fetch means this config belongs to the OLD org —
      // storing it would resurrect what the switch just cleared, and merging
      // its routing would pin the old org's rules into the new one.
      if (syncClient.getIdentity()?.orgId !== orgId) return;
      // The member's own project routing, edited on the web, reaches the device
      // that enforces it here. The delta baseline is what THIS org last served,
      // kept per org in settings so an org switch cannot blind the deletion
      // half of the delta; the settings re-read matters because an edit may
      // have landed mid-fetch.
      if (orgId && cfg.projectSync && typeof cfg.projectSync === 'object') {
        const s = store.getSettings();
        const served = s.projectSyncServed || {};
        const merged = syncClient.mergeServerProjectSync(
          s.projectSync,
          served[orgId] || {},
          cfg.projectSync,
          orgId,
          Object.keys(s.projectSyncDirty || {}),
        );
        // Wherever this org's map disagrees with the merged truth — a stale row
        // left by an edit made while bound elsewhere, or a rule the server
        // never learned — mark it dirty and re-express it now, so the web view
        // heals in this same pass instead of misleading until the next one.
        const refused = syncClient.projectSyncRefusals(merged, cfg.projectSync, orgId);
        const dirty = { ...(s.projectSyncDirty || {}) };
        for (const k of refused) dirty[k] = (dirty[k] || 0) + 1;
        store.setSettings({
          projectSync: merged,
          projectSyncDirty: dirty,
          projectSyncServed: { ...served, [orgId]: cfg.projectSync },
        });
        for (const k of refused) {
          try { await pushProjectSyncRule(k); } catch (e) { console.warn('[main] project-sync heal failed:', e?.message || e); }
        }
      }
      // Persist any well-formed config: the sync block (transcriptSync, workDetail,
      // historyFrom) rides here too, so gating on napster/titling would silently
      // drop an org-knob flip and leave transcript sync off on this device.
      store.setRemoteConfig(cfg);
    });
  } catch { /* best-effort */ }
}

let mainWindow = null;
let tray = null;
let isQuitting = false;

const TRAY_REFRESH_MS = 30000;
// Org knobs (transcript sync, work detail, history floor) live in the companion
// config. Re-pull on a slow loop so a flip reaches a long-running app within
// minutes instead of only at enroll / startup / org-switch.
const COMPANION_CONFIG_REFRESH_MS = 5 * 60 * 1000;

// ---------- data ----------

// ---- off-main-thread transcript scan (see usage.worker.cjs) ----
// readAll() blocks the event loop; on a heavy user's tree that froze the whole
// app (beachball on every page) each refresh. We run it in a persistent worker
// and coalesce concurrent requests (renderer poll + tray tick) into one scan.
let usageWorker = null;
let usageSeq = 0;
const usagePending = new Map(); // id -> { resolve, reject }
let usageInFlight = null;       // shared promise while a scan is running

// Explicit ceiling; workers otherwise take whatever default Node gives.
const USAGE_WORKER_HEAP_MB = 4096;
// Back off after an OOM instead of respawning into the same scan.
const USAGE_OOM_BACKOFF_MS = 10 * 60 * 1000;
let usageOomUntil = 0;

function getUsageWorker() {
  if (usageWorker) return usageWorker;
  usageWorker = new Worker(path.join(__dirname, 'usage.worker.cjs'), {
    resourceLimits: { maxOldGenerationSizeMb: USAGE_WORKER_HEAP_MB },
  });
  usageWorker.on('message', (m) => {
    if (m && m.stats) console.log(`[usage] ${m.stats}`);
    const p = usagePending.get(m.id);
    if (!p) return;
    usagePending.delete(m.id);
    if (m.ok) p.resolve(m.data);
    else p.reject(new Error(m.error || 'usage worker failed'));
  });
  const failAll = (err) => {
    // Log every failure; the UI no longer shows the reason.
    console.error(`[usage] scan failed: ${(err && err.message) || err}`);
    for (const [, p] of usagePending) p.reject(err instanceof Error ? err : new Error(String(err)));
    usagePending.clear();
    usageInFlight = null;
    usageWorker = null;
  };
  usageWorker.on('error', (err) => {
    // Name the OOM plainly; the raw message reads as a bug.
    if (String(err && err.code) === 'ERR_WORKER_OUT_OF_MEMORY') {
      usageOomUntil = Date.now() + USAGE_OOM_BACKOFF_MS;
      console.error(
        `[usage] scan ran out of memory (heap cap ${USAGE_WORKER_HEAP_MB}MB) — ` +
          `pausing scans for ${Math.round(USAGE_OOM_BACKOFF_MS / 60000)} min`,
      );
    }
    try { usageWorker?.terminate(); } catch {}
    failAll(err);
  });
  usageWorker.on('exit', (code) => { if (code !== 0) failAll(new Error(`usage worker exited (${code})`)); else usageWorker = null; });
  return usageWorker;
}

function readAllAsync() {
  if (usageInFlight) return usageInFlight;
  if (Date.now() < usageOomUntil) {
    // Shown to the member, so no jargon.
    return Promise.reject(new Error('There is more history on this machine than one pass can read. Retrying shortly.'));
  }
  const id = ++usageSeq;
  const worker = getUsageWorker();
  usageInFlight = new Promise((resolve, reject) => {
    usagePending.set(id, { resolve, reject });
    worker.postMessage({ id });
  }).finally(() => { usageInFlight = null; });
  return usageInFlight;
}

// Last capture outcome, so the log records transitions rather than every tick.
let lastCaptureReason = null;

// Last generator failure, same transition rule. These promises resolve {error}
// rather than reject, so a bare .catch() never saw them — a quota-dead titler
// ran silent for two days before anyone could tell.
const lastGenError = { titles: null, live: null };
function logGenResult(kind, r) {
  const e = r && r.error ? String(r.error) : null;
  if (e && e !== lastGenError[kind]) console.error(`[${kind}] ${e}`);
  lastGenError[kind] = e;
}

async function buildPayload() {
  const t0 = Date.now();
  const { records, sessions, inputs } = await readAllAsync();
  titler.applyTitles(sessions);
  titler.applyNarratives(sessions);
  titler.applyLiveSummaries(sessions);
  // Best-effort background work (throttled): titles for the backlog, and a
  // re-narrated "right now" summary for any live sitting — streamed to every
  // open window as the words come back from the model.
  titler.refreshTitles(sessions, store.getSettings()).then((r) => logGenResult('titles', r)).catch(() => {});
  titler.refreshLiveSummaries(sessions, store.getSettings(), broadcast).then((r) => logGenResult('live', r)).catch(() => {});
  // Screenshots attach BEFORE sync reads the sessions — they used to attach
  // after trySync, so the batch that left never carried them.
  capture.applyVisuals(sessions);
  capture.attachSyncShots(sessions);
  // Team sync: throttled internally (heartbeat ~45s, full batch ~3min) — safe
  // to call on every refresh tick. No-op unless sync is enabled + enrolled.
  syncClient.trySync({ settings: store.getSettings(), sessions, checkins: store.listCheckins(), checkinCalls: store.listCheckinCalls(), records, inputs, storyGen: storyGen.getStatus(), reportGen: reportGen.getStatus(), docGen: docGen.getStatus() }).catch(() => {});
  // Progress story on the member's OWN Claude (their subscription, no shared
  // key). Proactive but heavily gated inside: throttled, only when idle + only
  // when the server says the story is stale. lastActivityMs (newest session
  // activity) drives the "wait until idle" check. No-op without a Claude binary.
  {
    const lastActivityMs = sessions.reduce((mx, s) => {
      const t = Date.parse(s.lastTs || s.firstTs || '');
      return Number.isNaN(t) ? mx : Math.max(mx, t);
    }, 0);
    storyGen.refreshStories({ settings: store.getSettings(), lastActivityMs }).catch(() => {});
    reportGen.refreshReports({ settings: store.getSettings(), lastActivityMs }).catch(() => {});
    docGen.refreshDocs({ settings: store.getSettings(), lastActivityMs }).catch(() => {});
  }
  // Build-event screenshots: visuals attached above; just look for new ones.
  // Log why a shot did NOT happen. maybeCapture returns a precise reason —
  // 'no-permission', 'no-build-event', 'no-window-match', 'empty-thumbnail' —
  // and this used to discard all of it, so "no screenshots anywhere, ever"
  // was indistinguishable from "nothing to capture". Only state changes are
  // logged, or a 30s poll would fill the file with the same line.
  capture
    .maybeCapture(sessions, {
      productName: app.getName(),
      visionMatch: store.getSettings().visionMatch === true,
      audit: syncClient.audit,
    })
    .then((r) => {
      const reason = r && r.skipped ? r.skipped : r && r.captured ? 'captured' : 'none';
      if (reason !== lastCaptureReason) {
        lastCaptureReason = reason;
        console.log(`[capture] ${reason}`);
      }
    })
    .catch((e) => console.warn('[capture] failed:', e?.message || e));
  const settings = store.getSettings();
  // Same local-only computation either way: published to the Manager Hub
  // (WS viewers, local test path) AND handed to the renderer as `mySnapshot`
  // — a non-admin's own Team-tab card, entirely local, no backend call, no
  // admin permission needed since it's just their own data.
  let mySnapshot = null;
  try {
    mySnapshot = teamhub.snapshotFromLocal(records, sessions, inputs, settings.developerName || 'developer');
    // The own-card modal (MemberDetail) reads dev.checkins; snapshotFromLocal
    // has no access to the check-in store, so attach it here.
    mySnapshot.checkins = store.listCheckins();
    teamhub.publishDev(mySnapshot);
  } catch {}
  const ident = syncClient.getIdentity() || {};
  return {
    records,
    sessions,
    inputs,
    mySnapshot,
    // Who this device is enrolled as — used by the renderer to gate the
    // check-in bot (hidden for certain accounts) and to drop the manager's
    // own card from the Team view.
    userEmail: ident.email || '',
    memberId: ident.memberId || '',
    titlingOverhead: titler.getOverhead(),
    privateSessionIds: settings.privateSessionIds || [],
    aiAvailable: claudeCli.available(),
    developerName: settings.developerName || '',
    screenPermission: process.platform === 'darwin' ? systemPreferences.getMediaAccessStatus('screen') : 'granted',
    generatedAt: new Date().toISOString(),
    sourceDir: PROJECTS_DIR,
    readMs: Date.now() - t0,
    claudeCodeDetected: hasClaudeCodeData(),
  };
}

// Cost/token totals for today / this week (Mon) / this month, for the tray.
async function traySummary() {
  const { records } = await readAllAsync();
  const now = new Date();
  const day = new Date(now); day.setHours(0, 0, 0, 0);
  const week = new Date(day); week.setDate(week.getDate() - ((week.getDay() + 6) % 7));
  const month = new Date(now.getFullYear(), now.getMonth(), 1);
  const sums = { today: { cost: 0, tokens: 0 }, week: { cost: 0, tokens: 0 }, month: { cost: 0, tokens: 0 } };
  for (const r of records) {
    if (!r.timestamp) continue;
    const t = new Date(r.timestamp).getTime();
    if (t >= day.getTime()) { sums.today.cost += r.cost; sums.today.tokens += r.totalTokens; }
    if (t >= week.getTime()) { sums.week.cost += r.cost; sums.week.tokens += r.totalTokens; }
    if (t >= month.getTime()) { sums.month.cost += r.cost; sums.month.tokens += r.totalTokens; }
  }
  return sums;
}

const usd = (n) => '$' + (n >= 1000 ? n.toLocaleString('en-US', { maximumFractionDigits: 0 }) : n.toFixed(2));
const tok = (n) => (n >= 1e9 ? (n / 1e9).toFixed(2) + 'B' : n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'K' : String(Math.round(n)));

// ---------- window (single window, all views navigate within it) ----------
//
// Previously each view (Activity/Analytics/Feed/Settings/Team/Home) opened in
// its own BrowserWindow. Now there's exactly one window; switching views is
// an in-renderer navigation, driven by the 'goto' IPC event below. The
// renderer (App.jsx) owns a persistent nav rail and reacts to 'goto' the same
// way regardless of whether the request came from the tray menu or from a
// button inside the app itself.

const VALID_MODES = ['activity', 'dashboard', 'feed', 'settings', 'home', 'team', 'teams2', 'roles', 'mywork', 'checkin', 'workbench', 'chat'];
const MAIN_WINDOW_SPEC = { w: 1360, h: 900, minW: 960, title: 'Ropeteam' };

// Fan an event out to the window (used to stream live summaries). Kept as a
// function (not a direct mainWindow.webContents.send) since callers predate
// the single-window consolidation and some fire before the window exists.
function broadcast(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload);
  // Mirror live narration to Manager Hub viewers (streamed over WebSocket).
  if (channel === 'live:delta' || channel === 'live:done') {
    const name = store.getSettings().developerName || 'developer';
    teamhub.publishLive(name, payload.text || '', channel === 'live:done');
  }
}

function openMain() {
  if (mainWindow && !mainWindow.isDestroyed()) return mainWindow;

  const wa = screen.getPrimaryDisplay().workAreaSize;
  const win = new BrowserWindow({
    width: Math.min(MAIN_WINDOW_SPEC.w, wa.width - 40),
    height: Math.min(MAIN_WINDOW_SPEC.h, wa.height - 40),
    minWidth: MAIN_WINDOW_SPEC.minW,
    minHeight: 640,
    center: true,
    backgroundColor: '#0b0f1a',
    titleBarStyle: 'hiddenInset',
    title: MAIN_WINDOW_SPEC.title,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  win.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));

  // Closing hides to the tray — same "keep the agent alive" behavior the old
  // Activity window had, now the whole app's behavior since it's one window.
  win.on('close', (e) => {
    if (!isQuitting) { e.preventDefault(); win.hide(); }
  });
  win.on('closed', () => { mainWindow = null; });

  mainWindow = win;
  return win;
}

/** Show the window and navigate it to a view, e.g. gotoView('feed', sessionId). */
function gotoView(mode, arg) {
  const win = openMain();
  win.show();
  win.focus();
  win.webContents.send('goto', { mode: VALID_MODES.includes(mode) ? mode : 'activity', arg });
  return win;
}

// ---------- tray ----------

async function rebuildTray() {
  if (!tray) return;
  let s;
  try { s = await traySummary(); } catch { s = { today: { cost: 0, tokens: 0 }, week: { cost: 0, tokens: 0 }, month: { cost: 0, tokens: 0 } }; }

  tray.setTitle(store.getSettings().showCost ? ` ${usd(s.today.cost)}` : ` ${tok(s.today.tokens)}`);

  // Tokens are the measure; the dollar column only appears if asked for.
  const withCost = store.getSettings().showCost === true;
  const row = (label, w) => ({
    label: `${label}${withCost ? `${usd(w.cost)}  ·  ` : ''}${tok(w.tokens)} tok`,
    enabled: false,
  });

  const menu = Menu.buildFromTemplate([
    { label: 'Ropeteam', enabled: false },
    { type: 'separator' },
    row('Today        ', s.today),
    row('This week    ', s.week),
    row('This month   ', s.month),
    { type: 'separator' },
    { label: 'Open Activity', click: () => gotoView('activity') },
    { label: 'Open Analytics', click: () => gotoView('dashboard') },
    { label: 'Open Feed', click: () => gotoView('feed') },
    { label: 'Open Manager View', click: () => gotoView('team') },
    { label: 'Log a Check-in…', accelerator: 'Cmd+Shift+K', click: () => gotoView('activity', 'checkin') },
    { type: 'separator' },
    {
      label: 'Start at Login',
      type: 'checkbox',
      checked: autostart.isEnabled(),
      click: (item) => {
        autostart.setEnabled(item.checked);
        store.setSettings({ autostart: item.checked });
      },
    },
    { label: 'Settings…', click: () => gotoView('settings') },
    { type: 'separator' },
    { label: 'Quit Ropeteam', click: () => { isQuitting = true; app.quit(); } },
  ]);
  tray.setContextMenu(menu);
}

function createTray() {
  // Empty template image + text title — the cost itself is the icon.
  tray = new Tray(nativeImage.createEmpty());
  tray.setToolTip('Ropeteam');
  // rebuildTray is async and only its traySummary() call is guarded — anything
  // after it (menu construction, autostart lookup, a disposed tray) rejects
  // into nowhere. setInterval never awaits, so that rejection was unhandled and
  // killed the process every 30 seconds.
  const safeRebuild = () => {
    Promise.resolve()
      .then(rebuildTray)
      .catch((e) => console.warn('[main] tray rebuild failed:', e?.message || e));
  };
  safeRebuild();
  setInterval(safeRebuild, TRAY_REFRESH_MS);
}

// ---------- IPC ----------

ipcMain.handle('window:open', (_e, mode, arg) => { gotoView(mode, arg); });
ipcMain.handle('usage:get', () => buildPayload());
// Only http(s) — a renderer-controlled arbitrary shell.openExternal is a
// classic escape hatch (e.g. `file://`, custom protocol handlers).
// Fixed destination: the renderer chooses nothing, so the URL guard still holds.
ipcMain.handle('perm:openScreenRecording', () => {
  if (process.platform !== 'darwin') return 'unsupported';
  shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture');
  return 'opened';
});

// Live permission state without waiting for the next poll.
ipcMain.handle('perm:screenStatus', () =>
  process.platform === 'darwin' ? systemPreferences.getMediaAccessStatus('screen') : 'granted',
);

// Whether this machine can generate on the member's own subscription, and the
// one-click way to fix it when it cannot. Same shape as the screen-recording
// channel: the renderer chooses nothing, the destination is fixed here.
ipcMain.handle('claude:status', async (_e, { force } = {}) => {
  try {
    return await claudeCli.authStatus({ force: Boolean(force) });
  } catch {
    return { ok: false, loggedIn: false, reason: 'probe-failed' };
  }
});

ipcMain.handle('claude:signIn', async () => {
  try {
    const r = await claudeCli.signIn({ onUrl: (url) => shell.openExternal(url) });
    broadcast('claude:status-changed', await claudeCli.authStatus({ force: true }));
    return r;
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
});

// The project chip's actions. Every one takes a path the renderer NAMES but
// does not choose: it must already be a known project, the same gate the run
// itself passes. Without that, a stale window could open any directory on the
// machine in Finder or a terminal.
async function knownProject(dir) {
  if (typeof dir !== 'string' || !dir) return null;
  const allowed = await workbenchProjects();
  const root = projectRootOf(dir);
  const hit = allowed.some((p) => p.path === dir) || allowed.some((p) => p.path === root);
  return hit && fs.existsSync(dir) ? dir : null;
}

// Uncommitted work in the open project, for the composer's chip. The reading
// and every failure path live in git-stat.cjs so they can be exercised by
// tests rather than asserted from source; main only decides WHICH directory.
ipcMain.handle('project:gitStat', async (_e, dir) => {
  const root = await knownProject(dir);
  if (!root) return { ok: false };
  return gitStat(root);
});

ipcMain.handle('project:reveal', async (_e, dir) => {
  const ok = await knownProject(dir);
  if (!ok) return { ok: false };
  shell.showItemInFolder(ok);
  return { ok: true };
});

ipcMain.handle('project:openTerminal', async (_e, dir) => {
  const ok = await knownProject(dir);
  if (!ok) return { ok: false };
  // `open -a Terminal <dir>` is the only shape used; the path is validated
  // above and passed as an argv entry, never interpolated into a shell string.
  return new Promise((resolve) => {
    execFile('open', ['-a', 'Terminal', ok], (err) => resolve({ ok: !err }));
  });
});

ipcMain.handle('shell:openExternal', (_e, url) => {
  if (typeof url === 'string' && /^https?:\/\//i.test(url)) shell.openExternal(url);
});
// Save the roster CSV template the server generated. The renderer supplies the
// text but never the path — the user picks that in the native dialog.
ipcMain.handle('roster:saveTemplate', async (_e, csv) => {
  if (typeof csv !== 'string' || !csv) return { ok: false, error: 'Nothing to save' };
  const { canceled, filePath } = await dialog.showSaveDialog({
    title: 'Save roster template',
    defaultPath: path.join(app.getPath('downloads'), 'roster-template.csv'),
    filters: [{ name: 'CSV', extensions: ['csv'] }],
  });
  if (canceled || !filePath) return { ok: false, canceled: true };
  try {
    fs.writeFileSync(filePath, csv, 'utf8');
    return { ok: true, filePath };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
});
ipcMain.handle('checkin:add', (_e, data) => {
  const entry = store.addCheckin(data || {});
  return entry;
});
ipcMain.handle('checkin:list', () => store.listCheckins());
// Persist a finished check-in call (transcript + Edo's recap) and push it to
// the backend immediately, so it lands on the manager dashboard without waiting
// for the throttled batch. Persistence is authoritative; the sync is best-effort.
ipcMain.handle('checkin:addCall', async (_e, data) => {
  const entry = store.addCheckinCall(data || {});
  if (entry) {
    syncClient.syncCheckinCallsNow({ settings: store.getSettings(), calls: [entry] }).catch(() => {});
  }
  return entry;
});
ipcMain.handle('checkin:listCalls', () => store.listCheckinCalls());
// End-of-call finalization, in one place so the renderer stays dumb:
//   1. persist the transcript + recap and push it to the backend immediately;
//   2. if this call ran against the member's omniagent (enrolled + endpoint),
//      Edo's save_checkin tool is the authoritative save — wait a beat, read
//      the server's checkins back, and ADOPT anything new (stored locally with
//      source 'edo' so it never syncs back up);
//   3. otherwise (or if nothing landed) fall back to the recap entries the
//      renderer parsed from the spoken transcript.
ipcMain.handle('checkin:finalizeCall', async (_e, data) => {
  const { summary, transcript, entries, callStartTs } = data || {};

  const call = store.addCheckinCall({ summary, transcript });
  if (call) {
    syncClient.syncCheckinCallsNow({ settings: store.getSettings(), calls: [call] }).catch(() => {});
  }

  const settings = store.getSettings();
  if (settings.sync?.enabled && settings.sync?.endpoint && syncClient.getStatus().enrolled) {
    try {
      await new Promise((r) => setTimeout(r, 2500)); // let the tool call land
      const serverCheckins = await syncClient.fetchMyCheckins({ endpoint: settings.sync.endpoint });
      // 2-minute slack absorbs desktop↔server clock skew.
      const startMs = callStartTs ? new Date(callStartTs).getTime() : Date.now() - 15 * 60e3;
      const since = new Date(startMs - 120e3).toISOString();
      const fresh = serverCheckins.filter((c) => c.ts >= since);
      if (fresh.length) {
        const saved = [];
        for (const c of fresh) {
          const rec = store.addCheckin({ type: c.type, text: c.text, ts: c.ts, source: 'edo' });
          if (rec) saved.push(rec);
        }
        console.log(`[main] finalizeCall — adopted ${saved.length} tool-saved check-ins`);
        return { saved, via: 'edo' };
      }
    } catch (e) {
      console.warn('[main] finalizeCall my-checkins failed — using parsed recap:', e?.message || e);
    }
  }

  const saved = [];
  for (const entry of entries || []) {
    const rec = store.addCheckin(entry);
    if (rec) saved.push(rec);
  }
  return { saved, via: 'parsed' };
});
// ── Chat ─────────────────────────────────────────────────────────────────────
// Same read/write contract as every other device call: signed envelope in, data
// out, and a failure returns null rather than throwing into the renderer.
ipcMain.handle('chat:projectWork', async (_e, args) => {
  try {
    return await syncClient.fetchProjectWork({ settings: store.getSettings(), ...(args || {}) });
  } catch (e) { return { error: String((e && e.message) || e) }; }
});
ipcMain.handle('chat:projectDocs', async (_e, args) => {
  try {
    return await syncClient.fetchProjectDocs({ settings: store.getSettings(), ...(args || {}) });
  } catch (e) { return { error: String((e && e.message) || e) }; }
});
ipcMain.handle('chat:docReview', async (_e, args) => {
  try {
    return await syncClient.pushDocReview({ settings: store.getSettings(), ...(args || {}) });
  } catch (e) { return { error: String((e && e.message) || e) }; }
});
// The manual "Refresh docs" — runs on THIS member's own CLI, force asks the
// server to skip only the age cooldown.
ipcMain.handle('docs:generateNow', async (_e, args) => {
  try {
    return await docGen.generateNow({ settings: store.getSettings(), ...(args || {}) });
  } catch (e) { return { error: String((e && e.message) || e) }; }
});
ipcMain.handle('chat:search', async (_e, args) => {
  try {
    return await syncClient.searchDevice({ settings: store.getSettings(), ...(args || {}) });
  } catch (e) { return { error: String((e && e.message) || e) }; }
});
ipcMain.handle('chat:transcript', async (_e, args) => {
  try {
    return await syncClient.fetchTranscript({ settings: store.getSettings(), ...(args || {}) });
  } catch (e) { return { error: String((e && e.message) || e) }; }
});
ipcMain.handle('chat:transcriptViews', async () => {
  try {
    return await syncClient.fetchTranscriptViews({ settings: store.getSettings() });
  } catch (e) { return { error: String((e && e.message) || e) }; }
});
ipcMain.handle('chat:inbox', async () => {
  try {
    return await syncClient.chatInbox({ settings: store.getSettings() });
  } catch (e) {
    console.warn('[main] chat inbox failed:', e?.message || e);
    return null;
  }
});

// The agent answers on the machine of whoever asked — their subscription,
// their question. main runs it so the renderer never holds a model call.
ipcMain.handle('chat:agentAnswer', async (_e, { message } = {}) => {
  try {
    const settings = store.getSettings();
    // The server answers mentions itself when it holds a key — standing down
    // here is what keeps one question from getting two answers.
    if (settings?.sync?.serverAnswersMentions) return null;
    const memberId = syncClient.getStatus()?.memberId;
    const reply = await chatAgent.answer(message, {
      memberId,
      fetchContext: () => syncClient.fetchMentionContext({ settings }),
    });
    if (!reply) return null;
    return await syncClient.chatAgentReply({
      settings,
      threadKey: message.threadKey,
      text: reply,
    });
  } catch (e) {
    console.warn('[main] chat agent answer failed:', e?.message || e);
    return null;
  }
});

ipcMain.handle('chat:streamTicket', async () => {
  try {
    return await syncClient.chatStreamTicket({ settings: store.getSettings() });
  } catch (e) {
    console.warn('[main] chat stream ticket failed:', e?.message || e);
    return null;
  }
});

ipcMain.handle('chat:directory', async () => {
  try {
    return await syncClient.chatDirectory({ settings: store.getSettings() });
  } catch (e) {
    console.warn('[main] chat directory failed:', e?.message || e);
    return null;
  }
});

ipcMain.handle('chat:thread', async (_e, { threadKey, after } = {}) => {
  try {
    return await syncClient.chatThread({ settings: store.getSettings(), threadKey, after });
  } catch (e) {
    console.warn('[main] chat thread failed:', e?.message || e);
    return null;
  }
});

ipcMain.handle('chat:members', async (_e, { threadKey } = {}) => {
  try {
    return await syncClient.chatMembers({ settings: store.getSettings(), threadKey });
  } catch (e) {
    console.warn('[main] chat members failed:', e?.message || e);
    return null;
  }
});

// The dock badge. macOS shows a count on the app icon; nothing was ever setting
// it, so a message arriving while the window was behind something was invisible
// everywhere. The renderer counts what it can already see and tells us.
ipcMain.handle('chat:badge', (_e, count) => {
  if (process.platform !== 'darwin' || !app.dock) return { ok: false };
  const n = Number(count);
  app.dock.setBadge(Number.isFinite(n) && n > 0 ? String(Math.min(n, 99)) : '');
  return { ok: true };
});

ipcMain.handle('chat:react', async (_e, { threadKey, messageId, emoji } = {}) => {
  try {
    return await syncClient.chatReact({
      settings: store.getSettings(),
      threadKey,
      messageId,
      emoji,
    });
  } catch (e) {
    // Returning null made a failed reaction look like a dead button. Say why.
    const why = e?.message || String(e);
    console.warn('[main] chat react failed:', why);
    return { error: why };
  }
});

ipcMain.handle('chat:edit', async (_e, { threadKey, messageId, text } = {}) => {
  try {
    return await syncClient.chatEdit({ settings: store.getSettings(), threadKey, messageId, text });
  } catch (e) {
    return { error: e?.message || String(e) };
  }
});

ipcMain.handle('chat:delete', async (_e, { threadKey, messageId } = {}) => {
  try {
    return await syncClient.chatDelete({ settings: store.getSettings(), threadKey, messageId });
  } catch (e) {
    return { error: e?.message || String(e) };
  }
});

ipcMain.handle('chat:replies', async (_e, { threadKey, parentId } = {}) => {
  try {
    return await syncClient.chatReplies({ settings: store.getSettings(), threadKey, parentId });
  } catch (e) {
    console.warn('[main] chat replies failed:', e?.message || e);
    return null;
  }
});

ipcMain.handle('chat:post', async (_e, { threadKey, text, replyTo } = {}) => {
  try {
    return await syncClient.chatPost({ settings: store.getSettings(), threadKey, text, replyTo });
  } catch (e) {
    console.warn('[main] chat post failed:', e?.message || e);
    return { error: 'That message did not send.' };
  }
});

ipcMain.handle('chat:markRead', async (_e, { threadKey } = {}) => {
  try {
    return await syncClient.chatMarkRead({ settings: store.getSettings(), threadKey });
  } catch (e) {
    console.warn('[main] chat markRead failed:', e?.message || e);
    return null;
  }
});

// ── Workbench ────────────────────────────────────────────────────────────────
// Projects come from what the scanner already knows, so the picker offers real
// repos rather than a free-text path box.
// Projects come from what the scanner already knows, collapsed to the REPO root
// — members routinely run claude from a subdirectory, and offering three
// identically-named options pointing at different depths is how you end up
// running a whole session scoped to `app/`.
// One derivation for "which project is this cwd": collapse a
// <repo>/.claude/worktrees/<slug> path to the repo first, then walk up to the
// nearest .git — otherwise every live worktree shows up as its own project.
function projectRootOf(dir) {
  const collapsed = collapseWorktree(dir);
  return repoRootOf(collapsed) || collapsed;
}

// The org history floor, same rule the server enforces on reads: entries whose
// last activity predates it don't show, undated ones stay. Workbench is
// local-only, so this is about the list matching what the org considers
// current — not about sync.
function historyFloorMs() {
  const raw = (store.getSettings().sync?.historyFrom || '').trim();
  const ms = Date.parse(raw);
  return Number.isNaN(ms) ? null : ms;
}
function aboveFloor(ts) {
  const floor = historyFloorMs();
  if (floor === null) return true;
  const t = Date.parse(ts || '');
  return Number.isNaN(t) || t >= floor;
}

/**
 * Local checkout for a project NAME, for the in-process MCP server.
 *
 * Kept as a plain cache refreshed by workbenchProjects() because the MCP tool
 * path must stay synchronous and must never trigger a filesystem scan. Empty
 * until the first projects read, which is the honest state: freshness answers
 * UNKNOWN until the host actually knows where the project lives.
 */
const projectDirByName = new Map();

const normalizeName = (n) =>
  String(n || '')
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, '-');

async function workbenchProjects() {
  try {
    const { sessions } = await readAllAsync();
    const byPath = new Map();
    for (const s of sessions) {
      if (!s.projectPath) continue;
      const endedAt = s.endedAt || s.startedAt || null;
      if (!aboveFloor(endedAt)) continue;
      const root = projectRootOf(s.projectPath);
      const seen = byPath.get(root);
      if (!seen) byPath.set(root, { path: root, name: s.project || null, lastAt: endedAt });
      else if (endedAt && (!seen.lastAt || endedAt > seen.lastAt)) seen.lastAt = endedAt;
    }
    const rows = [...byPath.values()].sort((a, b) =>
      String(b.lastAt || '').localeCompare(String(a.lastAt || '')),
    );
    // Feed the MCP resolver from the same pass. Newest-first, so the freshest
    // checkout wins when a project name appears under two paths.
    projectDirByName.clear();
    for (const r of rows) {
      const key = normalizeName(r.name);
      if (key && !projectDirByName.has(key)) projectDirByName.set(key, r.path);
    }
    return rows;
  } catch (e) {
    console.warn('[main] workbench projects failed:', e?.message || e);
    return [];
  }
}

ipcMain.handle('workbench:projects', async () => workbenchProjects());

// Workbench's in-process MCP server has no per-call cwd, so it could only ever
// answer UNKNOWN for freshness. Hand it the mapping the host already derives.
// The stdio bridge deliberately does NOT get this — there, cwd is the checkout.
mcpContext.setProjectDirResolver((projectKey) => projectDirByName.get(normalizeName(projectKey)) || null);
// Warm the cache once so the first MCP call has something to resolve against.
void workbenchProjects();

// Who else is in the files this project's open session is touching. The
// renderer passes the cwd it is already showing; the project NAME is resolved
// here from the same list the picker uses, so a filesystem path never travels
// to the server. Every failure degrades to "no banner" — a collision heads-up
// must never be able to break the composer.
// Recent commits landed on this project — METADATA from Ropeteam. No diff
// travels: the sha is all the server holds.
// ── Collab context rail ────────────────────────────────────────────────────
// Each handler resolves the project from the cwd the renderer is already
// showing — a filesystem path never travels to the server — and returns null on
// any refusal, so an unauthorized section renders as "not available" rather than
// as an error the member cannot act on.

/** The canonical project name for a cwd, or null when it is not a known project. */
async function projectNameForCwd(cwd) {
  if (!cwd) return null;
  const root = projectRootOf(cwd);
  const known = (await workbenchProjects()).find((p) => p.path === root || p.path === cwd);
  return known && known.name ? known.name : null;
}

const collabRead = (fn) => async (_e, args = {}) => {
  try {
    const projectKey = await projectNameForCwd(args.cwd);
    if (!projectKey) return null;
    const res = await fn(projectKey, args);
    return res && res.ok ? res : null;
  } catch {
    return null;
  }
};

// The PRD and the decision log arrive together from /doc-cached, so the rail
// asks once. Measured: two calls cost ~90ms of pure waste per cold open at
// 80ms RTT, because signed requests serialize through the Step 1 FIFO.
ipcMain.handle(
  'collab:overview',
  collabRead((projectKey) =>
    contextClient.getProjectOverview({ projectKey, settings: store.getSettings() }),
  ),
);
ipcMain.handle(
  'collab:collaborators',
  collabRead((projectKey) =>
    contextClient.getCollaborators({ projectKey, settings: store.getSettings() }),
  ),
);
ipcMain.handle(
  'collab:whoKnows',
  collabRead((projectKey, args) =>
    contextClient.getPathKnowledge({
      projectKey,
      path: args.path || '',
      settings: store.getSettings(),
    }),
  ),
);

// ── Projects page: People / Collaborators / Project settings ────────────────
// The web /projects "People → Collaborators → Invite" flow, brought to the
// desktop. Unlike the Collab rail above (which resolves the project from the
// cwd the Workbench is showing), these are keyed by an explicit projectKey the
// member picked from the Projects list — the project NAME, which the server
// resolves through the registry (aliases and all), exactly as the MCP tools do.
//
// Authorization is NOT re-implemented here: each call is a signed envelope whose
// acting member is the enrolled device, and the server enforces founder/staff on
// every write (invite/revoke/decide/founder/discoverable) through the very same
// services the web routes call. The desktop only mirrors the controls the server
// says are allowed (the panel's `canManage`, and project-admin's own 403).
const peopleCall = (fn) => async (_e, args = {}) => {
  try {
    return await fn({ ...args, settings: store.getSettings() });
  } catch (e) {
    return { error: String((e && e.message) || e) };
  }
};
ipcMain.handle('people:panel', peopleCall((a) => syncClient.projectAccessList(a)));
// The invite picker uses the ASSIGNABLE roster (device twin of the web's GET
// /users), not the teammate-scoped members-list — so a plain-member founder can
// invite any org member, exactly as the web permits. The write stays gated.
ipcMain.handle('people:roster', peopleCall((a) => syncClient.fetchAssignableMembers(a)));
ipcMain.handle('people:invite', peopleCall((a) => syncClient.inviteProjectAccess(a)));
ipcMain.handle('people:decide', peopleCall((a) => syncClient.decideProjectAccess(a)));
ipcMain.handle('people:revoke', peopleCall((a) => syncClient.revokeProjectAccess(a)));
ipcMain.handle('people:respond', peopleCall((a) => syncClient.respondProjectAccess(a)));
// Employee-to-employee: ask a DISCOVERABLE project for access. Writes a
// `requested` grant that opens nothing until a founder/admin approves; the
// server enforces discoverability and refuses a revoked re-request.
ipcMain.handle('people:request', peopleCall((a) => syncClient.requestProjectAccess(a)));
ipcMain.handle('people:changes', peopleCall((a) => syncClient.projectChanges(a)));
ipcMain.handle('people:attribution', peopleCall((a) => syncClient.workAttribution(a)));
ipcMain.handle('people:admin', peopleCall((a) => syncClient.projectAdminInspect(a)));
ipcMain.handle('people:setFounder', peopleCall((a) => syncClient.setProjectFounder(a)));
ipcMain.handle('people:setDiscoverable', peopleCall((a) => syncClient.setProjectDiscoverable(a)));

ipcMain.handle('workbench:commits', async (_e, { cwd } = {}) => {
  try {
    if (!cwd) return { ok: false };
    const root = projectRootOf(cwd);
    const known = (await workbenchProjects()).find((p) => p.path === root || p.path === cwd);
    if (!known || !known.name) return { ok: false };
    const res = await contextClient.getProjectCommits({
      projectKey: known.name,
      settings: store.getSettings(),
    });
    return res && res.ok ? res : { ok: false };
  } catch {
    return { ok: false };
  }
});

// Inspect one commit — LOCALLY. This is the half that never touches Ropeteam:
// the diff is read from the member's own clone with `git show`, so no source
// code is uploaded, proxied or stored for this feature. Every failure is a
// typed reason the renderer can explain, because "you don't have that commit
// yet" is the ordinary case on a shared project, not an error.
/**
 * Compare two refs in the member's OWN clone.
 *
 * Purely local: git reads this working copy and the diff text never leaves the
 * machine. No Ropeteam call is made, and none is possible from here — the same
 * property `workbench:showCommit` already has.
 */
ipcMain.handle('workbench:compareRefs', async (_e, { cwd, base, head, mergeBase } = {}) => {
  try {
    const root = await knownProject(cwd);
    if (!root) return { ok: false, reason: 'no-repo' };
    return await gitCompare(root, base, head, mergeBase === false ? { mergeBase: false } : {});
  } catch {
    return { ok: false, reason: 'diff-failed' };
  }
});

ipcMain.handle('workbench:showCommit', async (_e, { cwd, sha, latest } = {}) => {
  try {
    const root = await knownProject(cwd);
    if (!root) return { ok: false, reason: 'no-repo' };
    const shown = await gitShow(root, sha);
    if (!shown || !shown.ok || !latest || !latest.sha) return shown;
    // How this checkout stands against the newest commit Ropeteam knows.
    //
    // Computed HERE, from local git, using metadata the renderer already held —
    // nothing is sent to Ropeteam to answer it, and the reader's own HEAD,
    // branch and paths never leave this process. The assessment keeps its own
    // conservative behaviour: a directory whose origin does not match this
    // project yields UNKNOWN rather than a verdict.
    try {
      const f = await assessFreshness({ commits: [latest], dir: root, git: gitLocal });
      return { ...shown, freshness: { state: f.state, detail: renderFreshness(f, undefined) } };
    } catch {
      return shown; // freshness is an extra, never a reason to lose the diff
    }
  } catch {
    return { ok: false, reason: 'show-failed' };
  }
});

ipcMain.handle('workbench:overlaps', async (_e, { cwd } = {}) => {
  try {
    if (!cwd) return { ok: false };
    const root = projectRootOf(cwd);
    const known = (await workbenchProjects()).find((p) => p.path === root || p.path === cwd);
    if (!known || !known.name) return { ok: false };
    const res = await contextClient.getMyOverlaps({
      projectKey: known.name,
      settings: store.getSettings(),
    });
    return res && res.ok ? res : { ok: false };
  } catch {
    return { ok: false };
  }
});

// Every project's Claude Code sessions, straight from the Agent SDK — the same
// lists and titles `/resume` shows, including any /rename. Each row carries the
// repo root it belongs to, so the sidebar can group without re-deriving it.
// Name the sessions Claude Code has not named, on this machine, in one batched
// call — the same path and the same cache the Feed uses. Fire-and-forget: the
// list must not wait on a model, so the names land in the cache and the
// renderer is told to re-read once they do.
async function nameUntitledSessions(rows) {
  try {
    const pending = titler.workbenchCandidates(rows);
    if (!pending.length) return;
    const r = await titler.refreshTitles(pending, store.getSettings());
    logGenResult('titles', r);
    if (r && r.titled) broadcast('workbench:sessions-updated', { titled: r.titled });
  } catch {
    /* a missing name is never worth surfacing — the opening words still show */
  }
}

ipcMain.handle('workbench:sessions', async () => {
  try {
    const rows = await workbenchHistory.allSessions();
    const projects = await workbenchProjects();
    const nameOf = new Map(projects.map((p) => [p.path, p.name || p.path]));

    const out = rows
      // The app's own generation runs live in a marked scratch dir the scanner
      // excludes for the same reason: they are not the member's work.
      .filter((s) => !s.cwd.includes(STORY_SCRATCH_MARKER))
      .filter((s) => aboveFloor(s.lastTs || s.createdAt))
      .map((s) => {
        const projectPath = projectRootOf(s.cwd);
        return {
          ...s,
          projectPath,
          projectName: nameOf.get(projectPath) || path.basename(projectPath),
        };
      });

    titler.applyWorkbenchTitles(out);
    void nameUntitledSessions(out);
    return out;
  } catch (e) {
    console.warn('[main] workbench sessions failed:', e?.message || e);
    return [];
  }
});

// One session's conversation, so opening it shows history rather than a blank
// pane. Read locally; nothing here is ever synced.
ipcMain.handle('workbench:transcript', async (_e, { sessionId } = {}) => {
  try {
    // No cwd: the transcript file is not always under the session's reported
    // cwd, and a wrong dir returns an empty transcript rather than an error.
    return await workbenchHistory.transcript(sessionId);
  } catch (e) {
    console.warn('[main] workbench transcript failed:', e?.message || e);
    return { error: 'Could not read that session.' };
  }
});

// Attach files or folders the way Claude Code does — as @paths in the prompt.
ipcMain.handle('workbench:rename', async (_e, { sessionId, title } = {}) => {
  try {
    return await workbenchHistory.rename(sessionId, title);
  } catch (e) {
    console.warn('[main] workbench rename failed:', e?.message || e);
    return { ok: false };
  }
});

// A file the member attached from OUTSIDE the project cannot be read: the CLI
// only grants tool access under its cwd, so `@/Users/…/Downloads/notes` was a
// mention pointing at a path the run was forbidden to open — and it failed as a
// refused tool call, not as anything the member could connect to attaching it.
// `--add-dir` grants it, but only for paths the member picked THEMSELVES through
// the native dialog: main remembers what it handed out, so the renderer can ask
// for a directory but can never name one.
const pickedPaths = new Set();
const MAX_REMEMBERED_PICKS = 200;

function rememberPicked(abs) {
  if (pickedPaths.size >= MAX_REMEMBERED_PICKS) {
    pickedPaths.delete(pickedPaths.values().next().value);
  }
  pickedPaths.add(path.resolve(abs));
}

// The directories to grant for this run: the parent of each attached path that
// falls outside the working directory. Anything the member did not pick is
// dropped silently — it is the same class of check as the project allowlist.
function grantedDirs(attachments, cwd) {
  const out = new Set();
  for (const a of Array.isArray(attachments) ? attachments : []) {
    if (typeof a !== 'string' || !a) continue;
    const abs = path.resolve(cwd || '', a);
    if (!pickedPaths.has(abs)) continue;
    const rel = cwd ? path.relative(cwd, abs) : abs;
    if (cwd && rel && !rel.startsWith('..') && !path.isAbsolute(rel)) continue;
    try {
      out.add(fs.statSync(abs).isDirectory() ? abs : path.dirname(abs));
    } catch { /* vanished between picking and sending */ }
  }
  return [...out];
}

ipcMain.handle('workbench:pickPaths', async (_e, { cwd, kind } = {}) => {
  try {
    // One dialog that takes either is worse than two that each take one: the
    // macOS panel cannot filter to folders when files are also allowed, so
    // "Add folder" would open on a wall of files.
    const folders = kind === 'folder';
    const res = await dialog.showOpenDialog(mainWindow, {
      title: folders ? 'Add folder' : 'Add files',
      defaultPath: cwd || undefined,
      properties: [folders ? 'openDirectory' : 'openFile', 'multiSelections'],
    });
    if (res.canceled || !res.filePaths?.length) return [];
    // Relative to the project when inside it — that is what Claude Code expects
    // and it keeps the prompt readable.
    return res.filePaths.map((p) => {
      rememberPicked(p);
      const rel = cwd ? path.relative(cwd, p) : p;
      return !rel || rel.startsWith('..') || path.isAbsolute(rel) ? p : rel;
    });
  } catch (e) {
    console.warn('[main] workbench pickPaths failed:', e?.message || e);
    return [];
  }
});

ipcMain.handle('workbench:start', async (_e, { prompt, cwd, model, resume, permissionMode, effort, attachments } = {}) => {
  // The renderer names the project, but main decides whether it is one. A nav
  // arg or a stale value must not be able to point an auto-editing run at an
  // arbitrary directory.
  const allowed = await workbenchProjects();
  const root = projectRootOf(cwd);
  if (!allowed.some((p) => p.path === cwd) && !allowed.some((p) => p.path === root)) {
    return { error: 'Pick a project from the list.' };
  }
  const runIn = workbench.runnableCwd(cwd, projectRootOf);
  if (!runIn) return { error: 'That project folder has been moved or deleted.' };
  if (runIn !== cwd) console.log(`[main] workbench cwd gone (${cwd}); running in ${runIn}`);
  const addDirs = grantedDirs(attachments, runIn);
  if (addDirs.length) console.log(`[main] workbench granting ${addDirs.length} attached dir(s)`);
  return workbench.start({ prompt, cwd: runIn, model, resume, permissionMode, effort, addDirs }, (evt) =>
    broadcast('workbench:event', evt),
  );
});

ipcMain.handle('workbench:active', async () => workbench.activeRun());

// The option sets the installed CLI actually accepts, so the composer offers
// exactly what `claude` supports rather than a list that drifts from it.
ipcMain.handle('workbench:options', async () => ({
  permissionModes: workbench.PERMISSION_MODES,
  defaultPermissionMode: workbench.DEFAULT_PERMISSION_MODE,
  effortLevels: workbench.EFFORT_LEVELS,
}));

// The answer to a permission prompt. Main validates the run and the request id;
// an answer for a run that has ended is dropped rather than resurrecting it.
ipcMain.handle('workbench:permission', (_e, { runId, id, decision } = {}) => {
  if (!['allow', 'always', 'deny'].includes(decision)) return { ok: false };
  return workbench.answerPermission(String(runId), String(id), decision);
});

ipcMain.handle('workbench:stop', async (_e, runId) => workbench.stop(runId));

ipcMain.handle('narrate:session', async (_e, sessionId) => {
  const { sessions } = await readAllAsync();
  titler.applyTitles(sessions);
  const session = sessions.find((x) => x.id === sessionId);
  if (!session) return { error: 'session not found' };
  return titler.narrateSession(session, store.getSettings());
});
// Individual Progress Story: a manager-facing narrative for ONE person over a
// chosen time window.
//   • For the user's OWN card, it's generated LOCALLY on their OWN Claude (their
//     subscription via `claude -p`, no shared key — see story-gen.cjs), from the
//     server-assembled prompt, then pushed UP as finished text. The run is
//     EXCLUDED from Activity (scratch cwd the tracker skips). The manager view
//     reads the pushed cache first, so repeat opens don't regenerate.
//   • For a MANAGED TEAMMATE, this machine has none of their local data (and
//     can't run their Claude), so it only reads the teammate's device-pushed
//     story from the backend — "not generated yet" if none exists.
// Self is detected by matching the requested id to this device's own identity
// (memberId) or local own-card id (developer name); a falsy id means "me".
ipcMain.handle('story:generate', async (_e, args) => {
  const { devId, from, to, window, refresh } = args || {};
  const settings = store.getSettings();
  const ident = syncClient.getIdentity() || {};
  const myName = (settings.developerName || '').trim();
  const isSelf = !devId || devId === ident.memberId || (myName && devId === myName);
  try {
    // 1. Read the cached story the member's OWN device generated + pushed — no
    // shared key. A manager viewing someone else only ever gets this.
    if (!refresh) {
      const cached = await syncClient.fetchMemberStoryCached({ settings, memberId: devId, from });
      if (cached && cached.narrative) return { story: cached };
    }

    // 2. My own story: generate it locally, right now, on my Claude (their
    // subscription — no key). This is the only device that can.
    if (isSelf) {
      const gen = await storyGen.generateNow({ settings, from, window });
      if (gen && gen.story && gen.story.narrative) return { story: gen.story };
      if (gen && gen.error) return { error: String(gen.error) };
      // insufficient activity, no Claude binary, etc. → treat as "nothing yet".
    }

    // 3. Viewing another member whose device hasn't pushed a story yet.
    return { notGenerated: true };
  } catch (e) {
    return { error: String((e && e.message) || e) };
  }
});
ipcMain.handle('settings:get', () => ({
  ...store.getSettings(),
  autostart: autostart.isEnabled(),
  // Environment → endpoint map, so the Settings dropdown can list options and
  // preview the resolved endpoint without duplicating the mapping.
  syncEnvironments: store.SYNC_ENVIRONMENTS,
  // Surfaced so teammates can confirm which build they're on (shown in Settings).
  appVersion: app.getVersion(),
}));
ipcMain.handle('settings:set', (_e, patch) => {
  const p = patch || {};
  if (typeof p.autostart === 'boolean') autostart.setEnabled(p.autostart);
  const merged = store.setSettings(p);
  claudeCli.setModelEnv(merged.modelEnv || '');
  claudeCli.setAnthropicKey(merged.anthropicKey || '');
  rebuildTray();
  return { ...merged, autostart: autostart.isEnabled() };
});
// Per-session privacy. Takes effect on the next sync tick (~3 min) with no
// restart: trySync re-reads settings every time.
ipcMain.handle('session:setPrivate', (_e, args) => {
  const a = args || {};
  return { privateSessionIds: store.setSessionPrivate(a.id, !!a.private) };
});
// ---- diagnostics: log file ----
ipcMain.handle('logs:open', async () => {
  const p = logger.getPath();
  if (!p) return { ok: false, error: 'no log file' };
  const err = await shell.openPath(p); // '' on success
  return err ? { ok: false, error: err } : { ok: true, path: p };
});
ipcMain.handle('logs:reveal', () => {
  const p = logger.getPath();
  if (!p) return { ok: false, error: 'no log file' };
  shell.showItemInFolder(p);
  return { ok: true, path: p };
});
ipcMain.handle('logs:path', () => ({ path: logger.getPath() || '' }));
// Why screenshots are or are not appearing. Screen recording is the usual
// answer and it is invisible otherwise: macOS only lists an app once it has
// asked, and an ad-hoc-signed build gets a fresh identity every rebuild, so a
// grant does not carry over.
ipcMain.handle('capture:status', () => {
  let permission = 'n/a';
  try {
    if (process.platform === 'darwin') permission = systemPreferences.getMediaAccessStatus('screen');
  } catch { permission = 'unknown'; }
  return { permission, lastReason: lastCaptureReason || 'not run yet' };
});
// Renderer-side errors (connection failures, crashes) folded into the same log.
ipcMain.on('log:renderer', (_e, { level, text } = {}) => logger.fromRenderer(level, text));

ipcMain.handle('sync:status', () => syncClient.getStatus());
ipcMain.handle('sync:enroll', async (_e, { enrollToken, displayName }) => {
  const settings = store.getSettings();
  try {
    const identity = await syncClient.enroll({
      endpoint: settings.sync.endpoint,
      enrollToken,
      // typedName, not displayName: only a human-typed name may seed the
      // roster — displayName backfills with a machine-derived guess.
      displayName: displayName || settings.sync.typedName,
      deviceInfo: { hostname: require('os').hostname(), os: process.platform, appVersion: app.getVersion() },
    });
    // Signing in IS the opt-in — turn sync on, the mirror of logout's disable
    // ("until the next sign-in"). Enrollment alone only writes the identity, so
    // without this a signed-in device keeps the off-by-default and every read
    // short-circuits to "not connected"/"no team data" unless a bundled config
    // happens to force it on.
    store.setSettings({ sync: { enabled: true } });
    // Now that we're enrolled, pull the shared companion config right away so
    // the check-in call works without the member pasting any keys.
    refreshCompanionConfig();
    rebuildTray();
    // After the config fetch, so the org's collabMcp knob is known. Not awaited
    // — the member is enrolled either way.
    void registerMcpAfterEnroll();
    return { ok: true, ...identity };
  } catch (e) {
    return { ok: false, error: String(e.message || e) };
  }
});
ipcMain.handle('sync:auditLog', () => syncClient.readAudit(50));
ipcMain.handle('sync:logout', () => {
  const result = syncClient.logout();
  store.setSettings({ sync: { enabled: false } }); // stop syncing until the next sign-in
  rebuildTray();
  return result;
});

// Onboarding: email+OTP login → self-service enrollment, one flow. The JWT
// never reaches the renderer; it's used once in the main process to mint the
// one-time enrollment token, which is redeemed immediately.
ipcMain.handle('auth:requestOtp', async (_e, { email }) => {
  try {
    await syncClient.requestOtp({ endpoint: store.getSettings().sync.endpoint, email });
    return { ok: true };
  } catch (e) {
    return { ok: false, error: String(e.message || e) };
  }
});

/**
 * Put the Ropeteam bridge into the member's own Claude Code, right after they
 * sign in.
 *
 * ── WHY IT RUNS HERE ───────────────────────────────────────────────────────
 * Enrolling is the moment we first know who they are and that Collab applies to
 * them, and it is the last moment they are paying attention to setup. Leaving
 * it until they open Claude Code means they open Claude Code and nothing is
 * there — which was the actual experience: the app printed a command and the
 * member had to find the bundled script path and run it themselves.
 *
 * ── WHY IT IS SAFE TO DO WITHOUT ASKING ────────────────────────────────────
 * It adds ONE named server pointing at a file inside this app, using the
 * member's own CLI, and it can be undone from Settings. It carries no
 * credential. It is idempotent, so a member who already did it by hand is
 * untouched. And it only runs when the ORG has Collab on — a member cannot
 * enable this for themselves and neither can this function.
 *
 * Never blocks and never fails sign-in: an error here leaves the member
 * enrolled with the printed fallback, exactly as before.
 */
async function registerMcpAfterEnroll() {
  try {
    const s = store.getSettings();
    if (!s || !s.sync || s.sync.collabMcp !== true) return;
    const res = await mcpRegister.ensureRegistered();
    if (res.status === 'registered') {
      console.log('[collab] registered the Ropeteam MCP server with Claude Code');
    } else if (res.status === 'no-cli') {
      console.log(`[collab] Claude Code not found; register manually: ${mcpRegister.manualCommand()}`);
    } else if (res.status === 'failed') {
      console.log(`[collab] MCP registration failed (${res.error}); run: ${mcpRegister.manualCommand()}`);
    }
  } catch {
    /* setup convenience, never a sign-in blocker */
  }
}

ipcMain.handle('auth:enrollWithOtp', async (_e, { email, otp }) => {
  const settings = store.getSettings();
  try {
    const identity = await syncClient.enrollWithOtp({
      endpoint: settings.sync.endpoint,
      email,
      otp,
      displayName: settings.sync.typedName,
      deviceInfo: { hostname: require('os').hostname(), os: process.platform, appVersion: app.getVersion() },
    });
    // Signing in IS the opt-in — enable sync (see sync:enroll above). Without
    // it a successful OTP login leaves sync off and chat/team read as broken.
    store.setSettings({ sync: { enabled: true } });
    // Enrolled — pull the shared companion config right away so the check-in
    // call works with zero further setup.
    refreshCompanionConfig();
    rebuildTray();
    // Same as the token path: hand the bridge to their own Claude Code so the
    // member never has to run `claude mcp add` themselves.
    void registerMcpAfterEnroll();
    return { ok: true, ...identity };
  } catch (e) {
    return { ok: false, error: String(e.message || e) };
  }
});

// Team tab: whether this device's account is a manager, and (only if so) the
// real team snapshot — both signed device-authenticated reads, same envelope
// the ingestion calls use. Best-effort: resolves to a safe default rather than
// throwing, since Settings/App poll this on every load.
ipcMain.handle('sync:myRole', async () => {
  try {
    return await syncClient.fetchMyRole({ settings: store.getSettings() });
  } catch (e) {
    return { isManager: false, isAdmin: false, error: String(e.message || e) };
  }
});
ipcMain.handle('sync:teamSnapshot', async () => {
  try {
    return await syncClient.fetchTeamSnapshot({ settings: store.getSettings() });
  } catch (e) {
    return { error: String(e.message || e) };
  }
});
ipcMain.handle('sync:memberSnapshot', async (_e, memberId) => {
  try {
    return await syncClient.fetchMemberSnapshot({ settings: store.getSettings(), memberId });
  } catch (e) {
    return { error: String(e.message || e) };
  }
});
ipcMain.handle('sync:membersList', async () => {
  try {
    return await syncClient.fetchMembersList({ settings: store.getSettings() });
  } catch (e) {
    return { members: [], error: String(e.message || e) };
  }
});

ipcMain.handle('sync:myTeams', async () => {
  try {
    return await syncClient.fetchMyTeams({ settings: store.getSettings() });
  } catch (e) {
    return { teams: [], error: String(e.message || e) };
  }
});

ipcMain.handle('sync:myOrgs', async () => {
  try {
    return await syncClient.fetchMyOrgs({ settings: store.getSettings() });
  } catch (e) {
    return { orgs: [], error: String(e.message || e) };
  }
});

// Which projects this machine knows, where each one syncs, and the org list —
// one call so the Settings section and the top-bar nudge cannot disagree.
ipcMain.handle('projects:syncList', async () => {
  try {
    const { sessions } = await readAllAsync();
    const settings = store.getSettings();
    // Normalized to the lowercased key space the UI looks up by, so a rule set
    // before this normalization (or from the web) still lines up with a session.
    const map = syncClient.projectSyncMap(settings);
    // The history floor holds here like everywhere else: a project whose last
    // activity predates it never syncs anything, so listing it only invites a
    // routing decision about data that already can't leave the machine. Same
    // rule as the sync clip — LAST activity, lenient on missing timestamps.
    const floor = syncClient.historyFromMs(settings);
    const beforeFloor = (s) => {
      if (floor === null) return false;
      const t = Date.parse(s.lastTs || s.firstTs || '');
      return !Number.isNaN(t) && t < floor;
    };
    const byName = new Map();
    for (const s of sessions || []) {
      const name = s.projectName || s.project;
      if (!name || beforeFloor(s)) continue;
      const row = byName.get(name) || { name, sessions: 0, lastTs: '' };
      row.sessions += 1;
      if ((s.lastTs || '') > row.lastTs) row.lastTs = s.lastTs || '';
      byName.set(name, row);
    }
    // A ruled project stays listed even with nothing above the floor, so the
    // rule is still visible and reversible — mirrors the web page.
    const listed = new Set([...byName.keys()].map((n) => n.toLowerCase()));
    for (const key of Object.keys(map)) {
      if (!listed.has(key)) byName.set(key, { name: key, sessions: 0, lastTs: '' });
    }
    let projects = [...byName.values()].sort((a, b) => (b.lastTs || '').localeCompare(a.lastTs || ''));
    // The SERVER's two tiers: what this member may READ (mine — accepted
    // invitations, founded projects, staff access) and what they may merely
    // DISCOVER and request (name + head-count only, no contents). The readable
    // tier is unioned into the project list; the discoverable tier drives the
    // "Request to collaborate" surface. Best-effort: the local list still stands
    // if the fetch fails.
    let discoverable = [];
    try {
      const visible = await syncClient.projectList({ settings });
      if (visible && Array.isArray(visible.mine)) {
        projects = syncClient
          .mergeReadableProjects(projects, visible.mine)
          .sort((a, b) => (b.lastTs || '').localeCompare(a.lastTs || ''));
      }
      if (visible && Array.isArray(visible.discoverable)) {
        discoverable = visible.discoverable;
      }
    } catch { /* offline — the locally-scanned list is still correct */ }
    let orgs = [];
    try {
      orgs = (await syncClient.fetchMyOrgs({ settings }))?.orgs || [];
    } catch { /* offline — Settings still lists projects, the nudge just stays quiet */ }
    return { projects, discoverable, map, orgs, currentOrgId: syncClient.getIdentity()?.orgId || null };
  } catch (e) {
    return { projects: [], discoverable: [], map: {}, orgs: [], error: String(e.message || e) };
  }
});

// Read-modify-write lives here, like session privacy — the renderer never
// round-trips a whole map it could clobber. Takes effect on the next sync
// tick; the org losing the project also gets its retraction there. The map is
// keyed lowercase to match the server (a web edit and a desktop edit are one
// setting), and the edit is pushed up best-effort so the web reflects it — the
// local map enforces immediately regardless of whether the push lands.
ipcMain.handle('projects:setSync', (_e, { project, rule } = {}) => {
  const name = String(project || '').trim().toLowerCase();
  if (!name) return { error: 'no project' };
  const settings = store.getSettings();
  // The normalized (lowercased) view, not the raw stored map — deleting the
  // lowercased key from a raw map that still holds a legacy mixed-case one
  // would no-op, and the push below would then re-send the stale rule.
  const map = { ...syncClient.projectSyncMap(settings) };
  const r = String(rule || '').trim();
  if (!r) delete map[name];
  else map[name] = r;
  // Dirty until the server acknowledges the push — the merge on the config poll
  // must not let a stale server row revert an explicit choice made here. A
  // stamp, not a boolean: an edit during an in-flight push bumps it, so that
  // push's completion cannot clear protection the newer edit still needs.
  const dirty = { ...(settings.projectSyncDirty || {}) };
  dirty[name] = (dirty[name] || 0) + 1;
  store.setSettings({ projectSync: map, projectSyncDirty: dirty });
  chainProjectSync(() => pushProjectSyncRule(name)).catch((e) =>
    console.warn('[main] project-sync push failed:', e?.message || e));
  return { map };
});

// Re-bind this device into another of the member's orgs, then drop every
// main-process cache that belongs to the old org — the renderer reloads itself
// once this resolves, so main-process state is the only thing that would
// survive the switch and leak across tenants.
ipcMain.handle('sync:switchOrg', async (_e, { orgId } = {}) => {
  let identity;
  try {
    identity = await syncClient.switchOrg({ settings: store.getSettings(), orgId });
  } catch (e) {
    // Log too, not just return: the renderer now shows this, but a member who
    // hits it once and moves on leaves no screenshot — the reason has to survive
    // in the file. Transient by nature (a sync pass mid-flight, a network blip).
    console.warn('[main] switch-org failed:', e?.message || e);
    return { ok: false, error: String(e.message || e) };
  }
  // The bind is the point of no return: every signed call now acts in the new
  // org, so nothing below may turn success into { ok: false } — the renderer
  // must reload no matter how the cleanup fares.
  try {
    store.setRemoteConfig({}); // old org's companion keys must not overlay the new org's
    reportGen.reset();
    storyGen.reset();
    docGen.reset();
  } catch { /* cache purge is best-effort */ }
  refreshCompanionConfig(); // self-catching; the fresh renderer picks it up when it lands
  Promise.resolve(rebuildTray()).catch(() => {});
  return { ok: true, ...identity };
});

// Report layer: work reports, the team digest, 1:1 prep and the forwardable
// one-pager, all read back over the device signature. `null` on failure is the
// renderer's contract (see sync.cjs), so the reason is only recoverable from the
// log — a 403 here means the account isn't a manager, not that the read broke.
ipcMain.handle('sync:teamDigest', async (_e, { from, window } = {}) => {
  try {
    return await syncClient.fetchTeamDigest({ settings: store.getSettings(), from, window });
  } catch (e) {
    console.warn('[main] teamDigest read failed:', e?.message || e);
    return null;
  }
});
ipcMain.handle('sync:workReport', async (_e, { memberId, from, window, date } = {}) => {
  try {
    return await syncClient.fetchWorkReport({ settings: store.getSettings(), memberId, from, window, date });
  } catch (e) {
    console.warn('[main] workReport read failed:', e?.message || e);
    return null;
  }
});
ipcMain.handle('sync:oneOnOnePrep', async (_e, { memberId, from, window } = {}) => {
  try {
    return await syncClient.fetchOneOnOnePrep({ settings: store.getSettings(), memberId, from, window });
  } catch (e) {
    console.warn('[main] oneOnOnePrep read failed:', e?.message || e);
    return null;
  }
});
ipcMain.handle('sync:onePager', async (_e, { from, window } = {}) => {
  try {
    return await syncClient.fetchOnePager({ settings: store.getSettings(), from, window });
  } catch (e) {
    console.warn('[main] onePager read failed:', e?.message || e);
    return null;
  }
});
ipcMain.handle('sync:adjustItem', async (_e, { memberId, itemTitle, insightKey, windowFrom, impact, acknowledge, handled } = {}) => {
  try {
    return await syncClient.pushAdjustItem({
      settings: store.getSettings(),
      memberId, itemTitle, insightKey, windowFrom, impact, acknowledge, handled,
    });
  } catch (e) {
    console.warn('[main] adjustItem failed:', e?.message || e);
    return null;
  }
});

// Profile: the photo and display name are already persisted locally
// (settings:set) before this fires — here we push them to the backend's User
// record so the team views render them. Values come from what was saved (one
// source of truth), but only the fields the renderer says CHANGED go up: an
// unchanged local avatar ('' on a second machine) must not clear the photo
// another device set, and an unchanged fallback name must not revert a rename
// made elsewhere. Best-effort: returns { skipped | error } rather than throwing.
ipcMain.handle('sync:profile', async (_e, changed) => {
  try {
    const settings = store.getSettings();
    const c = changed || {};
    return await syncClient.syncProfileNow({
      settings,
      avatarDataUrl: c.avatar ? settings.avatarDataUrl || '' : undefined,
      name: c.name ? (settings.sync && settings.sync.typedName) || '' : undefined,
      digestCadence: settings.digestCadence,
      stuckMatchOptOut: settings.stuckMatchOptOut,
    });
  } catch (e) {
    return { error: String(e.message || e) };
  }
});

// Overview tab: assign/clear a member's manager. Admin-only server-side —
// throws with the server's exact validation reason (self-assignment, cycle)
// on rejection, surfaced to the renderer as `{ ok: false, error }` so the UI
// can show it rather than fail silently.
ipcMain.handle('sync:adminOp', async (_e, op) => {
  try {
    const endpoint = (store.getSettings().sync || {}).endpoint;
    return { ok: true, data: await syncClient.adminOpForDevice({ endpoint, ...(op || {}) }) };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
});

ipcMain.handle('sync:setManager', async (_e, { targetUserId, managerId }) => {
  const settings = store.getSettings();
  try {
    const result = await syncClient.setManagerForDevice({
      endpoint: settings.sync.endpoint,
      targetUserId,
      managerId,
    });
    return { ok: true, ...result };
  } catch (e) {
    return { ok: false, error: String(e.message || e) };
  }
});

// Check-in call: open a live avatar connection and hand only the short-lived
// token to the renderer SDK. Preferred path: the backend mints the token
// against this member's own omniagent (per-member knowledge + tools + memory;
// the Napster API key never touches this machine). Fallback for un-enrolled
// devices: the legacy direct connection using the locally-configured key.
ipcMain.handle('napster:createConnection', async (_e, input) => {
  const settings = store.getSettings();
  // `forceDirect` skips the backend omniagent path — the renderer sets it on a
  // retry after a transport error, so a stale/misconfigured backend token can't
  // trap the call in "Connection trouble": we fall back to the direct
  // connection (bundled key), which needs only the Napster platform to be
  // reachable, not our backend.
  if (!input?.forceDirect && settings.sync?.endpoint && syncClient.getStatus().enrolled) {
    try {
      const session = await syncClient.createCallSession({
        endpoint: settings.sync.endpoint,
        instructions: (input || {}).instructions,
      });
      console.log('[main] call-session via backend — agent', session.agentId || '(unknown)');
      return session;
    } catch (e) {
      console.warn('[main] backend call-session failed — falling back to direct:', e?.message || e);
    }
  }
  const apiKey = (settings.napster?.apiKey || '').trim();
  return napster.createConnection(apiKey, input || {});
});
ipcMain.handle('napster:listCompanions', async () => {
  const apiKey = (store.getSettings().napster?.apiKey || '').trim();
  return napster.listCompanions(apiKey);
});

// ---------- lifecycle ----------

// Single instance: the LaunchAgent and manual launches must not stack.
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.exit(0); // immediate, unconditional — app.quit() can race window creation
} else {
  app.on('second-instance', () => { const w = openMain(); w.show(); w.focus(); });
}

app.whenReady().then(() => {
  store.init(app.getPath('userData'));

  // The Sami practice call needs microphone (and camera in video mode) access
  // inside the renderer. Electron blocks getUserMedia unless we approve it, so
  // grant media/mediaKeySystem to our own local content. (The OS-level mic
  // prompt still gates real capture — this only clears Electron's own gate.)
  try {
    session.defaultSession.setPermissionRequestHandler((_wc, permission, cb) => {
      cb(permission === 'media' || permission === 'mediaKeySystem');
    });
    session.defaultSession.setPermissionCheckHandler((_wc, permission) =>
      permission === 'media' || permission === 'mediaKeySystem');
  } catch (e) { console.warn('[main] permission handler setup failed', e); }

  // Ask macOS for the microphone ONCE, up front — otherwise the TCC prompt
  // fires mid-call the first time getUserMedia runs. With the app ad-hoc
  // signed (scripts/adhoc-sign.cjs) the grant persists for this build.
  if (process.platform === 'darwin') {
    try {
      if (systemPreferences.getMediaAccessStatus('microphone') !== 'granted') {
        systemPreferences.askForMediaAccess('microphone').catch(() => {});
      }
    } catch (e) { console.warn('[main] mic preflight failed', e); }
  }

  titler.init(app.getPath('userData'));
  capture.init(app.getPath('userData'));
  syncClient.init(app.getPath('userData'));
  storyGen.init(app.getPath('userData'));
  reportGen.init(app.getPath('userData'));
  docGen.init(app.getPath('userData'));
  claudeCli.init(app.getPath('userData'));
  // Model access from Settings applies to the app's own CLI children only.
  const startupSettings = store.getSettings();
  claudeCli.setModelEnv(startupSettings.modelEnv || '');
  claudeCli.setAnthropicKey(startupSettings.anthropicKey || '');

  // Heal devices enrolled before sign-in turned sync on — the bug that left an
  // enrolled member stuck on "not connected"/"no team data". Enrollment is the
  // opt-in, so completing it here is the same act, but exactly ONCE: the marker
  // means a member who later turns sharing off in Settings is never re-enabled.
  // New sign-ins already enable at enroll (see the sync:enroll handler).
  try {
    if (syncClient.getStatus().enrolled && !store.getSettings().signInSyncHealed) {
      const patch = { signInSyncHealed: true };
      if (!store.getSettings().sync.enabled) patch.sync = { enabled: true };
      store.setSettings(patch);
    }
  } catch (e) { console.warn('[main] sync heal skipped', e); }

  refreshCompanionConfig(); // pull shared keys from the API (if enrolled)
  setInterval(refreshCompanionConfig, COMPANION_CONFIG_REFRESH_MS);
  teamhub.start(); // Manager Hub (loopback WS) — local test mode of the Rope Team Protocol
  nativeTheme.themeSource = 'dark';
  openMain();
  createTray();

  // First run: honor the requested default of starting at login, once.
  const s = store.getSettings();
  if (s.autostart && !autostart.isEnabled()) autostart.setEnabled(true);

  // Only prompt while the OS has never been asked; a decline is final.
  setTimeout(() => {
    const status =
      process.platform === 'darwin' ? systemPreferences.getMediaAccessStatus('screen') : 'granted';
    // A denied app that never attempts a capture is absent from System Settings
    // entirely — there is no row to switch on, which reads as "the app doesn't
    // support it". One attempt per launch registers it in the list. macOS will
    // not re-prompt, so this cannot nag.
    if (status === 'denied') {
      capture.registerWithScreenRecording().catch(() => {});
      return;
    }
    if (status !== 'not-determined') return;
    const last = s.screenPromptAt ? new Date(s.screenPromptAt).getTime() : 0;
    if (Date.now() - last < 24 * 3600e3) return;
    capture.ensurePermission().then((r) => {
      if (r !== 'granted') store.setSettings({ screenPromptAt: new Date().toISOString() });
    }).catch(() => {});
  }, 2500);

  // Reactivating shows the window where it was left — navigating here sent
  // every cmd-tab and dock click back to Activity.
  app.on('activate', () => { const w = openMain(); w.show(); w.focus(); });
});

app.on('before-quit', () => { isQuitting = true; workbench.stopAll(); });

app.on('window-all-closed', () => {
  // Keep running in the tray on macOS; quit elsewhere.
  if (process.platform !== 'darwin') app.quit();
});
