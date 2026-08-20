'use strict';

// Rope Team Sync Protocol v2 — client stub (see docs/SYNC-PROTOCOL.md).
// Implements: Ed25519 device keypair, canonical-JSON contentHash, signed
// envelopes (X-Rope-Signature), monotonic seq with write-ahead persistence,
// and the append-only "what left my machine" audit log.
// Sync is DISABLED by default; nothing transmits until settings.sync.enabled
// is true AND an endpoint is configured.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
// Electron's fetch, not Node's. Node has its own DNS, proxy and CA handling and
// ignores the machine's: behind a corporate proxy or a TLS-inspecting security
// agent, every call dies as a bare "fetch failed" while the same machine's
// browser is fine. net.fetch goes through Chromium, so it honours the system
// proxy (including PAC) and the keychain's root certificates.
// Guarded like store.cjs's own electron require: this module also runs OUTSIDE
// Electron now, in the stdio MCP bridge (mcp-stdio.cjs), where `electron`
// resolves to a path string and `net` is undefined.
let net = null;
try { ({ net } = require('electron')); } catch { /* not under Electron */ }
const { buildSignals } = require('./signals.cjs');
const { safeShotCaption } = require('./shot-caption.cjs');
const { repoRootOf } = require('./dataReader.cjs');
const transcript = require('./transcript.cjs');
const { gitCommits, gitUncommittedShape } = require('./git-stat.cjs');

// v2 folds the org into the signed bytes (server: SYNC_PROTOCOL_VERSION).
const SYNC_PROTOCOL_VERSION = 2;

let dataDir = null;

function init(userDataPath) {
  dataDir = userDataPath;
  fs.mkdirSync(dataDir, { recursive: true });
  orgPeriodsCache = null; // journal belongs to the data dir just selected
  transcript.init(userDataPath);
}

const keyPath = () => path.join(dataDir, 'device-key.pem');       // file-backed, 0600 — not Keychain
const pubPath = () => path.join(dataDir, 'device-key.pub.pem');
const seqPath = () => path.join(dataDir, 'sync-seq.json');
const auditPath = () => path.join(dataDir, 'audit.jsonl');
const identPath = () => path.join(dataDir, 'sync-identity.json');

// ---- identity ----

// Raw 32-byte Ed25519 public key, base64 — what the server's /enroll and
// signature verification actually expect (not the SPKI PEM wrapper, which
// carries a 12-byte ASN.1 prefix around the same 32 bytes).
function rawPublicKeyBase64(privateKey) {
  const jwk = crypto.createPublicKey(privateKey).export({ format: 'jwk' });
  return Buffer.from(jwk.x, 'base64url').toString('base64');
}

function ensureKeypair() {
  if (fs.existsSync(keyPath())) {
    const privateKey = crypto.createPrivateKey(fs.readFileSync(keyPath()));
    return {
      privateKey,
      publicPem: fs.readFileSync(pubPath(), 'utf8'),
      publicKeyBase64: rawPublicKeyBase64(privateKey),
    };
  }
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const privPem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  const pubPem = publicKey.export({ type: 'spki', format: 'pem' });
  fs.writeFileSync(keyPath(), privPem, { mode: 0o600 });
  fs.writeFileSync(pubPath(), pubPem);
  const priv = crypto.createPrivateKey(privPem);
  return { privateKey: priv, publicPem: pubPem, publicKeyBase64: rawPublicKeyBase64(priv) };
}

function getIdentity() {
  try { return JSON.parse(fs.readFileSync(identPath(), 'utf8')); } catch { return null; }
}

function setIdentity(ident) {
  // Write-then-rename: a crash mid-write must never leave half a JSON file,
  // which getIdentity() reads as null and silently drops the app to Onboarding.
  const tmp = identPath() + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(ident, null, 2));
  fs.renameSync(tmp, identPath());
}

// ---- org attribution journal ----
// Which org this device was bound to, over time: [{ orgId, from }] ordered by
// `from` (epoch ms), each period running to the next entry's start. Synced
// payloads carry only activity from periods bound to the CURRENT org (see
// scopeToBoundOrg), so switching orgs cannot carry one client's work history
// into the other. `orgId: null` marks a logged-out gap — that time belongs to
// nobody.
const orgPeriodsPath = () => path.join(dataDir, 'org-periods.json');
let orgPeriodsCache = null;

function writeOrgPeriods(periods) {
  // Cache first: the in-memory journal governs this run even when the disk
  // write fails (full disk, EPERM) — attribution must never silently run on a
  // stale journal, and the load-time reconcile heals the file next launch.
  orgPeriodsCache = periods;
  try {
    const tmp = orgPeriodsPath() + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(periods, null, 2));
    fs.renameSync(tmp, orgPeriodsPath());
  } catch { /* see above — cache still holds the truth for this process */ }
}

// First run on a device that predates the journal: rebuild the binding history
// from the audit log, which has recorded every enroll/switch/logout all along
// (a switch names BOTH sides, so even history from before the first entry gets
// its rightful owner). A device that never switched owns its whole history for
// its enrolled org — identical to what it was already syncing.
function seedOrgPeriods(ident) {
  const events = [];
  try {
    for (const line of fs.readFileSync(auditPath(), 'utf8').split('\n')) {
      if (!line.trim()) continue;
      let e;
      try { e = JSON.parse(line); } catch { continue; }
      const at = Date.parse(e.at || '');
      if (Number.isNaN(at)) continue;
      if (e.event === 'switch-org') events.push({ at, orgId: e.orgId ?? null, fromOrgId: e.fromOrgId ?? null });
      else if (e.event === 'enroll') events.push({ at, orgId: e.orgId ?? null });
      else if (e.event === 'logout') events.push({ at, orgId: null });
    }
  } catch { /* no audit yet — fresh device */ }
  events.sort((a, b) => a.at - b.at);
  const periods = [];
  for (const e of events) {
    // The first switch names where the device had been all along.
    if (periods.length === 0 && e.fromOrgId) periods.push({ orgId: e.fromOrgId, from: 0 });
    const last = periods[periods.length - 1];
    if (!last || last.orgId !== e.orgId) {
      // The device's FIRST bound org owns the whole history — that is exactly
      // what it was already syncing before the journal existed. Every real
      // device's first audit line is its own enroll, so seeding that period at
      // e.at would silently cut everyone's pre-enrollment backfill.
      periods.push({ orgId: e.orgId, from: last ? e.at : 0 });
    }
  }
  if (periods.length === 0) periods.push({ orgId: ident.orgId, from: 0 });
  // The journal must end on the org the device is bound to NOW — audit gaps
  // (file cleared, pre-audit enrolls) resolve in favor of the live identity.
  if (periods[periods.length - 1].orgId !== ident.orgId) {
    periods.push({ orgId: ident.orgId, from: Date.now() });
  }
  return periods;
}

function ensureOrgPeriods() {
  let periods = orgPeriodsCache;
  if (!periods) {
    try {
      const parsed = JSON.parse(fs.readFileSync(orgPeriodsPath(), 'utf8'));
      if (Array.isArray(parsed)) periods = parsed;
    } catch { /* missing — seed below */ }
  }
  const ident = getIdentity();
  if (!periods || (periods.length === 0 && ident)) {
    periods = ident ? seedOrgPeriods(ident) : [];
    writeOrgPeriods(periods);
  } else {
    orgPeriodsCache = periods;
  }
  // Heal divergence on every read: if an append was ever lost (crash between
  // the identity swap and the journal write), the tail must still name the org
  // the device is bound to NOW — a stale tail would slide the other org's work
  // past recordOrgPeriod's same-org check on the next switch back.
  const last = periods[periods.length - 1];
  if (ident && last && last.orgId !== ident.orgId) {
    writeOrgPeriods([...periods, { orgId: ident.orgId, from: Math.max(Date.now(), last.from) }]);
    return orgPeriodsCache;
  }
  return periods;
}

/** Append a binding change (enroll, switch, logout-with-null). Idempotent per org. */
function recordOrgPeriod(orgId) {
  const periods = ensureOrgPeriods();
  const last = periods[periods.length - 1];
  if (last && last.orgId === orgId) return;
  // Clamped monotonic: an NTP step backwards must not produce an out-of-order
  // journal — boundOrgAt assumes ascending `from`, and ties go to the later
  // period by the boundary rule.
  const from = Math.max(Date.now(), last ? last.from : 0);
  writeOrgPeriods([...periods, { orgId, from }]);
}

// ---- canonical JSON + hashing ----

// Mirrors real JSON.stringify semantics exactly (which is what the actual
// wire body and the server's hash verification both use): object keys whose
// value is `undefined` are DROPPED, not stringified as the literal text
// "undefined" (invalid JSON) — array elements that are `undefined` become
// `null`, same as JSON.stringify. Getting this wrong silently breaks the
// contentHash the moment any field is legitimately omitted (e.g. this
// module's own safe*() helpers returning undefined to redact raw content).
function canonical(obj) {
  if (Array.isArray(obj)) return '[' + obj.map((v) => (v === undefined ? 'null' : canonical(v))).join(',') + ']';
  if (obj && typeof obj === 'object') {
    const keys = Object.keys(obj).filter((k) => obj[k] !== undefined).sort();
    return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonical(obj[k])).join(',') + '}';
  }
  return JSON.stringify(obj);
}

function contentHash(body) {
  return 'sha256:' + crypto.createHash('sha256').update(canonical(body)).digest('hex');
}

// ---- seq (write-ahead: persist before send so a crash never reuses a seq) ----

function nextSeq() {
  let seq = 0;
  try { seq = JSON.parse(fs.readFileSync(seqPath(), 'utf8')).seq || 0; } catch { /* first run */ }
  seq += 1;
  const fd = fs.openSync(seqPath(), 'w');
  fs.writeSync(fd, JSON.stringify({ seq }));
  fs.fsyncSync(fd);
  fs.closeSync(fd);
  return seq;
}

// ---- payload building (summary tier — titles/summaries/spend; conversation
// turns travel only through the transcript pipeline, secrets redacted) ----
//
// `s.title`/`s.description` from dataReader.cjs are frequently raw-prompt-
// derived (dataReader falls back to a truncated excerpt of what the person
// actually typed when there's no native Claude Code title, and `description`
// is ALWAYS the first human prompt's text, full stop — there is no "native,
// non-raw" description). Same for `st.label` on sub-tasks: it's the sub-
// task's own prompt text, truncated. None of that may leave through THESE
// builders. The only things allowed here are: the session's native
// Claude-Code-assigned title (a label the person or Claude Code itself gave
// it, not conversation content), a Haiku-generated summary once cached
// (titler.cjs's `s.aiSummary`), or safe "what was done" metadata (files
// touched, commands run). Raw prompt/response text belongs to the transcript
// pipeline, which redacts secrets first and runs only where the org enables
// it — never to a summary field.

/** Native title (custom/Claude-Code AI title) or a Haiku one — never the raw-prompt fallback. */
function safeTitle(s) {
  if (!s.needsTitle) return s.title; // native — Claude Code already assigned this, not derived from a raw excerpt
  if (s.titleSource === 'haiku') return s.title; // AI-generated, cached
  const kind = s.agentKind === 'workflow' ? 'Workflow' : s.agentKind === 'subagent' ? 'Subagent' : 'Session';
  return `${kind} · ${s.project}`; // generic placeholder until a real title exists
}

/**
 * The session's description: the locally-generated summary or nothing.
 * dataReader's own `description` is raw prompt text, always, and that stays
 * on this machine — the old `shareFullDetail` path that shipped it redacted
 * is retired; transcripts (org-gated, member-consented) are its successor.
 */
function safeDescription(s) {
  return s.aiSummary ? s.aiSummary : undefined;
}

/** Whether this org has turned on Tier 1½ work detail. Server-served, default off. */
function workDetail(settings) {
  return !!(settings && settings.sync && settings.sync.workDetail);
}

const FILES_EDITED_SENT = 150;
const FILES_READ_SENT = 75;
const FILE_SET_RECENCY_MS = 35 * 86400e3;

/**
 * The session's file sets, reduced before anything leaves: repo-relative for
 * files under the session's own repo root (a worktree counts as its repo),
 * BASENAME for anything outside it — a path in a personal directory or another
 * client's repo must not leak layout. Ships only when the org turned on
 * workDetail, and only for recent sessions, so the batch stays light.
 */
function safeFileSet(s, settings) {
  if (!workDetail(settings)) return undefined;
  const f = s.files;
  if (!f || (!f.edited?.length && !f.read?.length)) return undefined;
  if (!s.lastTs || Date.now() - new Date(s.lastTs).getTime() > FILE_SET_RECENCY_MS) {
    return undefined;
  }
  // Separators normalize first so a Windows host reduces the same way —
  // otherwise a backslash path never matches the prefix and ships whole.
  const norm = (p) => String(p).replace(/\\+/g, '/');
  const root = s.projectPath ? repoRootOf(String(s.projectPath)) : null;
  const prefix = root ? `${norm(root).replace(/\/+$/, '')}/` : null;
  const reduce = (list, cap) => {
    const out = [];
    const seenPaths = new Set();
    for (const p of list || []) {
      const abs = norm(p);
      const rel = prefix && abs.startsWith(prefix) ? abs.slice(prefix.length) : abs.split('/').pop();
      if (!rel || seenPaths.has(rel)) continue;
      seenPaths.add(rel);
      out.push(rel.slice(0, 200));
      if (out.length >= cap) break;
    }
    return out;
  };
  const edited = reduce(f.edited, FILES_EDITED_SENT);
  const read = reduce(f.read, FILES_READ_SENT);
  return edited.length || read.length ? { edited, read } : undefined;
}

/**
 * "What was done" from tool-call metadata — never the sub-task's own prompt text.
 *
 * Names, not just counts. "3 files" tells a report generator nothing; "auth.service.ts,
 * jwt.guard.ts, otp.store.ts · npm test, git commit" lets it say what the work actually
 * was. This is the same material the app's own narration is told to ground itself in,
 * and it is metadata about the work rather than any of its content.
 *
 * Two deliberate reductions keep it that way: files are reduced to BASENAMES (a full
 * path leaks directory structure, and on client work that can mean client names), and
 * commands to the EXECUTABLE only (arguments carry paths, hostnames and occasionally
 * secrets). Both are capped so one enormous session cannot dominate a payload.
 */
const FILES_SENT = 8;
const CMDS_SENT = 6;

function safeSubtaskSummary(st) {
  const a = st.actions;
  const parts = [];
  // st.label IS the sub-task's prompt — it never travels.
  if (!a) return undefined;

  const files = (a.files || [])
    .map((f) => String(f).split('/').pop())
    .filter(Boolean);
  if (files.length) {
    const shown = files.slice(0, FILES_SENT).join(', ');
    parts.push(files.length > FILES_SENT ? `${shown} +${files.length - FILES_SENT}` : shown);
  }

  const cmds = [
    ...new Set((a.cmds || []).map((c) => String(c).trim().split(/\s+/)[0]).filter(Boolean)),
  ];
  if (cmds.length) {
    const shown = cmds.slice(0, CMDS_SENT).join(', ');
    parts.push(cmds.length > CMDS_SENT ? `${shown} +${cmds.length - CMDS_SENT}` : shown);
  }

  if (parts.length) return parts.join(' · ');
  const toolCount = Object.values(a.tools || {}).reduce((sum, n) => sum + n, 0);
  return toolCount ? `${toolCount} tool call${toolCount === 1 ? '' : 's'}` : undefined;
}

// ---- usage windows ----
// The same aggregate the Home card shows (teamhub.cjs `sumWindow`), bucketed by
// RECORD timestamp rather than session start — a session that opened last week but
// ran today still counts toward today. `prompts`/`words` come from the input log, so
// they're the real counts, not a proxy. Tier-1 safe: numbers, model/project names,
// no text.
//
// input/output/cacheWrite/cacheRead/models/projects mirror what the Analytics
// view's own `aggregate()` already computes locally (src/lib/aggregate.js) —
// same per-record fields and per-model/per-project rollup, just windowed the
// same way the totals are, so "Cost by model"/"Top projects" on the website
// can respect whichever window a manager has selected instead of always
// showing an unwindowed all-time figure.
const WINDOW_DAY_MS = 24 * 3600e3;

function aggregateWindow(records, inputs, fromMs, toMs) {
  const totals = {
    cost: 0,
    tokens: 0,
    requests: 0,
    words: 0,
    prompts: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheWriteTokens: 0,
    cacheReadTokens: 0,
  };
  const byModel = {};
  const byProject = {};
  for (const r of records || []) {
    if (!r.timestamp) continue;
    const t = new Date(r.timestamp).getTime();
    if (t < fromMs || t >= toMs) continue;
    totals.cost += r.cost || 0;
    totals.tokens += r.totalTokens || 0;
    totals.requests += 1;
    totals.inputTokens += r.input || 0;
    totals.outputTokens += r.output || 0;
    totals.cacheWriteTokens += (r.cacheWrite5m || 0) + (r.cacheWrite1h || 0);
    totals.cacheReadTokens += r.cacheRead || 0;

    if (r.modelName) {
      const m = (byModel[r.modelName] ||= { name: r.modelName, cost: 0, tokens: 0, requests: 0 });
      m.cost += r.cost || 0;
      m.tokens += r.totalTokens || 0;
      m.requests += 1;
    }
    if (r.project) {
      const p = (byProject[r.project] ||= {
        name: r.project,
        cost: 0,
        tokens: 0,
        requests: 0,
        inputTokens: 0,
        outputTokens: 0,
        cacheWriteTokens: 0,
        cacheReadTokens: 0,
      });
      p.cost += r.cost || 0;
      p.tokens += r.totalTokens || 0;
      p.requests += 1;
      p.inputTokens += r.input || 0;
      p.outputTokens += r.output || 0;
      p.cacheWriteTokens += (r.cacheWrite5m || 0) + (r.cacheWrite1h || 0);
      p.cacheReadTokens += r.cacheRead || 0;
    }
  }
  for (const inp of inputs || []) {
    if (!inp.timestamp) continue;
    const t = new Date(inp.timestamp).getTime();
    if (t >= fromMs && t < toMs) {
      totals.words += inp.words || 0;
      totals.prompts += 1;
    }
  }
  totals.cost = Number(totals.cost.toFixed(4));
  totals.tokens = Math.round(totals.tokens);
  totals.inputTokens = Math.round(totals.inputTokens);
  totals.outputTokens = Math.round(totals.outputTokens);
  totals.cacheWriteTokens = Math.round(totals.cacheWriteTokens);
  totals.cacheReadTokens = Math.round(totals.cacheReadTokens);

  const models = Object.values(byModel)
    .map((m) => ({
      name: m.name,
      cost: Number(m.cost.toFixed(4)),
      tokens: Math.round(m.tokens),
      requests: Math.round(m.requests),
    }))
    .sort((a, b) => b.cost - a.cost);
  const projects = Object.values(byProject)
    .map((p) => ({
      name: p.name,
      cost: Number(p.cost.toFixed(4)),
      tokens: Math.round(p.tokens),
      requests: Math.round(p.requests),
      inputTokens: Math.round(p.inputTokens),
      outputTokens: Math.round(p.outputTokens),
      cacheWriteTokens: Math.round(p.cacheWriteTokens),
      cacheReadTokens: Math.round(p.cacheReadTokens),
    }))
    .sort((a, b) => b.cost - a.cost);

  // fromMs travels with the aggregate so the server can tell a window that
  // honoured the history floor from one computed before that clamp existed. It
  // cannot recompute these itself — it never sees the raw records — so without
  // the marker its only safe move would be to drop every window whose nominal
  // range predates the floor, permanently emptying "This Week" for any org whose
  // floor is under a week old.
  return { ...totals, models, projects, fromMs };
}

/** Quarter/year-start in local time — same date math as the Analytics view's
 *  own `windowStart()` (src/lib/aggregate.js), ported here so the synced
 *  windows agree with what the desktop app would show for the same range. */
function quarterStartMs(now) {
  const q = Math.floor(now.getMonth() / 3);
  return new Date(now.getFullYear(), q * 3, 1).getTime();
}
function yearStartMs(now) {
  return new Date(now.getFullYear(), 0, 1).getTime();
}
/** Monday-00:00 and 1st-of-month, matching `windowStart()`'s 'week'/'month'
 *  cases. These back the *Calendar variants below; `week`/`month` stay rolling. */
function weekStartMs(now) {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  const dow = (d.getDay() + 6) % 7; // Monday = 0
  d.setDate(d.getDate() - dow);
  return d.getTime();
}
function monthStartMs(now) {
  return new Date(now.getFullYear(), now.getMonth(), 1).getTime();
}

/**
 * The per-window aggregates behind the KPI tiles, Top projects, Cost by model and
 * the token-type split.
 *
 * Every window start is clamped to the team-wide history floor. Without that the
 * biggest-looking numbers in the product silently ignore it — `all` starts at the
 * epoch, so an org that set a floor still saw pre-floor projects and spend in the
 * tables, which is exactly the data they had decided not to share.
 */
function buildWindows(records, inputs, settings) {
  const nowDate = new Date();
  const now = nowDate.getTime();
  const floor = historyFromMs(settings);
  const clamp = (fromMs) => (floor === null ? fromMs : Math.max(fromMs, floor));
  const midnight = new Date();
  midnight.setHours(0, 0, 0, 0);
  const t0 = midnight.getTime();
  return {
    today: aggregateWindow(records, inputs, clamp(t0), now + 1),
    yesterday: aggregateWindow(records, inputs, clamp(t0 - WINDOW_DAY_MS), t0),
    week: aggregateWindow(records, inputs, clamp(now - 7 * WINDOW_DAY_MS), now + 1),
    month: aggregateWindow(records, inputs, clamp(now - 30 * WINDOW_DAY_MS), now + 1),
    // Calendar-aligned twins of the two above. Additive on purpose: `week`/
    // `month` stay rolling so every existing consumer (Overview bar heights,
    // the consumption leaderboard, signals.leverageRatio, the org rollup
    // banner) keeps the numbers it has today, while the Analytics view reads
    // these and finally agrees with the desktop app's own `windowStart()`.
    weekCalendar: aggregateWindow(records, inputs, clamp(weekStartMs(nowDate)), now + 1),
    monthCalendar: aggregateWindow(records, inputs, clamp(monthStartMs(nowDate)), now + 1),
    quarter: aggregateWindow(records, inputs, clamp(quarterStartMs(nowDate)), now + 1),
    year: aggregateWindow(records, inputs, clamp(yearStartMs(nowDate)), now + 1),
    all: aggregateWindow(records, inputs, clamp(0), now + 1),
  };
}

// Team-wide history floor as epoch ms, or null when unset. The trails already
// honour it; sessions and check-ins are sent from full local history, so they
// have to be clipped here too or activity from before it still leaves.
function historyFromMs(settings) {
  const hf = settings && settings.sync && settings.sync.historyFrom;
  if (!hf || Number.isNaN(Date.parse(hf))) return null;
  return new Date(hf).getTime();
}

// Sessions the member marked private, straight off the settings the sync layer
// already receives (store.getSettings() is re-read per tick, so this can't go
// stale). Same shape as historyFromMs above: a policy field read off `settings`.
function privateIdsFrom(settings) {
  const ids = settings && settings.privateSessionIds;
  return new Set(Array.isArray(ids) ? ids : []);
}

// A shot goes up once per (session, capture time), not on every 3-minute
// batch — the server preserves the stored copy when later batches omit it.
// Same full-then-incremental idea as the trail, and the same 6h self-heal
// bound on anything a failed send lost.
const SHOT_RESEND_INTERVAL_MS = 6 * 3600e3;
const sentShots = new Map(); // sessionId -> shot ts already sent
let lastShotResetAt = 0;

function shotToSend(s) {
  const shot = s.shot;
  if (!shot || !shot.dataUrl || typeof shot.dataUrl !== 'string') return undefined;
  if (!shot.dataUrl.startsWith('data:image/') || shot.dataUrl.length > 220_000) return undefined;
  if (sentShots.get(s.id) === shot.ts) return undefined;
  sentShots.set(s.id, shot.ts);
  return {
    ts: shot.ts,
    // Ledgers written before the caption went safe hold raw prompt text and
    // command lines for up to 200 shots — rebuild at the boundary, whatever
    // capture stored.
    caption: safeShotCaption(shot.caption),
    dataUrl: shot.dataUrl,
  };
}

// ---- commit metadata (Phase D) ----
//
// A session that ran `git commit` landed something. The transcript records THAT
// it happened but not WHICH commit, so the sha is read back from the repository
// afterwards — read-only, on demand, and never as a hook: nothing here changes
// how anyone commits.
//
// Captured once per session and remembered, so the three-minute sync loop does
// not re-shell into git for work it already described. Every failure yields no
// commits, never an error: a missing sha must not cost a session its sync.
const capturedCommits = new Map(); // sessionId → CommitRef[]
const MAX_COMMIT_SESSIONS_PER_TICK = 5;

function resetCommitCache() {
  capturedCommits.clear();
}

async function collectSessionCommits(sessions, privateIds = new Set(), { run } = {}) {
  let budget = MAX_COMMIT_SESSIONS_PER_TICK;
  for (const s of sessions || []) {
    if (budget <= 0) break;
    if (!s || !s.closure || !s.closure.committed) continue;
    if (privateIds.has(s.id)) continue;          // a private session shares nothing
    if (capturedCommits.has(s.id)) continue;     // already described
    if (!s.projectPath || !s.firstTs) continue;
    budget -= 1;
    try {
      const commits = await gitCommits(s.projectPath, {
        sinceIso: s.firstTs,
        // The session's own window, so a commit made hours later by other work
        // is not attributed to it.
        untilIso: s.lastTs || undefined,
        ...(run ? { run } : {}),
      });
      capturedCommits.set(s.id, commits);
    } catch {
      capturedCommits.set(s.id, []);             // never retried in a loop
    }
  }
  return capturedCommits;
}

/** One working tree described per tick, not one per session. */
const MAX_SHAPE_PROJECTS_PER_TICK = 5;
/** projectPath → shape, for this tick. Working trees change; nothing is cached across. */
let capturedShape = new Map();

/**
 * The SHAPE of each project's uncommitted work — counts, never content.
 *
 * The deliberate alternative to session patches (see
 * `docs/collab-session-patches-decision.md`): live overlap already says a
 * collision exists, and this says how big it is, so a reader can tell a typo fix
 * from a rewrite without a single line of source leaving the machine.
 *
 * Gated exactly like the file sets it describes — the org's `workDetail` knob —
 * because it is the same category of data: paths and numbers about work, not the
 * work itself. Private sessions are skipped, as everywhere.
 *
 * Keyed by PROJECT, not session: a working tree has one state, and several
 * sessions of the same project would otherwise each pay for the same git call.
 */
async function collectUncommittedShape(sessions, privateIds = new Set(), settings = null, { run } = {}) {
  capturedShape = new Map();
  if (!workDetail(settings)) return capturedShape;
  let budget = MAX_SHAPE_PROJECTS_PER_TICK;
  const now = Date.now();
  for (const s of sessions || []) {
    if (budget <= 0) break;
    if (!s || !s.projectPath || privateIds.has(s.id)) continue;
    // Only while the work is current: an old session's project may have been
    // dirty for weeks for reasons that have nothing to do with it.
    if (!s.lastTs || now - new Date(s.lastTs).getTime() > FILE_SET_RECENCY_MS) continue;
    const root = repoRootOf(String(s.projectPath));
    if (!root || capturedShape.has(root)) continue;
    budget -= 1;
    try {
      capturedShape.set(root, await gitUncommittedShape(root, run ? { run } : {}));
    } catch {
      capturedShape.set(root, null);       // never retried in a loop
    }
  }
  return capturedShape;
}

/**
 * The session's slice of its project's uncommitted shape.
 *
 * Narrowed to files this session already reports as edited, so a dirty file
 * elsewhere in the tree — another ticket, a local experiment — is never
 * described. Returns undefined when there is nothing to say.
 */
function shapeForSession(s, settings, shapeByRoot) {
  if (!workDetail(settings) || !s || !s.projectPath) return undefined;
  const root = repoRootOf(String(s.projectPath));
  const shape = root ? shapeByRoot.get(root) : null;
  if (!shape) return undefined;

  const norm = (p) => String(p).replace(/\\+/g, '/');
  const prefix = `${norm(root).replace(/\/+$/, '')}/`;
  const mine = new Set(
    (s.files?.edited || [])
      .map((p) => norm(p))
      .filter((p) => p.startsWith(prefix))
      .map((p) => p.slice(prefix.length)),
  );
  const files = shape.files.filter((f) => mine.has(f.path));
  if (!files.length && !shape.untracked) return undefined;
  return {
    files,
    added: files.reduce((n, f) => n + f.added, 0),
    removed: files.reduce((n, f) => n + f.removed, 0),
    untracked: shape.untracked,
    at: new Date().toISOString(),
  };
}

function buildSessionSummaries(sessions, privateIds = new Set(), records = [], inputs = [], settings = null, projectScope = null, commitsBySession = capturedCommits, shapeByRoot = capturedShape) {
  const now = Date.now();
  if (now - lastShotResetAt >= SHOT_RESEND_INTERVAL_MS) {
    lastShotResetAt = now;
    sentShots.clear();
  }
  const shared = [];
  let privateCount = 0;
  let privateCost = 0;
  const floor = historyFromMs(settings);
  // Keyed on LAST activity, not first: a session that opened weeks ago and is
  // still being worked in is current work, and dropping it would take all of that
  // recent work with it. Claude Code sessions routinely span weeks.
  const beforeFloor = (s) => {
    if (floor === null) return false;
    const t = Date.parse(s.lastTs || s.firstTs || '');
    return !Number.isNaN(t) && t < floor;
  };
  // Cost/tokens split by Claude model, rolled up across the SHARED sessions only.
  // Tier-1 safe: a model name plus numbers — the same aggregate the Analytics view
  // already computes locally. Private sessions are excluded, like everywhere else.
  const models = {};
  for (const s of sessions) {
    if (beforeFloor(s)) continue;
    if (privateIds.has(s.id)) {
      privateCount += 1;
      privateCost += s.cost;
      continue;
    }
    for (const m of Object.values(s.models || {})) {
      if (!m || !m.name) continue;
      (models[m.name] ||= { name: m.name, cost: 0, tokens: 0, requests: 0 });
      models[m.name].cost += m.cost || 0;
      models[m.name].tokens += m.tokens || 0;
      models[m.name].requests += m.requests || 0;
    }
    shared.push({
      sessionId: s.id,
      title: safeTitle(s),
      description: safeDescription(s),
      project: s.projectName || s.project,
      source: s.source, // 'code' | 'cowork' — drives the Cowork tag in the UI
      startedAt: s.firstTs,
      endedAt: s.lastTs,
      tokens: { total: s.tokens },
      costUsd: Number(s.cost.toFixed(4)),
      subTasks: s.subtasks.map((st) => ({
        summary: safeSubtaskSummary(st),
        costUsd: Number(st.cost.toFixed(4)),
      })),
      // Tier 1½ work detail — repo-relative, org-gated (see safeFileSet).
      files: safeFileSet(s, settings),
      uncommitted: shapeForSession(s, settings, shapeByRoot),
      // Landed evidence: the session ran `git commit`. A boolean fact about
      // the work, same tier as tool counts.
      committed: s.closure && s.closure.committed ? true : undefined,
      // Commit METADATA only — sha/branch/remote/time. Never a message or a
      // diff: a collaborator inspects the commit in their own clone.
      commits: (() => {
        const c = commitsBySession && commitsBySession.get(s.id);
        return c && c.length ? c : undefined;
      })(),
      // Build screenshot — a downscaled picture of the app that was BUILT
      // (capture.cjs only ever grabs a window matching the project), riding
      // the session so private exclusion and retraction cover it too.
      shot: shotToSend(s),
    });
  }
  return {
    sessions: shared,
    windows: buildWindows(records, inputs, settings),
    models: Object.values(models)
      .map((m) => ({
        name: m.name,
        cost: Number(m.cost.toFixed(4)),
        tokens: Math.round(m.tokens),
        requests: Math.round(m.requests),
      }))
      .sort((a, b) => b.cost - a.cost),
    privateSessionCount: privateCount,
    privateTotalCostUsd: Number(privateCost.toFixed(2)),
    // Retroactive privacy: ids only, never content. A session that synced before
    // it was marked private is already stored server-side, and ingest merges by
    // sessionId — absence from `sessions` will never remove it. This asks for the
    // row to be deleted. Sorted so an unchanged list keeps the same contentHash.
    // Every id rides out, even for sessions gone from disk or scoped to another
    // org's periods: an unmatched opaque id is a server-side no-op, but a dropped
    // one leaves the row up forever once the local file rotates away.
    // Project reassignment retracts the same way: ids of sessions whose project
    // the member has since assigned to another org (or to no org) ride along.
    forgetSessionIds: [...new Set([...privateIds, ...((projectScope && projectScope.forgetIds) || [])])].sort(),
    // Names this member's ingest must keep refusing for this org, so an old
    // build or a second device cannot resurrect a reassigned project. Sent as
    // the full current list — empty included — whenever project scoping ran:
    // the server REPLACES its copy, so reverting an assignment clears it there
    // too instead of refusing the project forever.
    ...(projectScope ? { excludeProjects: projectScope.excludeProjects || [] } : {}),
  };
}

// Sessions whose last activity predates the floor must not shape signals
// (closure rate, climb stage) — the floor is a contract, not a suggestion.
function aboveHistoryFrom(sessions, settings = null) {
  const floor = historyFromMs(settings);
  if (floor === null) return sessions;
  return (sessions || []).filter((s) => {
    const t = Date.parse(s.lastTs || s.firstTs || '');
    return Number.isNaN(t) || t >= floor;
  });
}

function buildCheckins(checkins, settings = null) {
  // Entries adopted FROM the server (source 'edo' — written by Edo's
  // save_checkin tool during the call) must not sync back up: the server
  // already has them, and round-tripping would re-ingest near-duplicates.
  const floor = historyFromMs(settings);
  return {
    checkins: checkins
      .filter((c) => c.source !== 'edo')
      .filter((c) => {
        if (floor === null) return true;
        const t = Date.parse(c.ts || '');
        return Number.isNaN(t) || t >= floor;
      })
      .map((c) => ({ ts: c.ts, type: c.type, text: c.text })),
  };
}

// ---- check-in calls (FULL transcript — the deliberate exception to Tier-1) ----
// The summary builders in this file are titles/summaries/spend only, never raw
// conversation — session transcripts go through their own redacted, org-gated
// pipeline. A recorded check-in call is different: it's the member's OWN daily
// standup, captured on purpose, so the manager dashboard can replay it. We ship
// the verbatim transcript plus Edo's spoken recap as the summary — this is not
// Claude Code prompt content.
function buildCheckinCalls(calls, settings = null) {
  // Same floor as check-ins: a pre-floor call transcript must not leave the
  // machine even though the server would drop it at ingest.
  const floor = historyFromMs(settings);
  return {
    calls: (calls || [])
      .filter((c) => {
        if (floor === null) return true;
        const t = Date.parse(c.ts || '');
        return Number.isNaN(t) || t >= floor;
      })
      .map((c) => ({
      id: c.id,
      ts: c.ts,
      summary: c.summary || '',
      transcript: (c.transcript || []).map((t) => ({ role: t.role, text: t.text })),
    })),
  };
}

// ---- envelope + signature ----

function makeEnvelope(payloadType, body) {
  const ident = getIdentity();
  if (!ident) throw new Error('not enrolled');
  if (!ident.orgId) throw new Error('enrolled before organization support — sign in again to re-link this device');
  const { privateKey } = ensureKeypair();
  const envelope = {
    protocol: SYNC_PROTOCOL_VERSION,
    memberId: ident.memberId,
    deviceId: ident.deviceId,
    seq: nextSeq(),
    issuedAt: new Date().toISOString(),
    payloadType,
    body,
    contentHash: contentHash(body),
  };
  // The orgId rides in the SIGNATURE only, never the wire body — the server
  // verifies against the org on its own device record (see the API's
  // signedMessage(); its envelope DTO rejects an orgId field outright).
  const signable = [envelope.memberId, ident.orgId, envelope.seq, envelope.issuedAt, envelope.contentHash].join('|');
  const signature = crypto.sign(null, Buffer.from(signable, 'utf8'), privateKey).toString('base64');
  return { envelope, header: `ed25519=${signature}` };
}

// ---- audit log ("what left my machine") ----

function audit(entry) {
  fs.appendFileSync(auditPath(), JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n');
}

function readAudit(limit = 100) {
  try {
    const lines = fs.readFileSync(auditPath(), 'utf8').trim().split('\n');
    return lines.slice(-limit).map((l) => JSON.parse(l));
  } catch { return []; }
}

// ---- transport ----

// String-concat, not `new URL(pathName, endpoint)` — the WHATWG URL
// constructor treats a leading-slash `pathName` as origin-absolute and
// silently DISCARDS the endpoint's own path (e.g. ".../api/ropeteam"),
// which would send everything to the bare origin instead.
function joinUrl(endpoint, pathName) {
  return endpoint.replace(/\/+$/, '') + pathName;
}

// The one network call, behind a seam. Under Electron this is net.fetch
// (Chromium's stack, so it honours system proxy/VPN settings). Outside Electron
// — the stdio MCP bridge — there is no net, so Node's global fetch carries it;
// the envelope, its signature and the FIFO below are identical either way, only
// the socket differs. The explicit seam stays first and is still tests-only.
let fetchImpl = null;
function setTransportForTests(fn) { fetchImpl = fn; }
function transport() {
  return fetchImpl || (net && net.fetch) || globalThis.fetch;
}

async function post(endpoint, pathName, body, headers = {}) {
  // Hard timeout: a network that silently drops packets (VPN / firewall /
  // proxy) otherwise leaves this fetch pending forever, hanging OTP sign-in
  // and the backend call-session with no error surfaced to the user.
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 20000);
  let res;
  try {
    res = await transport()(joinUrl(endpoint, pathName), {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
  } catch (e) {
    if (e && e.name === 'AbortError') {
      throw new Error(`sync ${pathName} timed out — network blocked or server unreachable. Try another network.`);
    }
    throw e;
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) {
    // Surface the server's own reason when it sent one (validation errors
    // like "A user cannot be their own manager") — a bare status code alone
    // just says something failed, not what a caller should tell the user.
    let reason = '';
    try {
      const errBody = await res.json();
      reason = (errBody && (errBody.error || errBody.message)) || '';
    } catch { /* no JSON body — fall back to the status-only message */ }
    // DeviceSignatureGuard's specific "you were removed" rejection (distinct
    // from a plain auth failure — see that guard's own comment) — clear the
    // local device identity the same way Settings' manual logout button
    // does, so the next enrollment check drops the app back to Onboarding
    // instead of leaving it stuck endlessly retrying failed syncs.
    if (reason.includes('re-enrollment required')) logout();
    throw new Error(reason ? `sync ${pathName} -> ${res.status}: ${reason}` : `sync ${pathName} -> ${res.status}`);
  }
  return res.json();
}

// ---- signed-request FIFO ----
//
// The protocol requires a STRICTLY increasing `seq` per device: the server
// rejects `seq <= lastSeq` as a replay (409, ConflictException in
// DeviceSignatureGuard). Allocation itself is safe — nextSeq() is synchronous
// and write-ahead, so two callers can never be handed the same number — but
// two signed POSTs in flight AT ONCE can still arrive out of order, and the
// lower seq is then refused as stale. Nothing retries it, and nothing should:
// a genuine replay must not be retried. One member firing several context
// reads in a row is enough to hit this.
//
// So signed sends are serialized: one in flight at a time, in the order they
// were enqueued. Callers keep their exact shape and simply wait their turn.
// Everything else still runs per request and is untouched — post()'s 20s abort
// (which also bounds how long the head of the queue can block it), the
// logout-on-"re-enrollment required" branch, and error propagation. A failure
// therefore drains the queue rather than wedging it.
//
// INVARIANT this relies on: a caller must not `await` between makeEnvelope()
// and postSigned(). Allocation is synchronous, so enqueue order equals seq
// order only while that holds — every one of the current call sites does, and
// a violation is audited below rather than left to surface as an opaque 409.
let signedChain = Promise.resolve();
let lastSentSeq = 0;

function enqueueSigned(task) {
  const result = signedChain.then(task);
  // The chain must survive a rejection, or one failed request blocks every
  // later one for the life of the process. Swallow here; `result` still
  // rejects for the actual caller.
  signedChain = result.then(() => undefined, () => undefined);
  return result;
}

async function postSigned(endpoint, pathName, envelope, header) {
  return enqueueSigned(() => {
    const seq = envelope && typeof envelope.seq === 'number' ? envelope.seq : null;
    if (seq !== null) {
      if (seq <= lastSentSeq) {
        // Only reachable if allocation ran out of order (someone awaited
        // between makeEnvelope and postSigned). The server will refuse it, so
        // record the real cause locally where it is diagnosable instead of
        // leaving a bare 409. Still sent: the server stays the authority.
        audit({ event: 'seq-out-of-order', seq, lastSentSeq, path: pathName });
      } else {
        lastSentSeq = seq;
      }
    }
    return post(endpoint, pathName, envelope, { 'x-rope-signature': header });
  });
}

// ---- enrollment ----
// Redeems a one-time token (minted server-side via POST /enroll-tokens) and
// binds this device's public key to the member it belongs to. No signature
// yet — the token itself is the bootstrap credential (see SYNC-PROTOCOL.md §2).
async function enroll({ endpoint, enrollToken, displayName, deviceInfo }) {
  if (!endpoint || !enrollToken) throw new Error('endpoint and enrollToken are required');
  const { publicKeyBase64 } = ensureKeypair();
  const result = await post(endpoint, '/enroll', {
    enrollToken,
    publicKey: publicKeyBase64,
    displayName,
    deviceInfo,
  });
  const identity = result && result.data ? result.data : result; // unwrap {success,data} envelope if present
  if (!identity || !identity.memberId || !identity.deviceId || !identity.orgId) {
    throw new Error('enroll: server response missing memberId/orgId/deviceId');
  }
  setIdentity({
    memberId: identity.memberId,
    // The tenant this device syncs into — signed into every envelope (v2).
    orgId: identity.orgId,
    deviceId: identity.deviceId,
    // Roster identity from the server — store.cjs defaults the member's
    // display name from this, so nobody has to type their own name.
    name: identity.name || '',
    email: identity.email || '',
    enrolledAt: new Date().toISOString(),
  });
  audit({ event: 'enroll', memberId: identity.memberId, orgId: identity.orgId, deviceId: identity.deviceId });
  recordOrgPeriod(identity.orgId);
  return identity;
}

// Open a check-in call the omniagent way: the backend mints the WebRTC token
// against THIS member's own agent (provisioning it on first use), so tools,
// per-member knowledge, and cross-session memory are all inherited — and the
// Napster API key never touches this machine. Signed 'query' envelope; the
// per-call instructions ride inside it (and are therefore signed too).
// Throws on failure — the caller decides whether to fall back to the legacy
// direct-connection path.
async function createCallSession({ endpoint, instructions }) {
  if (!endpoint) throw new Error('sync endpoint not configured');
  if (!getIdentity()) throw new Error('not enrolled');
  const { envelope, header } = makeEnvelope('query', instructions ? { instructions } : {});
  const res = await postSigned(endpoint, '/call-session', envelope, header);
  const data = res && res.data ? res.data : res; // unwrap {success,data}
  if (!data || !data.token) throw new Error('call-session: server returned no token');
  audit({ event: 'call-session', seq: envelope.seq, agentId: data.agentId });
  return { token: data.token, sessionId: data.sessionId || '', agentId: data.agentId || '' };
}

// Teams visible to this member (admins: all; others: their own) — backs the
// Team tab's team switcher. Signed 'query' read like the other device reads.
async function fetchMyTeams({ settings }) {
  const cfg = settings && settings.sync;
  if (!cfg || !cfg.enabled || !cfg.endpoint || !getIdentity()) return { skipped: true, teams: [] };
  const { envelope, header } = makeEnvelope('query', {});
  const res = await postSigned(cfg.endpoint, '/my-teams', envelope, header);
  const data = res && res.data ? res.data : res;
  return { teams: Array.isArray(data && data.teams) ? data.teams : [] };
}

// Orgs this member can enter — backs the top bar's org switcher. The server
// resolves the device to its user and lists active memberships, stamping
// `current` on the org this device is bound to, so the client never matches
// the active org by display name.
async function fetchMyOrgs({ settings }) {
  const cfg = settings && settings.sync;
  // Not gated on `enabled` like the team-data reads: the org list is the
  // member's OWN membership, not anyone's work, and switchOrg already runs with
  // sharing off — so pausing sharing must not strip the ability to see or change
  // which org this device is bound to.
  if (!cfg || !cfg.endpoint || !getIdentity()) return { skipped: true, orgs: [] };
  const { envelope, header } = makeEnvelope('query', {});
  const res = await postSigned(cfg.endpoint, '/my-orgs', envelope, header);
  const data = res && res.data ? res.data : res;
  return { orgs: Array.isArray(data && data.orgs) ? data.orgs : [] };
}

// Re-bind this device to another org the member belongs to. The signed
// envelope proves device possession to the CURRENT org; the server verifies
// the target membership and copies the device row (same key, same deviceId)
// into that org's partition, so from the next envelope on this device signs
// with the new orgId. The send-once bookkeeping the loop keeps is all reset,
// or the new org would inherit the old org's "already sent" state and get no
// trail backfill, screenshots or signals for hours.
let switching = false;
// Bumped with every switch. One-shot senders that stamp throttle bookkeeping
// after their await (profile push) capture it at entry and refuse to stamp when
// it moved — a stamp from a pass that straddled the swap would overwrite the
// fresh org's reset state with the old org's.
let syncEpoch = 0;

async function switchOrg({ settings, orgId }) {
  const cfg = settings && settings.sync;
  const ident = getIdentity();
  if (!cfg || !cfg.endpoint || !ident) throw new Error('not enrolled');
  if (!orgId || typeof orgId !== 'string') throw new Error('orgId is required');
  if (orgId === ident.orgId) return { ...ident, unchanged: true };
  // Refuse new passes first, then let the running one drain — it stops at its
  // next payload boundary once `switching` is up. Each payload signs whatever
  // identity is on disk when its envelope is built, so a swap under a live
  // pass would sign the tail of the old org's data into the new one. If the
  // pass somehow outlives the wait, fail CLOSED and keep the old binding.
  switching = true;
  try {
    for (let waited = 0; syncInFlight && waited < 30000; waited += 150) {
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    if (syncInFlight) throw new Error('a sync pass is still running — try again in a moment');
    const { envelope, header } = makeEnvelope('query', { orgId });
    const res = await postSigned(cfg.endpoint, '/switch-org', envelope, header);
    const identity = res && res.data ? res.data : res;
    if (!identity || !identity.memberId || !identity.deviceId || !identity.orgId) {
      throw new Error('switch-org: server response missing memberId/orgId/deviceId');
    }
    // Full replace, like enroll — carrying name/retiredName across orgs would
    // replay one org's rename into the other on the next drift check.
    setIdentity({
      memberId: identity.memberId,
      orgId: identity.orgId,
      deviceId: identity.deviceId,
      name: identity.name || '',
      email: identity.email || '',
      enrolledAt: new Date().toISOString(),
    });
    syncEpoch += 1;
    lastHeartbeatAt = 0;
    lastBatchAt = 0;
    lastSignalsJson = null;
    lastFullTrailAt = 0;
    sentShots.clear();
    lastShotResetAt = 0;
    lastNamePushAt = 0;
    // From this moment local activity belongs to the new org — the journal
    // boundary is what keeps each org's view to its own periods. Never throws:
    // the in-memory journal wins even when the disk write fails.
    recordOrgPeriod(identity.orgId);
    // The identity is swapped — from here on this call MUST report success, or
    // the renderer keeps rendering the old org while every envelope already
    // signs the new one. The audit line is a nicety, never a veto.
    try {
      audit({ event: 'switch-org', fromOrgId: ident.orgId, orgId: identity.orgId, memberId: identity.memberId, deviceId: identity.deviceId });
    } catch { /* audit is best-effort */ }
    return identity;
  } finally {
    switching = false;
  }
}

// Roster with roles for the People view. Read-only; staff devices only.
async function fetchMembersList({ settings }) {
  const cfg = settings && settings.sync;
  if (!cfg || !cfg.enabled || !cfg.endpoint || !getIdentity()) return { skipped: true, members: [] };
  const { envelope, header } = makeEnvelope('query', {});
  const res = await postSigned(cfg.endpoint, '/members-list', envelope, header);
  const data = res && res.data ? res.data : res;
  return { members: Array.isArray(data && data.members) ? data.members : [] };
}

/**
 * The assignable org roster (active + invited) for the collaborator INVITE
 * picker — device twin of the web's GET /users (listAssignable). Unlike
 * fetchMembersList, which the server scopes to teammates for a non-staff caller,
 * this returns the full org roster to any member, so a plain-member project
 * founder can invite anyone the web lets them. The invite WRITE is still
 * server-authorized founder/staff.
 */
async function fetchAssignableMembers({ settings }) {
  const cfg = settings && settings.sync;
  if (!cfg || !cfg.enabled || !cfg.endpoint || !getIdentity()) return { skipped: true, members: [] };
  const { envelope, header } = makeEnvelope('query', {});
  const res = await postSigned(cfg.endpoint, '/members-assignable-device', envelope, header);
  const data = res && res.data ? res.data : res;
  return { members: Array.isArray(data && data.members) ? data.members : [] };
}

/**
 * Union the locally-scanned projects with the projects the server says this
 * member may READ (via a grant, founder, or staff). A project someone was
 * invited to and accepted — but has never worked on locally — has no disk
 * sessions, so without this it would never appear in the desktop Projects list.
 * Pure and synchronous: the caller fetches both halves and hands them in.
 *
 * @param {Array<{name:string, sessions:number, lastTs:string}>} local  disk-scanned rows
 * @param {Array<{key:string, name:string, lastActiveAt?:string, via?:string, accessStatus?:string}>} mine  server "readable" tier (doc.listProjectsFor -> mine)
 * @returns {Array} local rows unchanged, plus one row per readable server-only project
 */
function mergeReadableProjects(local, mine) {
  const rows = Array.isArray(local) ? local.map((r) => ({ ...r })) : [];
  const seen = new Set(rows.map((r) => String(r.name || '').toLowerCase()));
  for (const m of Array.isArray(mine) ? mine : []) {
    const name = String((m && m.name) || '').trim();
    const key = String((m && m.key) || '').trim();
    if (!name && !key) continue;
    // Already listed from disk (by display name or canonical key) — the local
    // row stays the source of truth; it carries the real session count.
    if (seen.has(name.toLowerCase()) || (key && seen.has(key.toLowerCase()))) continue;
    seen.add(name.toLowerCase());
    rows.push({
      name: name || key,
      sessions: 0,
      lastTs: (m && m.lastActiveAt) || '',
      // Flags the renderer uses to show Docs/People for a project with no local
      // work of its own, and to hide the sync-routing control that would be
      // meaningless there.
      readable: true,
      canonicalKey: key || name,
    });
  }
  return rows;
}

// POST /set-manager — the Overview tab's device-signed door to the same write
// the web makes via PATCH /users/:id/manager. Admin-only server-side; throws
// on rejection (self-assignment, cycle, not-admin) so the caller can surface
// the server's exact reason, same as the web does.
async function setManagerForDevice({ endpoint, targetUserId, managerId }) {
  if (!endpoint) throw new Error('sync endpoint not configured');
  if (!getIdentity()) throw new Error('not enrolled');
  const { envelope, header } = makeEnvelope('query', { targetUserId, managerId });
  const res = await postSigned(endpoint, '/set-manager', envelope, header);
  const data = res && res.data ? res.data : res;
  audit({ event: 'set-manager', seq: envelope.seq, targetUserId, managerId });
  return data;
}

// Manager/admin writes (roles, remove, team CRUD) — one door, op-keyed.
async function adminOpForDevice({ endpoint, ...op }) {
  if (!endpoint) throw new Error('sync endpoint not configured');
  if (!getIdentity()) throw new Error('not enrolled');
  const { envelope, header } = makeEnvelope('query', op);
  const res = await postSigned(endpoint, '/admin-op', envelope, header);
  const data = res && res.data ? res.data : res;
  audit({ event: 'admin-op', seq: envelope.seq, op: op.op });
  return data;
}

// Push the member's own project→org routing so the web reflects it — one
// setting both clients edit. Scoped server-side to this device's org, so `rule`
// is the org-relative 'sync'|'off'|'follow', never an orgId (the caller
// translates its local pin). Best-effort: the local map enforces immediately,
// this only keeps the web in step.
async function setProjectSyncForDevice({ endpoint, project, rule }) {
  if (!endpoint) throw new Error('sync endpoint not configured');
  if (!getIdentity()) throw new Error('not enrolled');
  const { envelope, header } = makeEnvelope('query', { project, rule });
  const res = await postSigned(endpoint, '/me/project-sync', envelope, header);
  const data = res && res.data ? res.data : res;
  audit({ event: 'project-sync', seq: envelope.seq });
  return data;
}

// The member's own recent check-ins as the SERVER sees them — how the desktop
// confirms Edo's save_checkin tool landed after a call, before falling back to
// parsing the spoken recap locally.
async function fetchMyCheckins({ endpoint }) {
  if (!endpoint) throw new Error('sync endpoint not configured');
  if (!getIdentity()) throw new Error('not enrolled');
  const { envelope, header } = makeEnvelope('query', {});
  const res = await postSigned(endpoint, '/my-checkins', envelope, header);
  const data = res && res.data ? res.data : res; // unwrap {success,data}
  return Array.isArray(data && data.checkins) ? data.checkins : [];
}

// Pull the shared companion config (Napster key / companion / voice) from the
// backend using a signed 'query' envelope — so members get the keys centrally
// instead of pasting their own. Requires enrollment (the signature proves the
// device). Returns null when not enrolled / unconfigured / on any error.
async function fetchCompanionConfig({ endpoint } = {}) {
  if (!endpoint || !getIdentity()) return null;
  try {
    const { envelope, header } = makeEnvelope('query', {});
    const res = await postSigned(endpoint, '/companion-config', envelope, header);
    return res && res.data ? res.data : res;
  } catch {
    return null;
  }
}

// ---- OTP self-enrollment (email login → mint token → redeem, one flow) ----
// The user never sees an enrollment token: they log in with the email+OTP the
// API already supports, we mint a one-time token against their own account
// (self-service) and redeem it immediately. The JWT lives only inside this
// function call and is discarded — the device signature is the long-term
// credential, not the login session.

// The ropeteam endpoint is ".../api/ropeteam"; auth lives beside it at ".../api/auth".
function apiBase(endpoint) {
  return endpoint.replace(/\/+$/, '').replace(/\/ropeteam$/, '');
}

async function requestOtp({ endpoint, email }) {
  if (!endpoint) throw new Error('sync endpoint not configured');
  if (!email) throw new Error('email is required');
  // /auth/signup, not /auth/request-otp: request-otp 200s for unknown emails
  // WITHOUT sending a code (anti-enumeration), which would advance Onboarding
  // to OTP boxes for a code that never arrives. signup sends one either way,
  // creating the account first when signup is open. Same response shape.
  const res = await post(apiBase(endpoint), '/auth/signup', { email });
  return res && res.data ? res.data : res;
}

async function enrollWithOtp({ endpoint, email, otp, displayName, deviceInfo }) {
  if (!endpoint) throw new Error('sync endpoint not configured');
  if (!email || !otp) throw new Error('email and OTP are required');
  const base = apiBase(endpoint);

  const verifyRes = await post(base, '/auth/verify-otp', { email, otp });
  const auth = verifyRes && verifyRes.data ? verifyRes.data : verifyRes;
  if (!auth || !auth.accessToken) throw new Error('Login failed — no access token returned');

  // verify-otp hands back an IDENTITY token, which can't mint enroll tokens —
  // switch into an org first to get the ORG token that can.
  const memberships = Array.isArray(auth.memberships) ? auth.memberships : [];
  if (memberships.length === 0) {
    throw new Error("Your email isn't in any Ropeteam organization yet — ask your admin to add you");
  }
  const org = memberships[0]; // first org — the top bar's switcher re-binds to any other
  console.log(`[sync] enrolling into org "${org.name}"`);
  const switchRes = await post(
    base,
    '/auth/switch-org',
    { orgId: org.orgId },
    { authorization: `Bearer ${auth.accessToken}` },
  );
  const session = switchRes && switchRes.data ? switchRes.data : switchRes;
  if (!session || !session.accessToken) throw new Error('Could not enter the organization');

  const mintRes = await post(
    base,
    '/ropeteam/enroll-tokens',
    {},
    { authorization: `Bearer ${session.accessToken}` },
  );
  const mint = mintRes && mintRes.data ? mintRes.data : mintRes;
  if (!mint || !mint.token) throw new Error('Could not mint an enrollment token');

  return enroll({ endpoint, enrollToken: mint.token, displayName, deviceInfo });
}

/** Enrollment + endpoint status, for the Settings UI. */
function getStatus() {
  const ident = getIdentity();
  // A pre-v2 identity has no orgId, so it can't sign the org-scoped envelope.
  // Report it as not enrolled — the app drops to Onboarding and one fresh
  // sign-in re-links the device, instead of every sync 401ing forever.
  if (ident && !ident.orgId) {
    return {
      enrolled: false,
      needsReenroll: true,
      message: 'This device was enrolled before organization support — sign in again to re-link it.',
    };
  }
  return {
    enrolled: !!ident,
    memberId: ident && ident.memberId,
    deviceId: ident && ident.deviceId,
    // The renderer needs the org to build project thread keys (chat rooms,
    // project docs) — additive, nothing existing reads it.
    orgId: ident && ident.orgId,
  };
}

// Un-enroll THIS device locally. The device keeps its signing keypair (a
// fresh enroll mints a brand-new server-side deviceId regardless — see
// ropeteam.service.ts), so nothing is lost by reusing it; only the
// member/device binding in sync-identity.json is cleared. The old device
// record itself keeps existing server-side until an admin revokes it from
// the Device Enrollment page (this is a local sign-out, not a remote wipe).
function logout() {
  const ident = getIdentity();
  if (!ident) return { ok: true, wasEnrolled: false };
  // Close the attribution period BEFORE the identity goes away — a first-ever
  // journal write here still needs the identity to seed history to its
  // rightful org. A logged-out gap belongs to nobody, and a later re-enroll
  // (possibly into another org) must not inherit it.
  recordOrgPeriod(null);
  try { fs.unlinkSync(identPath()); } catch { /* already gone */ }
  audit({ event: 'logout', memberId: ident.memberId, deviceId: ident.deviceId });
  return { ok: true, wasEnrolled: true };
}

// ---- heartbeat (live status + trail) ----
// Newest sitting with recent activity, if any — mirrors titler.cjs's own
// "live" window so the two stay in sync about what counts as "right now".
const LIVE_WINDOW_MS = 10 * 60 * 1000;

// ---- hourly activity trail (rebuilt every send) ----
// The desktop has the member's FULL local history, so instead of the trail
// only accumulating from enrollment forward, we rebuild an hourly-bucketed
// token series on every heartbeat and the server replaces the snapshot trail
// wholesale (idempotent — powers the per-day graph on the Team view).
//
// Window: `sync.historyFrom` in the team config IS the team-wide start date —
// every member syncs all activity from that same day, so everyone's graph
// begins together and nothing earlier ever leaves any machine. When it's
// unset, fall back to a rolling last-TRAIL_DAYS window.
const TRAIL_DAYS = 7;
const MAX_TRAIL_POINTS_SENT = 2000; // hourly → ~83 days of nonstop activity

// `inputs` (human typed prompts) rides the SAME hourly grid as `records`, so
// a bucket's word count lines up with the tokens/cost it produced — same
// idea as the Analytics view's own `aggregate()`, just bucketed by the hour
// instead of by the selected window's granularity.
function buildHourlyTrail(records, inputs, settings) {
  let fromMs = Date.now() - TRAIL_DAYS * 24 * 3600e3;
  const hf = settings && settings.sync && settings.sync.historyFrom;
  if (hf && !Number.isNaN(Date.parse(hf))) fromMs = new Date(hf).getTime();
  const buckets = new Map(); // hourStartMs -> { tok, cost, words }
  // Floor to the LOCAL hour, not epoch/UTC hours — in half-hour timezones
  // (IST is UTC+5:30) UTC-hour buckets straddle local days, which mislabeled
  // the first half-hour after midnight as the previous day on the graph.
  const hourOf = (iso) => {
    const d = new Date(iso);
    d.setMinutes(0, 0, 0);
    return d.getTime();
  };
  const bucket = (h) => {
    if (!buckets.has(h)) buckets.set(h, { tok: 0, cost: 0, words: 0 });
    return buckets.get(h);
  };
  for (const r of records || []) {
    if (!r.timestamp) continue;
    const t = new Date(r.timestamp).getTime();
    if (Number.isNaN(t) || t < fromMs) continue;
    const b = bucket(hourOf(r.timestamp));
    b.tok += r.totalTokens || 0;
    b.cost += r.cost || 0;
  }
  for (const inp of inputs || []) {
    if (!inp.timestamp) continue;
    const t = new Date(inp.timestamp).getTime();
    if (Number.isNaN(t) || t < fromMs) continue;
    bucket(hourOf(inp.timestamp)).words += inp.words || 0;
  }
  return [...buckets.entries()]
    .sort((a, b) => a[0] - b[0])
    .slice(-MAX_TRAIL_POINTS_SENT)
    .map(([h, b]) => ({
      t: new Date(h).toISOString(),
      tok: Math.round(b.tok),
      cost: Number(b.cost.toFixed(4)),
      words: Math.round(b.words),
    }));
}

// ---- daily activity trail (long-range chart data) ----
// The hourly trail above caps at MAX_TRAIL_POINTS_SENT (~83 days) — plenty
// for Today/Week/Month/Quarter, but a "Year"/"All Time" chart built from it
// would silently only show the last ~83 days while labeled otherwise. This
// daily-bucketed series exists purely to cover those long ranges honestly:
// 2000 daily points is ~5.5 years, and daily buckets are cheap enough that
// there's no need for the hourly trail's full/incremental split — always
// send the complete series (the server always REPLACEs its stored copy).
const MAX_DAILY_TRAIL_POINTS_SENT = 2000;

function buildDailyTrail(records, inputs, settings) {
  let fromMs = 0; // full local history by default — that's the whole point
  const hf = settings && settings.sync && settings.sync.historyFrom;
  if (hf && !Number.isNaN(Date.parse(hf))) fromMs = new Date(hf).getTime();
  const buckets = new Map(); // dayStartMs (LOCAL) -> { tok, cost, words }
  const dayOf = (iso) => {
    const d = new Date(iso);
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  };
  const bucket = (d) => {
    if (!buckets.has(d)) buckets.set(d, { tok: 0, cost: 0, words: 0 });
    return buckets.get(d);
  };
  for (const r of records || []) {
    if (!r.timestamp) continue;
    const t = new Date(r.timestamp).getTime();
    if (Number.isNaN(t) || t < fromMs) continue;
    const b = bucket(dayOf(r.timestamp));
    b.tok += r.totalTokens || 0;
    b.cost += r.cost || 0;
  }
  for (const inp of inputs || []) {
    if (!inp.timestamp) continue;
    const t = new Date(inp.timestamp).getTime();
    if (Number.isNaN(t) || t < fromMs) continue;
    bucket(dayOf(inp.timestamp)).words += inp.words || 0;
  }
  return [...buckets.entries()]
    .sort((a, b) => a[0] - b[0])
    .slice(-MAX_DAILY_TRAIL_POINTS_SENT)
    .map(([d, b]) => ({
      t: new Date(d).toISOString(),
      tok: Math.round(b.tok),
      cost: Number(b.cost.toFixed(4)),
      words: Math.round(b.words),
    }));
}

// Full-then-incremental: the complete since-historyFrom series only needs to
// go up once per app run (plus a 6h self-heal); after that each heartbeat
// carries just the last 48h of buckets and the server merges them by hour —
// so steady-state traffic stays tiny no matter how far back historyFrom is.
const FULL_TRAIL_INTERVAL_MS = 6 * 3600e3;
const INCREMENTAL_TRAIL_MS = 48 * 3600e3;
let lastFullTrailAt = 0;

function heartbeatWithTrail(sessions, records, inputs, settings, { forceFull = false, storyGen = null, reportGen = null, docGen = null } = {}) {
  const now = Date.now();
  const body = { ...buildHeartbeat(sessions, privateIdsFrom(settings)) };
  // Generator health (binary found? last outcome?) — tiny, for manager diagnostics.
  if (storyGen) body.storyGen = storyGen;
  if (reportGen) body.reportGen = reportGen;
  if (docGen) body.docGen = docGen;
  // The zone this machine's days are measured in — the server keys the
  // member's report windows to it (adopted with a sticky rule server-side,
  // so a laptop passing through an airport changes nothing).
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (zone) body.timezone = zone;
  } catch { /* no zone info — the org timezone stands in server-side */ }
  const series = buildHourlyTrail(records, inputs, settings);
  const isFull = forceFull || now - lastFullTrailAt >= FULL_TRAIL_INTERVAL_MS;
  if (isFull) {
    body.trail = series;
    body.trailFull = true; // server REPLACES (authoritative correction)
    // Same cadence as the hourly trail's own full refresh — the daily series
    // doesn't meaningfully change faster than that anyway.
    body.dailyTrail = buildDailyTrail(records, inputs, settings);
    lastFullTrailAt = now;
  } else {
    const cutoff = now - INCREMENTAL_TRAIL_MS;
    body.trail = series.filter((p) => new Date(p.t).getTime() >= cutoff); // server MERGES
  }
  return body;
}

function buildHeartbeat(sessions, privateIds = new Set()) {
  let best = null;
  for (const s of sessions) {
    if ((s.agentKind || 'main') !== 'main') continue;
    // The live block carries a title, a project and a session id, and it goes up
    // every ~45s — marking the session you are sitting in private has to stop it.
    if (privateIds.has(s.id)) continue;
    const si = (s.sittings || [])[0];
    if (!si || !si.endTs) continue;
    if (Date.now() - new Date(si.endTs).getTime() > LIVE_WINDOW_MS) continue;
    if (!best || (si.endTs > best.si.endTs)) best = { s, si };
  }
  if (!best) return {};
  const { s, si } = best;
  return {
    live: {
      project: s.projectName || s.project,
      sessionId: s.id,
      // Narration or nothing — never the session title. The card reads this
      // first, so echoing the title flipped the headline off its AI summary
      // every time a new prompt landed, before the narration was generated.
      text: si.liveSummary || '',
      startTs: si.startTs,
      endTs: si.endTs,
      tokens: si.tokens,
      cost: Number((si.cost || 0).toFixed(4)),
    },
    tokensSinceLast: si.tokens || 0,
  };
}

// ---- one-shot sends (used by the throttled loop below, and directly for tests) ----


// Tier 2, ordered after session_summaries so the server can refuse turns for
// any session its snapshot does not hold (private, excluded, forgotten,
// below the floor). A successful POST is what advances the cursor.
async function sendTranscripts(cfg, sessions, privateIds, settings, results) {
  let body;
  try {
    body = transcript.buildTranscriptBatch(sessions, privateIds, settings);
  } catch (e) {
    audit({ payloadType: 'session_transcripts', error: String((e && e.message) || e) });
    return;
  }
  if (!body) return;
  const wire = {
    consentAt: body.consentAt,
    sessions: body.sessions.map(({ _stat, ...s }) => s),
  };
  const res = await sendPayload(cfg.endpoint, 'session_transcripts', wire);
  results.push(res);
  const stored = res && res.receipt && Array.isArray(res.receipt.transcriptSessions)
    ? res.receipt.transcriptSessions
    : [];
  transcript.commitTranscriptBatch(body, stored);
}

async function sendPayload(endpoint, payloadType, body) {
  const { envelope, header } = makeEnvelope(payloadType, body);
  const receipt = await postSigned(endpoint, '/sync', envelope, header);
  audit({ seq: envelope.seq, payloadType, contentHash: envelope.contentHash, receipt: receipt && receipt.signature });
  return { type: payloadType, seq: envelope.seq, receipt };
}

// ---- signed reads (Team tab) ----
// Same envelope/signature the ingestion calls use — payloadType 'query', body
// ignored server-side — hitting a different path instead of /sync. No new
// auth mechanism: the device's own signature IS the login.

async function querySigned(endpoint, pathName) {
  const { envelope, header } = makeEnvelope('query', {});
  const result = await postSigned(endpoint, pathName, envelope, header);
  return result && result.data !== undefined ? result.data : result;
}

/**
 * `{ isManager }` for the current device's account — gates the Team tab, and
 * the one place the device re-learns who it is.
 *
 * Identity used to be captured once, in the enroll response, and kept forever.
 * A device enrolled before the server sent an email — or one whose enroll-time
 * lookup quietly failed — held a blank email permanently, and everything gated
 * on "who am I" misbehaved with no way to notice. The server now returns it on
 * every role check, so a stale file heals itself on the next tick.
 */
async function fetchMyRole({ settings }) {
  const cfg = settings && settings.sync;
  const ident = getIdentity();
  if (!cfg || !cfg.enabled || !cfg.endpoint || !ident) {
    return { skipped: 'sync disabled or not enrolled', isManager: false, isAdmin: false };
  }
  const res = await querySigned(cfg.endpoint, '/me/role');
  try {
    // Re-read after the await: an org switch may have swapped the identity
    // while this read was in flight, and healing from the pre-switch snapshot
    // would write the old org's binding back — silently reverting the switch.
    const current = getIdentity();
    if (!current || current.orgId !== ident.orgId || current.memberId !== ident.memberId) return res;
    if (res && res.email && res.email !== current.email) {
      setIdentity({ ...current, email: res.email, name: res.name || current.name || '' });
    } else if (res && String(res.name || '').trim() && res.name !== current.name) {
      // A rename made on the web only ever lands here — the server's name is
      // canonical, so adopt it, and retire the locally-typed value so the
      // drift loop can't push the old name back over the rename.
      const typed = String((cfg && cfg.typedName) || '').trim().slice(0, NAME_MAX_LENGTH).trim();
      setIdentity({ ...current, name: res.name, retiredName: typed || current.retiredName });
    }
  } catch { /* identity refresh is best-effort — never break the role read */ }
  return res;
}

/** Full team snapshot — only resolves if the account is an admin (server-checked). */
async function fetchTeamSnapshot({ settings }) {
  const cfg = settings && settings.sync;
  if (!cfg || !cfg.enabled || !cfg.endpoint || !getIdentity()) {
    return { skipped: 'sync disabled or not enrolled' };
  }
  return querySigned(cfg.endpoint, '/team-snapshot');
}

// One member's snapshot, for the analytics drill-down. The team read strips
// every session's screenshot to keep a whole-roster payload small, so the
// report and story had no images to join to — this read keeps them, presigned.
// Same admin/manager/self scope as the web's member page, enforced server-side.
async function fetchMemberSnapshot({ settings, memberId }) {
  const cfg = settings && settings.sync;
  if (!cfg || !cfg.enabled || !cfg.endpoint || !getIdentity()) {
    return { skipped: 'sync disabled or not enrolled' };
  }
  const { envelope, header } = makeEnvelope('query', memberId ? { memberId } : {});
  const res = await postSigned(cfg.endpoint, '/member-snapshot', envelope, header);
  return res && res.data !== undefined ? res.data : res;
}

// Individual Progress Story for one member over a time window. Same signed
// 'query' envelope as the other Team-tab reads, but the target member + window
// ride in the (signed) body — the server assembles the evidence and runs the
// LLM (its key never touches this machine) and returns only the narrative.
// Server enforces the same admin/manager/self scope as the member drill-down.
async function fetchMemberStory({ settings, memberId, from, to, window, refresh }) {
  const cfg = settings && settings.sync;
  if (!cfg || !cfg.enabled || !cfg.endpoint || !getIdentity()) {
    return { error: 'sync disabled or not enrolled' };
  }
  const body = {};
  if (memberId) body.memberId = memberId;
  if (from) body.from = from;
  if (to) body.to = to;
  if (window) body.window = window;
  if (refresh) body.refresh = true;
  const { envelope, header } = makeEnvelope('query', body);
  const res = await postSigned(cfg.endpoint, '/story-for-device', envelope, header);
  return res && res.data !== undefined ? res.data : res;
}

// ---- on-device progress story (generated on the member's OWN Claude) ----
// Two signed 'query' calls that let a member's story be generated locally on
// their own Claude Code CLI (their subscription — no shared key) instead of
// server-side: (1) fetch the EXACT prompt the server assembled (same format as
// the server path) plus a verdict (ok | up_to_date | insufficient); (2) push
// the narrative the local Claude produced back for caching. A device may only
// touch its OWN member's story (the server ignores any target memberId and uses
// the calling device's member).
async function fetchStoryEvidence({ settings, from, to, window } = {}) {
  const cfg = settings && settings.sync;
  if (!cfg || !cfg.enabled || !cfg.endpoint || !getIdentity()) {
    return { status: 'skipped', reason: 'sync disabled or not enrolled' };
  }
  const body = {};
  if (from) body.from = from;
  if (to) body.to = to;
  if (window) body.window = window;
  const { envelope, header } = makeEnvelope('query', body);
  const res = await postSigned(cfg.endpoint, '/story-evidence', envelope, header);
  return res && res.data !== undefined ? res.data : res;
}

// Manager read path: the CACHED story a member's own device generated + pushed
// (null if none yet). No generation, no shared key. Signed 'query' like the
// other Team-tab reads.
async function fetchMemberStoryCached({ settings, memberId, from } = {}) {
  const cfg = settings && settings.sync;
  if (!cfg || !cfg.enabled || !cfg.endpoint || !getIdentity()) {
    return { error: 'sync disabled or not enrolled' };
  }
  const body = {};
  if (memberId) body.memberId = memberId;
  if (from) body.from = from;
  const { envelope, header } = makeEnvelope('query', body);
  const res = await postSigned(cfg.endpoint, '/story-cached', envelope, header);
  return res && res.data !== undefined ? res.data : res;
}

async function pushStory({ settings, from, to, window, narrative, counts, model } = {}) {
  const cfg = settings && settings.sync;
  if (!cfg || !cfg.enabled || !cfg.endpoint || !getIdentity()) {
    return { skipped: 'sync disabled or not enrolled' };
  }
  const body = { narrative: narrative || '' };
  if (from) body.from = from;
  if (to) body.to = to;
  if (window) body.window = window;
  if (counts) body.counts = counts;
  if (model) body.model = model;
  const { envelope, header } = makeEnvelope('query', body);
  const res = await postSigned(cfg.endpoint, '/story-push', envelope, header);
  audit({ event: 'story-push', seq: envelope.seq, window: window || '', chars: (narrative || '').length });
  return res && res.data !== undefined ? res.data : res;
}

// ---- project docs (PRD + decision log, generated on-device) ----
// Same two-step shape as stories. The server picks WHICH (project, kind) needs
// work on a bare call; an explicit projectKey/kind/force is the manual Refresh.
async function fetchDocEvidence({ settings, projectKey, kind, force } = {}) {
  const cfg = settings && settings.sync;
  if (!cfg || !cfg.enabled || !cfg.endpoint || !getIdentity()) {
    return { status: 'skipped', reason: 'sync disabled or not enrolled' };
  }
  const body = {};
  if (projectKey) body.projectKey = projectKey;
  if (kind) body.kind = kind;
  if (force) body.force = true;
  const { envelope, header } = makeEnvelope('query', body);
  const res = await postSigned(cfg.endpoint, '/doc-evidence', envelope, header);
  return res && res.data !== undefined ? res.data : res;
}

async function pushDoc({ settings, projectKey, kind, doc, model } = {}) {
  const cfg = settings && settings.sync;
  if (!cfg || !cfg.enabled || !cfg.endpoint || !getIdentity()) {
    return { skipped: 'sync disabled or not enrolled' };
  }
  const body = { projectKey: projectKey || '', kind: kind || 'prd', doc: doc || {} };
  if (model) body.model = model;
  const { envelope, header } = makeEnvelope('query', body);
  const res = await postSigned(cfg.endpoint, '/doc-push', envelope, header);
  audit({ event: 'doc-push', seq: envelope.seq, project: projectKey || '', kind: kind || '' });
  return res && res.data !== undefined ? res.data : res;
}

async function fetchProjectDocs({ settings, projectKey } = {}) {
  const cfg = settings && settings.sync;
  if (!cfg || !cfg.enabled || !cfg.endpoint || !getIdentity()) {
    return { error: 'sync disabled or not enrolled' };
  }
  const body = { projectKey: projectKey || '' };
  const { envelope, header } = makeEnvelope('query', body);
  const res = await postSigned(cfg.endpoint, '/doc-cached', envelope, header);
  return res && res.data !== undefined ? res.data : res;
}

async function projectAccessList({ settings, projectKey } = {}) {
  const cfg = settings && settings.sync;
  if (!cfg || !cfg.enabled || !cfg.endpoint || !getIdentity()) {
    return { error: 'sync disabled or not enrolled' };
  }
  const { envelope, header } = makeEnvelope('query', { projectKey: projectKey || '' });
  const res = await postSigned(cfg.endpoint, '/project-access-list-device', envelope, header);
  return res && res.data !== undefined ? res.data : res;
}

async function projectCommits({ settings, projectKey } = {}) {
  const cfg = settings && settings.sync;
  if (!cfg || !cfg.enabled || !cfg.endpoint || !getIdentity()) {
    return { error: 'sync disabled or not enrolled' };
  }
  const { envelope, header } = makeEnvelope('query', { projectKey: projectKey || '' });
  const res = await postSigned(cfg.endpoint, '/project-commits-device', envelope, header);
  return res && res.data !== undefined ? res.data : res;
}

async function myOverlaps({ settings, projectKey, windowHours } = {}) {
  const cfg = settings && settings.sync;
  if (!cfg || !cfg.enabled || !cfg.endpoint || !getIdentity()) {
    return { error: 'sync disabled or not enrolled' };
  }
  const body = { projectKey: projectKey || '' };
  if (typeof windowHours === 'number') body.windowHours = windowHours;
  const { envelope, header } = makeEnvelope('query', body);
  const res = await postSigned(cfg.endpoint, '/overlaps-device', envelope, header);
  return res && res.data !== undefined ? res.data : res;
}

/**
 * Which projects this device's member may read, plus which they may ask about.
 *
 * Takes no arguments beyond settings on purpose: the acting member is the one
 * this device is enrolled as, proved by the envelope signature. There is no
 * memberId to pass and therefore none to forge.
 */
async function projectList({ settings } = {}) {
  const cfg = settings && settings.sync;
  if (!cfg || !cfg.enabled || !cfg.endpoint || !getIdentity()) {
    return { error: 'sync disabled or not enrolled' };
  }
  const { envelope, header } = makeEnvelope('query', {});
  const res = await postSigned(cfg.endpoint, '/projects-visible-device', envelope, header);
  return res && res.data !== undefined ? res.data : res;
}

/** Ask a discoverable project for access. The requester is this device's member. */
async function requestProjectAccess({ settings, projectKey, note } = {}) {
  const cfg = settings && settings.sync;
  if (!cfg || !cfg.enabled || !cfg.endpoint || !getIdentity()) {
    return { error: 'sync disabled or not enrolled' };
  }
  const body = { projectKey: projectKey || '' };
  if (note) body.note = String(note).slice(0, 280);
  const { envelope, header } = makeEnvelope('query', body);
  const res = await postSigned(cfg.endpoint, '/project-access-request-device', envelope, header);
  return res && res.data !== undefined ? res.data : res;
}

/** The change picture: recent commits + per-member in-flight counts. */
async function projectChanges({ settings, projectKey } = {}) {
  const cfg = settings && settings.sync;
  if (!cfg || !cfg.enabled || !cfg.endpoint || !getIdentity()) {
    return { error: 'sync disabled or not enrolled' };
  }
  const { envelope, header } = makeEnvelope('query', { projectKey: projectKey || '' });
  const res = await postSigned(cfg.endpoint, '/project-changes-device', envelope, header);
  return res && res.data !== undefined ? res.data : res;
}

/** Who worked on a feature / what one member worked on — graded server-side. */
async function workAttribution({ settings, projectKey, feature, member } = {}) {
  const cfg = settings && settings.sync;
  if (!cfg || !cfg.enabled || !cfg.endpoint || !getIdentity()) {
    return { error: 'sync disabled or not enrolled' };
  }
  const body = { projectKey: projectKey || '' };
  if (feature) body.feature = String(feature).slice(0, 200);
  if (member) body.member = String(member).slice(0, 120);
  const { envelope, header } = makeEnvelope('query', body);
  const res = await postSigned(cfg.endpoint, '/work-attribution-device', envelope, header);
  return res && res.data !== undefined ? res.data : res;
}

/** Approve or decline someone's access request, as this device's member. */
async function decideProjectAccess({ settings, projectKey, memberId, approve } = {}) {
  const cfg = settings && settings.sync;
  if (!cfg || !cfg.enabled || !cfg.endpoint || !getIdentity()) {
    return { error: 'sync disabled or not enrolled' };
  }
  const body = { projectKey: projectKey || '', memberId: memberId || '', approve: approve === true };
  const { envelope, header } = makeEnvelope('query', body);
  const res = await postSigned(cfg.endpoint, '/project-access-decide-device', envelope, header);
  return res && res.data !== undefined ? res.data : res;
}

/**
 * Invite a member to collaborate, as this device's member. The server enforces
 * founder-or-staff — this is the device twin of the web's Invite control, not a
 * second authorization path. The INVITER is proved by the envelope signature;
 * only the invitee id and optional note travel in the body.
 */
async function inviteProjectAccess({ settings, projectKey, memberId, note } = {}) {
  const cfg = settings && settings.sync;
  if (!cfg || !cfg.enabled || !cfg.endpoint || !getIdentity()) {
    return { error: 'sync disabled or not enrolled' };
  }
  const body = { projectKey: projectKey || '', memberId: memberId || '' };
  if (note) body.note = String(note).slice(0, 280);
  const { envelope, header } = makeEnvelope('query', body);
  const res = await postSigned(cfg.endpoint, '/project-access-invite-device', envelope, header);
  return res && res.data !== undefined ? res.data : res;
}

/** Revoke a collaborator's access, as this device's member (own grant always; others need founder/staff). */
async function revokeProjectAccess({ settings, projectKey, memberId } = {}) {
  const cfg = settings && settings.sync;
  if (!cfg || !cfg.enabled || !cfg.endpoint || !getIdentity()) {
    return { error: 'sync disabled or not enrolled' };
  }
  const body = { projectKey: projectKey || '', memberId: memberId || '' };
  const { envelope, header } = makeEnvelope('query', body);
  const res = await postSigned(cfg.endpoint, '/project-access-revoke-device', envelope, header);
  return res && res.data !== undefined ? res.data : res;
}

/** Accept or decline an invitation addressed to this device's member. Self-only. */
async function respondProjectAccess({ settings, projectKey, accept } = {}) {
  const cfg = settings && settings.sync;
  if (!cfg || !cfg.enabled || !cfg.endpoint || !getIdentity()) {
    return { error: 'sync disabled or not enrolled' };
  }
  const body = { projectKey: projectKey || '', accept: accept === true };
  const { envelope, header } = makeEnvelope('query', body);
  const res = await postSigned(cfg.endpoint, '/project-access-respond-device', envelope, header);
  return res && res.data !== undefined ? res.data : res;
}

/** Inspect a project's founder/discoverability/eligible members. Server: owner/admin only. */
async function projectAdminInspect({ settings, projectKey } = {}) {
  const cfg = settings && settings.sync;
  if (!cfg || !cfg.enabled || !cfg.endpoint || !getIdentity()) {
    return { error: 'sync disabled or not enrolled' };
  }
  const { envelope, header } = makeEnvelope('query', { projectKey: projectKey || '' });
  const res = await postSigned(cfg.endpoint, '/project-admin-device', envelope, header);
  return res && res.data !== undefined ? res.data : res;
}

/**
 * Designate a project's founder (native-access member). Server: owner/admin only.
 * `expectedCurrentFounder` is the confirmation token — pass it (string or null)
 * so a concurrent change is refused rather than silently clobbered.
 */
async function setProjectFounder({ settings, projectKey, memberId, expectedCurrentFounder } = {}) {
  const cfg = settings && settings.sync;
  if (!cfg || !cfg.enabled || !cfg.endpoint || !getIdentity()) {
    return { error: 'sync disabled or not enrolled' };
  }
  const body = { projectKey: projectKey || '', memberId: memberId || '' };
  if (expectedCurrentFounder !== undefined) body.expectedCurrentFounder = expectedCurrentFounder;
  const { envelope, header } = makeEnvelope('query', body);
  const res = await postSigned(cfg.endpoint, '/project-admin-founder-device', envelope, header);
  return res && res.data !== undefined ? res.data : res;
}

/** Enable or disable a project's discoverability. Server: owner/admin only. */
async function setProjectDiscoverable({ settings, projectKey, discoverable } = {}) {
  const cfg = settings && settings.sync;
  if (!cfg || !cfg.enabled || !cfg.endpoint || !getIdentity()) {
    return { error: 'sync disabled or not enrolled' };
  }
  const body = { projectKey: projectKey || '', discoverable: discoverable === true };
  const { envelope, header } = makeEnvelope('query', body);
  const res = await postSigned(cfg.endpoint, '/project-admin-discoverable-device', envelope, header);
  return res && res.data !== undefined ? res.data : res;
}

async function whoKnows({ settings, projectKey, path } = {}) {
  const cfg = settings && settings.sync;
  if (!cfg || !cfg.enabled || !cfg.endpoint || !getIdentity()) {
    return { error: 'sync disabled or not enrolled' };
  }
  const { envelope, header } = makeEnvelope('query', { projectKey: projectKey || '', path: path || '' });
  const res = await postSigned(cfg.endpoint, '/who-knows-device', envelope, header);
  return res && res.data !== undefined ? res.data : res;
}

async function pushDocReview({ settings, projectKey, kind, reviewed } = {}) {
  const cfg = settings && settings.sync;
  if (!cfg || !cfg.enabled || !cfg.endpoint || !getIdentity()) {
    return { error: 'sync disabled or not enrolled' };
  }
  const body = { projectKey: projectKey || '', kind: kind || 'prd', reviewed: reviewed !== false };
  const { envelope, header } = makeEnvelope('query', body);
  const res = await postSigned(cfg.endpoint, '/doc-review', envelope, header);
  return res && res.data !== undefined ? res.data : res;
}

// ---- work reports + team digest (structured JSON, generated on-device) ----
// Same two-step shape as stories — fetch the server-assembled prompt, run it on
// the local Claude, push the JSON back — with one addition: the TEAM digest.
// A member device only ever handles its own report; the digest prompt is only
// assembled for a manager/admin account, and the server enforces that rather
// than trusting anything the device claims.
async function fetchReportEvidence({ settings, from, to, window } = {}) {
  const cfg = settings && settings.sync;
  if (!cfg || !cfg.enabled || !cfg.endpoint || !getIdentity()) {
    return { status: 'skipped', reason: 'sync disabled or not enrolled' };
  }
  const body = {};
  if (from) body.from = from;
  if (to) body.to = to;
  if (window) body.window = window;
  const { envelope, header } = makeEnvelope('query', body);
  const res = await postSigned(cfg.endpoint, '/report-evidence', envelope, header);
  return res && res.data !== undefined ? res.data : res;
}

async function pushReport({ settings, from, to, window, report, model } = {}) {
  const cfg = settings && settings.sync;
  if (!cfg || !cfg.enabled || !cfg.endpoint || !getIdentity()) {
    return { skipped: 'sync disabled or not enrolled' };
  }
  const body = { report: report || {} };
  if (from) body.from = from;
  if (to) body.to = to;
  if (window) body.window = window;
  if (model) body.model = model;
  const { envelope, header } = makeEnvelope('query', body);
  const res = await postSigned(cfg.endpoint, '/report-push', envelope, header);
  audit({
    event: 'report-push',
    seq: envelope.seq,
    window: window || '',
    items: Array.isArray(report && report.items) ? report.items.length : 0,
  });
  return res && res.data !== undefined ? res.data : res;
}

async function fetchDigestEvidence({ settings, from, to, window } = {}) {
  const cfg = settings && settings.sync;
  if (!cfg || !cfg.enabled || !cfg.endpoint || !getIdentity()) {
    return { status: 'skipped', reason: 'sync disabled or not enrolled' };
  }
  const body = {};
  if (from) body.from = from;
  if (to) body.to = to;
  if (window) body.window = window;
  const { envelope, header } = makeEnvelope('query', body);
  const res = await postSigned(cfg.endpoint, '/digest-evidence', envelope, header);
  return res && res.data !== undefined ? res.data : res;
}

async function pushDigest({ settings, from, to, window, digest, model } = {}) {
  const cfg = settings && settings.sync;
  if (!cfg || !cfg.enabled || !cfg.endpoint || !getIdentity()) {
    return { skipped: 'sync disabled or not enrolled' };
  }
  const body = { digest: digest || {} };
  if (from) body.from = from;
  if (to) body.to = to;
  if (window) body.window = window;
  if (model) body.model = model;
  const { envelope, header } = makeEnvelope('query', body);
  const res = await postSigned(cfg.endpoint, '/digest-push', envelope, header);
  audit({
    event: 'digest-push',
    seq: envelope.seq,
    window: window || '',
    items: Array.isArray(digest && digest.items) ? digest.items.length : 0,
  });
  return res && res.data !== undefined ? res.data : res;
}

async function fetchPrepEvidence({ settings, from, to, window } = {}) {
  const cfg = settings && settings.sync;
  if (!cfg || !cfg.enabled || !cfg.endpoint || !getIdentity()) {
    return { status: 'skipped', reason: 'sync disabled or not enrolled' };
  }
  const body = {};
  if (from) body.from = from;
  if (to) body.to = to;
  if (window) body.window = window;
  const { envelope, header } = makeEnvelope('query', body);
  const res = await postSigned(cfg.endpoint, '/prep-evidence', envelope, header);
  return res && res.data !== undefined ? res.data : res;
}

async function pushPrep({ settings, memberId, from, to, window, prep, model } = {}) {
  const cfg = settings && settings.sync;
  if (!cfg || !cfg.enabled || !cfg.endpoint || !getIdentity()) {
    return { skipped: 'sync disabled or not enrolled' };
  }
  const body = { prep: prep || {}, memberId: memberId || '' };
  if (from) body.from = from;
  if (to) body.to = to;
  if (window) body.window = window;
  if (model) body.model = model;
  const { envelope, header } = makeEnvelope('query', body);
  const res = await postSigned(cfg.endpoint, '/prep-push', envelope, header);
  audit({ event: 'prep-push', seq: envelope.seq, window: window || '' });
  return res && res.data !== undefined ? res.data : res;
}

// ---- device-signed reads of the report layer ----
// The pushes above only carry what this machine generated; the insights, deltas
// and one-pager markdown are computed server-side at read time, so a device
// cannot derive them from what it pushed and has to read them back. All five
// resolve `null` when there is nothing to read, never an `{ error }` object:
// the report views branch on presence, and an error shape would pass those
// checks and then render as a real (but empty) report. Scope is the server's
// call — a non-manager asking for the digest is rejected there.
async function fetchTeamDigest({ settings, from, to, window } = {}) {
  const cfg = settings && settings.sync;
  if (!cfg || !cfg.enabled || !cfg.endpoint || !getIdentity()) return null;
  const body = {};
  if (from) body.from = from;
  if (to) body.to = to;
  if (window) body.window = window;
  const { envelope, header } = makeEnvelope('query', body);
  const res = await postSigned(cfg.endpoint, '/digest-cached', envelope, header);
  return res && res.data !== undefined ? res.data : res;
}

// A report is cached per (member, window). The label names WHICH kind, and
// `date` names the business date being asked about — the server maps it to
// the member's matching day, so a viewer whose clock still says Thursday
// reads the member's Thursday. `from` remains for the server's fallback
// inference on older builds.
async function fetchWorkReport({ settings, memberId, from, window, date } = {}) {
  const cfg = settings && settings.sync;
  if (!cfg || !cfg.enabled || !cfg.endpoint || !getIdentity()) return null;
  const body = {};
  if (memberId) body.memberId = memberId;
  if (from) body.from = from;
  if (window) body.window = window;
  if (date) body.date = date;
  const { envelope, header } = makeEnvelope('query', body);
  const res = await postSigned(cfg.endpoint, '/report-cached', envelope, header);
  return res && res.data !== undefined ? res.data : res;
}

// ── chat over the device door ────────────────────────────────────────────────
// The app holds no JWT, so it reaches chat through the same signed envelope as
// every other read. The server resolves WHO from the signature, never the body.

async function fetchProjectWork({ settings, projectKey } = {}) {
  const cfg = settings && settings.sync;
  if (!cfg || !cfg.enabled || !cfg.endpoint || !getIdentity()) return null;
  const { envelope, header } = makeEnvelope('query', { projectKey });
  try {
    const res = await postSigned(cfg.endpoint, '/project-work-device', envelope, header);
    return res && res.data !== undefined ? res.data : res;
  } catch {
    return null;
  }
}

// Deep search over chat + stored conversations — the /api/search door lives
// beside /api/ropeteam, so the base swaps the same way the auth calls do.
async function searchDevice({ settings, q } = {}) {
  const cfg = settings && settings.sync;
  if (!cfg || !cfg.enabled || !cfg.endpoint || !getIdentity()) return null;
  const { envelope, header } = makeEnvelope('query', { q });
  try {
    const res = await postSigned(`${apiBase(cfg.endpoint)}/search`, '/device', envelope, header);
    return res && res.data !== undefined ? res.data : res;
  } catch {
    return null;
  }
}

// The @ropeteam fallback's context: pre-compressed card lines, door-checked
// server-side as this member. Never a conversation turn.
async function fetchMentionContext({ settings } = {}) {
  const cfg = settings && settings.sync;
  if (!cfg || !cfg.enabled || !cfg.endpoint || !getIdentity()) return null;
  const { envelope, header } = makeEnvelope('query', {});
  try {
    const res = await postSigned(cfg.endpoint, '/mention-context-device', envelope, header);
    return res && res.data !== undefined ? res.data : res;
  } catch {
    return null;
  }
}

async function fetchTranscript({ settings, memberId, sessionId } = {}) {
  const cfg = settings && settings.sync;
  if (!cfg || !cfg.enabled || !cfg.endpoint || !getIdentity()) return null;
  const { envelope, header } = makeEnvelope('query', { memberId, sessionId });
  try {
    const res = await postSigned(cfg.endpoint, '/transcript-device', envelope, header);
    return res && res.data !== undefined ? res.data : res;
  } catch {
    return null; // nothing stored, sync off, or no door — the card says so quietly
  }
}

async function fetchTranscriptViews({ settings } = {}) {
  const cfg = settings && settings.sync;
  if (!cfg || !cfg.enabled || !cfg.endpoint || !getIdentity()) return null;
  const { envelope, header } = makeEnvelope('query', {});
  try {
    const res = await postSigned(cfg.endpoint, '/transcript-views-device', envelope, header);
    return res && res.data !== undefined ? res.data : res;
  } catch {
    return null;
  }
}

async function chatInbox({ settings } = {}) {
  const cfg = settings && settings.sync;
  if (!cfg || !cfg.enabled || !cfg.endpoint || !getIdentity()) return null;
  const { envelope, header } = makeEnvelope('query', {});
  const res = await postSigned(cfg.endpoint, '/chat-inbox', envelope, header);
  return res && res.data !== undefined ? res.data : res;
}

// Three different failures used to collapse into one null, and the screen read
// them all as "chat is not switched on yet" — which names an org-level switch
// that does not exist. Not being connected to a team and not being able to
// reach the server are the member's two real cases, and they have different
// answers, so say which.
async function chatDirectory({ settings } = {}) {
  const cfg = settings && settings.sync;
  if (!cfg || !cfg.enabled || !cfg.endpoint || !getIdentity()) {
    return { unavailable: 'not-connected' };
  }
  const { envelope, header } = makeEnvelope('query', {});
  const res = await postSigned(cfg.endpoint, '/chat-directory', envelope, header);
  return res && res.data !== undefined ? res.data : res;
}

async function chatReact({ settings, threadKey, messageId, emoji } = {}) {
  const cfg = settings && settings.sync;
  if (!cfg || !cfg.enabled || !cfg.endpoint || !getIdentity() || !threadKey || !messageId) {
    return null;
  }
  const { envelope, header } = makeEnvelope('query', { threadKey, messageId, emoji });
  const res = await postSigned(cfg.endpoint, '/chat-react', envelope, header);
  return res && res.data !== undefined ? res.data : res;
}

async function chatEdit({ settings, threadKey, messageId, text } = {}) {
  const cfg = settings && settings.sync;
  if (!cfg || !cfg.enabled || !cfg.endpoint || !getIdentity() || !threadKey || !messageId) {
    return null;
  }
  const { envelope, header } = makeEnvelope('query', { threadKey, messageId, text });
  const res = await postSigned(cfg.endpoint, '/chat-edit', envelope, header);
  return res && res.data !== undefined ? res.data : res;
}

async function chatDelete({ settings, threadKey, messageId } = {}) {
  const cfg = settings && settings.sync;
  if (!cfg || !cfg.enabled || !cfg.endpoint || !getIdentity() || !threadKey || !messageId) {
    return null;
  }
  const { envelope, header } = makeEnvelope('query', { threadKey, messageId });
  const res = await postSigned(cfg.endpoint, '/chat-delete', envelope, header);
  return res && res.data !== undefined ? res.data : res;
}

async function chatReplies({ settings, threadKey, parentId } = {}) {
  const cfg = settings && settings.sync;
  if (!cfg || !cfg.enabled || !cfg.endpoint || !getIdentity() || !threadKey || !parentId) {
    return null;
  }
  const { envelope, header } = makeEnvelope('query', { threadKey, parentId });
  const res = await postSigned(cfg.endpoint, '/chat-replies', envelope, header);
  return res && res.data !== undefined ? res.data : res;
}

async function chatThread({ settings, threadKey, after } = {}) {
  const cfg = settings && settings.sync;
  if (!cfg || !cfg.enabled || !cfg.endpoint || !getIdentity() || !threadKey) return null;
  const body = { threadKey };
  if (after) body.after = after;
  const { envelope, header } = makeEnvelope('query', body);
  const res = await postSigned(cfg.endpoint, '/chat-thread', envelope, header);
  return res && res.data !== undefined ? res.data : res;
}

async function chatMembers({ settings, threadKey } = {}) {
  const cfg = settings && settings.sync;
  if (!cfg || !cfg.enabled || !cfg.endpoint || !getIdentity() || !threadKey) return null;
  const { envelope, header } = makeEnvelope('query', { threadKey });
  const res = await postSigned(cfg.endpoint, '/chat-members', envelope, header);
  return res && res.data !== undefined ? res.data : res;
}

async function chatPost({ settings, threadKey, text, replyTo } = {}) {
  const cfg = settings && settings.sync;
  if (!cfg || !cfg.enabled || !cfg.endpoint || !getIdentity() || !threadKey) return null;
  const { envelope, header } = makeEnvelope('query', {
    threadKey,
    text,
    ...(replyTo ? { replyTo } : {}),
  });
  const res = await postSigned(cfg.endpoint, '/chat-post', envelope, header);
  return res && res.data !== undefined ? res.data : res;
}

async function chatMarkRead({ settings, threadKey } = {}) {
  const cfg = settings && settings.sync;
  if (!cfg || !cfg.enabled || !cfg.endpoint || !getIdentity() || !threadKey) return null;
  const { envelope, header } = makeEnvelope('query', { threadKey });
  const res = await postSigned(cfg.endpoint, '/chat-read', envelope, header);
  return res && res.data !== undefined ? res.data : res;
}

/**
 * Trade one signed POST for a short-lived ticket that opens the chat socket.
 *
 * The device proves itself by signing request BODIES, and a socket handshake
 * has none — so identity is established here, once, and the ticket carries it.
 * Also returns the endpoint origin, because the socket connects to the host
 * rather than the API path.
 */
/** Post an agent answer this machine produced. The server checks the door. */
async function chatAgentReply({ settings, threadKey, text } = {}) {
  const cfg = settings && settings.sync;
  if (!cfg || !cfg.enabled || !cfg.endpoint || !getIdentity() || !threadKey || !text) return null;
  const { envelope, header } = makeEnvelope('query', { threadKey, text });
  const res = await postSigned(cfg.endpoint, '/chat-agent-reply', envelope, header);
  return res && res.data !== undefined ? res.data : res;
}

async function chatStreamTicket({ settings } = {}) {
  const cfg = settings && settings.sync;
  if (!cfg || !cfg.enabled || !cfg.endpoint || !getIdentity()) return null;
  const { envelope, header } = makeEnvelope('query', {});
  const res = await postSigned(cfg.endpoint, '/chat-stream-ticket', envelope, header);
  const data = res && res.data !== undefined ? res.data : res;
  if (!data || !data.ticket) return null;
  // '…/api/ropeteam' → 'https://host' — socket.io wants the origin.
  let origin = cfg.endpoint;
  try {
    origin = new URL(cfg.endpoint).origin;
  } catch {
    /* keep the configured value if it is not a full URL */
  }
  return { ticket: data.ticket, origin };
}

async function fetchOneOnOnePrep({ settings, memberId, from, to, window } = {}) {
  const cfg = settings && settings.sync;
  if (!cfg || !cfg.enabled || !cfg.endpoint || !getIdentity()) return null;
  const body = {};
  if (memberId) body.memberId = memberId;
  if (from) body.from = from;
  if (to) body.to = to;
  if (window) body.window = window;
  const { envelope, header } = makeEnvelope('query', body);
  const res = await postSigned(cfg.endpoint, '/prep-cached', envelope, header);
  return res && res.data !== undefined ? res.data : res;
}

async function fetchOnePager({ settings, from, to, window } = {}) {
  const cfg = settings && settings.sync;
  if (!cfg || !cfg.enabled || !cfg.endpoint || !getIdentity()) return null;
  const body = {};
  if (from) body.from = from;
  if (to) body.to = to;
  if (window) body.window = window;
  const { envelope, header } = makeEnvelope('query', body);
  const res = await postSigned(cfg.endpoint, '/one-pager-cached', envelope, header);
  return res && res.data !== undefined ? res.data : res;
}

// Manager override of one report item: a re-scored impact, an acknowledged win,
// or an insight marked handled. `impact` is tested by type, not truthiness, so a
// score the server would clamp still travels as the number it is.
async function pushAdjustItem({ settings, memberId, itemTitle, insightKey, windowFrom, impact, acknowledge, handled } = {}) {
  const cfg = settings && settings.sync;
  if (!cfg || !cfg.enabled || !cfg.endpoint || !getIdentity()) return null;
  const body = {};
  if (memberId) body.memberId = memberId;
  if (itemTitle) body.itemTitle = itemTitle;
  if (insightKey) body.insightKey = insightKey;
  if (windowFrom) body.windowFrom = windowFrom;
  if (typeof impact === 'number') body.impact = impact;
  if (acknowledge) body.acknowledge = true;
  if (handled) body.handled = true;
  const { envelope, header } = makeEnvelope('query', body);
  const res = await postSigned(cfg.endpoint, '/adjust-item-device', envelope, header);
  return res && res.data !== undefined ? res.data : res;
}

// Push a recorded check-in call to the backend right when the call ends, rather
// than waiting for the throttled batch — so it shows up on the manager
// dashboard promptly. Best-effort: no-op when sync is off / not enrolled.
async function syncCheckinCallsNow({ settings, calls }) {
  const cfg = settings && settings.sync;
  if (!cfg || !cfg.enabled || !cfg.endpoint || !getIdentity()) return { skipped: 'sync disabled or not enrolled' };
  if (!calls || calls.length === 0) return { skipped: 'no calls' };
  return sendPayload(cfg.endpoint, 'checkin_calls', buildCheckinCalls(calls, settings));
}

// Push the member's own profile (avatar + display name) to the backend, which
// writes it to their User record — roster, chat and direct reports all render
// off that record, so this is all it takes to show up there. `avatarDataUrl`
// is a 256px base64 image the renderer produced (Settings), or '' to clear
// the photo; `name` is the TYPED display name (never sent empty — clearing
// the Settings field falls back locally, it doesn't erase the roster name).
// Best-effort: no-op when sync is off / not enrolled.
const NAME_MAX_LENGTH = 80; // server rejects longer (PATCH /me cap) — clamp, don't loop on 400s
let lastNamePushAt = 0;

async function syncProfileNow({ settings, avatarDataUrl, name, digestCadence, stuckMatchOptOut }) {
  const cfg = settings && settings.sync;
  if (!cfg || !cfg.enabled || !cfg.endpoint || !getIdentity()) return { skipped: 'sync disabled or not enrolled' };
  const body = {};
  if (typeof avatarDataUrl === 'string') body.avatarDataUrl = avatarDataUrl;
  if (typeof name === 'string' && name.trim()) body.name = name.trim().slice(0, NAME_MAX_LENGTH).trim();
  if (digestCadence === 'off' || digestCadence === 'daily' || digestCadence === 'weekly') body.digestCadence = digestCadence;
  if (typeof stuckMatchOptOut === 'boolean') body.stuckMatchOptOut = stuckMatchOptOut;
  if (Object.keys(body).length === 0) return { skipped: 'nothing to send' };
  if (body.name) {
    // Pushing a name is explicit intent — un-retire whatever the drift loop
    // set aside, so a failed send can still be retried on later passes.
    const ident = getIdentity();
    if (ident && ident.retiredName) setIdentity({ ...ident, retiredName: undefined });
  }
  const epoch = syncEpoch;
  const res = await sendPayload(cfg.endpoint, 'profile', body);
  // An org switch may have landed while the push was in flight — this pass's
  // name went to the OLD org, so stamping it onto the fresh identity (or the
  // reset throttle) would carry one org's rename into the other.
  if (body.name && epoch === syncEpoch) {
    // Identity keeps the last name the server confirmed — the convergence
    // check in the sync loop compares against it, so recording the push is
    // what stops the loop re-sending (and a stale value from reverting a
    // rename made on another device).
    lastNamePushAt = Date.now();
    const ident = getIdentity();
    if (ident) setIdentity({ ...ident, name: body.name });
  }
  return res;
}

// A rename that never reached the server — made while sync was off, on an app
// version without the profile push, or during an outage — converges here: the
// TYPED display name is pushed when it differs from the last name the server
// confirmed (enrollment, or a previous push). Riding the sync pass means it
// retries until it lands. Only a typed name ever goes up: a machine-derived
// fallback must not overwrite a name someone set on the web.
async function syncNameIfDrifted(settings) {
  const cfg = settings && settings.sync;
  const ident = getIdentity();
  const typed = String((cfg && cfg.typedName) || '').trim().slice(0, NAME_MAX_LENGTH).trim();
  if (!ident || !typed || typed === String(ident.name || '').trim()) return null;
  if (typed === String(ident.retiredName || '').trim()) return null;
  // A Settings save may have pushed mid-pass with fresher values than this
  // pass's settings snapshot — sit this one out rather than re-assert them.
  if (Date.now() - lastNamePushAt < BATCH_THROTTLE_MS) return null;
  if (!String(ident.name || '').trim()) {
    // Enrolled before the roster had a name for this member. If one was set
    // since (web, admin import), adopt it instead of pushing over it — the
    // local value may predate it and may never have been typed at all
    // (Settings pins the auto-resolved fallback on save). Retire that value
    // so the loop never re-asserts it; an explicit Settings rename still
    // wins later via its own push.
    try {
      const me = await fetchMyRole({ settings });
      const serverName = String((me && me.name) || '').trim();
      if (serverName) {
        setIdentity({ ...getIdentity(), name: serverName, retiredName: typed });
        return null;
      }
    } catch {
      return null; // can't tell what the server has — never risk a clobber
    }
  }
  return syncProfileNow({ settings, name: typed });
}

// One full sync pass: session summaries + check-ins + heartbeat. No-op
// unless enabled + endpoint + enrolled. Kept as the direct, un-throttled
// primitive — `trySync` below is what main.cjs should actually call on
// every refresh tick.
// Every payload in a sync pass is built from these three lists, so they are
// filtered once here rather than teaching each builder about privacy. An audit
// found the aggregate and trail builders leaking a private session's project
// name and exact spend precisely because they were reached directly; a builder
// added later cannot reintroduce that if the data never arrives.
function withoutPrivate(lists, privateIds) {
  const { sessions, records, inputs } = lists;
  if (!privateIds || privateIds.size === 0) return { sessions, records, inputs };
  const isPrivate = (r) => !!r && !!r.sessionId && privateIds.has(r.sessionId);
  return {
    sessions: (sessions || []).filter((s) => !privateIds.has(s.id)),
    records: (records || []).filter((r) => !isPrivate(r)),
    inputs: (inputs || []).filter((i) => !isPrivate(i)),
  };
}

/** The org bound at `ms` per the journal — null before the first entry or in a logged-out gap. */
function boundOrgAt(ms, periods) {
  let org = null;
  for (const p of periods) {
    if (p.from <= ms) org = p.orgId;
    else break;
  }
  return org;
}

// Keep only what happened while bound to `orgId`. Sessions attribute by LAST
// activity — the same key the history floor uses — so a session that straddles
// a switch belongs wholly to the org where it ended. Items with no parseable
// timestamp stay in (same lenient handling as the floor): they can't be proven
// to belong elsewhere and are in practice live "now" items.
function scopeItems(lists, periods, orgId) {
  const mine = (iso) => {
    const t = Date.parse(iso || '');
    return Number.isNaN(t) ? true : boundOrgAt(t, periods) === orgId;
  };
  return {
    sessions: (lists.sessions || []).filter((s) => mine(s.lastTs || s.firstTs)),
    records: (lists.records || []).filter((r) => mine(r.timestamp)),
    inputs: (lists.inputs || []).filter((i) => mine(i.timestamp)),
    checkins: (lists.checkins || []).filter((c) => mine(c.ts)),
    checkinCalls: (lists.checkinCalls || []).filter((c) => mine(c.ts)),
  };
}

// The confidentiality boundary between a member's orgs: work done while bound
// to Napster must never ride a sync into Scale Us, even though both live in
// the same local history. Runs BEFORE the private filter, so private aggregate
// counts also describe only this org's own sessions.
function scopeToBoundOrg(lists) {
  const ident = getIdentity();
  if (!ident) return { sessions: [], records: [], inputs: [], checkins: [], checkinCalls: [] };
  const periods = ensureOrgPeriods();
  // The common case — one lifelong org — owns everything; skip the walk.
  if (periods.length === 1 && periods[0].orgId === ident.orgId && periods[0].from === 0) {
    return {
      sessions: lists.sessions || [],
      records: lists.records || [],
      inputs: lists.inputs || [],
      checkins: lists.checkins || [],
      checkinCalls: lists.checkinCalls || [],
    };
  }
  return scopeItems(lists, periods, ident.orgId);
}

// ---- project → org assignment ----
// The org-periods journal separates a member's orgs by TIME, which says nothing
// about concurrent work: while bound to one org, every project on the machine
// used to ship there — measured live, two other clients' repos were reported
// inside a third client's org. The member assigns each project in Projects
// (settings.projectSync: { [project]: orgId | 'off' }); an unassigned project
// keeps today's behavior, so nothing silently vanishes from a manager's view.

// Keys are stored lowercased, the same space the server compares project names
// in (memberProjectSync, excludedProjects). Without this a rule set from the web
// ('ropeteam-api') would never match a session named 'Ropeteam-API' here, so the
// project would keep syncing despite the edit.
function lowerKeys(m) {
  const out = {};
  if (m && typeof m === 'object' && !Array.isArray(m)) {
    for (const k of Object.keys(m)) {
      const key = String(k || '').trim().toLowerCase();
      if (key) out[key] = m[k];
    }
  }
  return out;
}

function projectSyncMap(settings) {
  return lowerKeys(settings && settings.projectSync);
}

function projectAllowed(map, project, orgId) {
  const rule = map[String(project || '').trim().toLowerCase()];
  return !rule || rule === orgId;
}

// Fold the member's own routing served from /companion-config (edited on the
// web as 'sync'/'off'/follow for ONE org) into this device's local map, which
// stores orgId|'off' and also holds pins to the member's OTHER orgs — routes the
// server for THIS org can never name. Delta against `prev` (the previously
// served map, the baseline): a row the server still carries wins; a row it has
// dropped since falls back to follow, but only where THIS org set it, never a
// pin to another org. Local-only rows (an offline edit not yet pushed) survive.
// `dirtyKeys` are local edits the server has not acknowledged yet — the server's
// copy of those rows is stale by definition, so it must not win or delete them.
function mergeServerProjectSync(localMap, prev, next, orgId, dirtyKeys = []) {
  const out = lowerKeys(localMap);
  const nx = lowerKeys(next);
  const pv = lowerKeys(prev);
  const dirty = new Set(dirtyKeys.map((k) => String(k || '').trim().toLowerCase()));
  for (const key of Object.keys(nx)) {
    if (dirty.has(key)) continue;
    const cur = out[key];
    // A local pin to ANOTHER org is a route this org's map cannot express and
    // may be stale about — a leftover 'sync' from before the re-pin would
    // repoint the project HERE, one client's work routed into another client's
    // org; an 'off' is just this device's own lossy translation echoed back.
    // Either way the pin wins, and projectSyncRefusals re-expresses the local
    // truth to this org so its stale row heals rather than lingers.
    if (cur && cur !== orgId && cur !== 'off') continue;
    // Three-way: a row UNCHANGED since this org last served it carries no new
    // information, and this org's copy goes stale whenever the rule is edited
    // while the device is bound elsewhere (the desktop can only push to the
    // bound org) — so an unchanged row must never beat a local value. A row
    // with no local value still applies: that is state-loss recovery, not a
    // conflict.
    if (cur && nx[key] === pv[key]) continue;
    if (nx[key] === 'sync') out[key] = orgId;
    else if (nx[key] === 'off') out[key] = 'off';
  }
  for (const key of Object.keys(pv)) {
    if (key in nx || dirty.has(key)) continue;
    if (out[key] === orgId || out[key] === 'off') delete out[key];
  }
  return out;
}

// Every key where this org's served map disagrees with the merged local truth,
// translated org-relative (absent → follow, 'off'/other-org pin → 'off',
// this-org pin → 'sync'). The caller marks them dirty and pushes, so a stale
// row — left behind by an edit made while bound elsewhere, or a rule the
// server never learned — heals instead of misleading this org's web view.
function projectSyncRefusals(mergedMap, next, orgId) {
  const nx = lowerKeys(next);
  const m = lowerKeys(mergedMap);
  const truth = (v) => (!v ? 'follow' : v === orgId ? 'sync' : 'off');
  const keys = new Set([...Object.keys(nx), ...Object.keys(m)]);
  return [...keys].filter((k) => truth(m[k]) !== (nx[k] || 'follow'));
}

/** Keep only items whose project belongs to `orgId` (or is unassigned). */
function scopeToProjects(lists, settings, orgId) {
  const map = projectSyncMap(settings);
  if (!Object.keys(map).length) return lists;
  const ok = (p) => projectAllowed(map, p, orgId);
  return {
    ...lists,
    sessions: (lists.sessions || []).filter((s) => ok(s.projectName || s.project)),
    records: (lists.records || []).filter((r) => ok(r.project)),
    inputs: (lists.inputs || []).filter((i) => ok(i.project)),
  };
}

// Retroactive cleanup: ids of sessions this org may already hold whose project
// has since been assigned elsewhere (or to no org). They ride the forget list
// like retroactive privacy does — an id the server never stored is a no-op.
function projectForgetIds(sessions, settings, orgId) {
  const map = projectSyncMap(settings);
  if (!Object.keys(map).length) return [];
  return (sessions || [])
    .filter((s) => !projectAllowed(map, s.projectName || s.project, orgId))
    .map((s) => s.id);
}

// Project names this org must refuse at ingest even when an old build or a
// second device resends them. Only names mapped away — never the whole map,
// which would tell one org what the member's other org is called.
function excludedProjectNames(settings, orgId) {
  const map = projectSyncMap(settings);
  return Object.keys(map)
    .filter((p) => p && map[p] && map[p] !== orgId)
    .map((p) => p.toLowerCase())
    .sort();
}

async function syncOnce({ settings, sessions, checkins, checkinCalls, records, inputs }) {
  const cfg = settings && settings.sync;
  if (!cfg || !cfg.enabled || !cfg.endpoint) return { skipped: 'sync disabled or unconfigured' };
  if (!getIdentity()) return { skipped: 'not enrolled' };
  if (switching || syncInFlight) return { skipped: switching ? 'switching org' : 'sync already running' };

  if (settings.privateListUnreadable) return { skipped: 'private session list unreadable' };
  const privateIds = privateIdsFrom(settings);
  const orgId = getIdentity().orgId;
  const scoped = scopeToProjects(scopeToBoundOrg({ sessions, records, inputs, checkins, checkinCalls }), settings, orgId);
  const open = withoutPrivate(scoped, privateIds);
  const projectScope = {
    forgetIds: projectForgetIds(sessions, settings, orgId),
    excludeProjects: excludedProjectNames(settings, orgId),
  };

  syncInFlight = true;
  const results = [];
  // A pending org switch waits for this pass to drain; stopping between
  // payloads is what keeps that wait short — and what guarantees the tail of
  // this org's batch is never signed into the next one.
  const aborted = () => ({ sent: results, aborted: 'switching org' });
  try {
    // Gets the pre-private sessions on purpose: it owns the private aggregate
    // counts and the forget list, and does its own exclusion.
    await collectSessionCommits(scoped.sessions, privateIds);
    await collectUncommittedShape(scoped.sessions, privateIds, settings);
    results.push(await sendPayload(cfg.endpoint, 'session_summaries', buildSessionSummaries(scoped.sessions, privateIds, open.records, open.inputs, settings, projectScope)));
    if (switching) return aborted();
    await sendTranscripts(cfg, scoped.sessions, privateIds, settings, results);
    if (switching) return aborted();
    results.push(await sendPayload(cfg.endpoint, 'checkins', buildCheckins(scoped.checkins, settings)));
    if (switching) return aborted();
    if (scoped.checkinCalls.length) {
      results.push(await sendPayload(cfg.endpoint, 'checkin_calls', buildCheckinCalls(scoped.checkinCalls, settings)));
      if (switching) return aborted();
    }
    // An explicit "sync now" always re-asserts the stage, unlike the throttled loop.
    results.push(await sendPayload(cfg.endpoint, 'signals', buildSignals(aboveHistoryFrom(open.sessions, settings))));
    if (switching) return aborted();
    results.push(await sendPayload(
      cfg.endpoint,
      'heartbeat',
      heartbeatWithTrail(open.sessions, open.records, open.inputs, settings, { forceFull: true }),
    ));
    if (switching) return aborted();
    const nameSync = await syncNameIfDrifted(settings);
    if (nameSync) results.push(nameSync);
    return { sent: results };
  } finally {
    syncInFlight = false;
  }
}

// ---- throttled loop entry point ----
// Call this on every data refresh (main.cjs does so every 30s, piggybacking
// on the existing usage:get cadence). Heartbeats fire often (cheap, keeps
// "active/idle/away" honest); the full session/checkin batch is throttled
// much harder since it's the bulk of what leaves the machine.
const HEARTBEAT_THROTTLE_MS = 45 * 1000;
const BATCH_THROTTLE_MS = 3 * 60 * 1000;
let lastHeartbeatAt = 0;
let lastBatchAt = 0;
let syncInFlight = false;
// A climb stage changes maybe once a fortnight. Re-sending an identical verdict
// every batch would pad the "what left my machine" audit log with lines that say
// nothing new — and that log is only useful to a member if every line means
// something. Process-scoped, so a restart always re-asserts.
let lastSignalsJson = null;

async function trySync({ settings, sessions, checkins, checkinCalls, records, inputs, storyGen, reportGen, docGen }) {
  const cfg = settings && settings.sync;
  if (!cfg || !cfg.enabled || !cfg.endpoint || !getIdentity() || syncInFlight || switching) return { skipped: true };
  // Fails closed: a settings file we could not parse tells us nothing about what
  // is private, and every payload below is built from sessions.
  if (settings.privateListUnreadable) return { skipped: 'private session list unreadable' };

  syncInFlight = true;
  const now = Date.now();
  const results = [];
  const privateIds = privateIdsFrom(settings);
  const orgId = getIdentity().orgId;
  const scoped = scopeToProjects(scopeToBoundOrg({ sessions, records, inputs, checkins, checkinCalls }), settings, orgId);
  const open = withoutPrivate(scoped, privateIds);
  const projectScope = {
    forgetIds: projectForgetIds(sessions, settings, orgId),
    excludeProjects: excludedProjectNames(settings, orgId),
  };
  // A pending org switch waits for this pass to drain; stopping between
  // payloads is what keeps that wait short — and what guarantees the tail of
  // this org's batch is never signed into the next one.
  const aborted = () => ({ sent: results, aborted: 'switching org' });
  try {
    if (now - lastHeartbeatAt >= HEARTBEAT_THROTTLE_MS) {
      lastHeartbeatAt = now;
      // Full series on the first heartbeat of a run (backfills a fresh
      // enrollee from the team-wide historyFrom date), incremental after.
      // storyGen rides along so managers can see each member's generator health.
      results.push(await sendPayload(cfg.endpoint, 'heartbeat', heartbeatWithTrail(open.sessions, open.records, open.inputs, settings, { storyGen, reportGen, docGen })));
      if (switching) return aborted();
    }
    if (now - lastBatchAt >= BATCH_THROTTLE_MS) {
      lastBatchAt = now;
      results.push(await sendPayload(cfg.endpoint, 'session_summaries', buildSessionSummaries(scoped.sessions, privateIds, open.records, open.inputs, settings, projectScope)));
      if (switching) return aborted();
      await sendTranscripts(cfg, scoped.sessions, privateIds, settings, results);
      if (switching) return aborted();
      results.push(await sendPayload(cfg.endpoint, 'checkins', buildCheckins(scoped.checkins, settings)));
      if (switching) return aborted();
      if (scoped.checkinCalls.length) {
        results.push(await sendPayload(cfg.endpoint, 'checkin_calls', buildCheckinCalls(scoped.checkinCalls, settings)));
        if (switching) return aborted();
      }
      const signals = buildSignals(aboveHistoryFrom(open.sessions, settings));
      const signalsJson = JSON.stringify(signals);
      if (signalsJson !== lastSignalsJson) {
        results.push(await sendPayload(cfg.endpoint, 'signals', signals));
        lastSignalsJson = signalsJson; // only after the server took it
      }
      if (switching) return aborted();
      const nameSync = await syncNameIfDrifted(settings);
      if (nameSync) results.push(nameSync);
    }
    return { sent: results };
  } finally {
    syncInFlight = false;
  }
}

module.exports = {
  init, ensureKeypair, getIdentity, setIdentity, getStatus, enroll, requestOtp, enrollWithOtp, logout,
  buildSessionSummaries, collectSessionCommits, resetCommitCache,
  collectUncommittedShape, shapeForSession, buildCheckins, buildCheckinCalls, buildHeartbeat, buildSignals, makeEnvelope,
  syncOnce, trySync, syncCheckinCallsNow, syncProfileNow, fetchCompanionConfig, createCallSession,
  fetchMyCheckins, fetchMyRole, fetchTeamSnapshot, fetchMemberSnapshot, fetchMyTeams,
  fetchMembersList, fetchAssignableMembers, mergeReadableProjects, fetchMyOrgs, switchOrg,
  adminOpForDevice, fetchMemberStory, setManagerForDevice,
  fetchStoryEvidence, pushStory, fetchReportEvidence, pushReport, fetchDigestEvidence, pushDigest, fetchPrepEvidence, pushPrep, fetchMemberStoryCached,
  fetchDocEvidence, pushDoc, fetchProjectDocs, pushDocReview, whoKnows, myOverlaps, projectCommits, projectAccessList,
  projectList, requestProjectAccess, decideProjectAccess, projectChanges, workAttribution,
  inviteProjectAccess, revokeProjectAccess, respondProjectAccess,
  projectAdminInspect, setProjectFounder, setProjectDiscoverable,
  fetchTeamDigest, fetchWorkReport, fetchTranscript, fetchTranscriptViews, fetchProjectWork, fetchMentionContext, fetchOneOnOnePrep, fetchOnePager, pushAdjustItem,
  chatInbox, chatDirectory, chatThread, chatMembers, chatPost, chatMarkRead, chatStreamTicket, chatAgentReply, searchDevice,
  chatReact, chatReplies, chatEdit, chatDelete,
  audit, readAudit, contentHash, canonical, setTransportForTests,
  buildWindows, historyFromMs, privateIdsFrom, withoutPrivate,
  boundOrgAt, scopeItems, ensureOrgPeriods, recordOrgPeriod,
  scopeToProjects, projectForgetIds, excludedProjectNames,
  projectSyncMap, projectAllowed, mergeServerProjectSync, projectSyncRefusals, setProjectSyncForDevice,
};
