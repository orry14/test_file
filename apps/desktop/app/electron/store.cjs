'use strict';

// Local persistence: settings.json + checkins.jsonl in Electron userData.
// Check-ins are the developer's own input to the system — what they're doing,
// blockers, wins — and are part of the future Manager Agent sync payload.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');

// A shipped build must never talk to localhost — the sign-in screen has no
// environment picker, so a stale 'local' pick or a legacy localhost endpoint
// would strand the user with no way back. `app.isPackaged` tells the two apart;
// required defensively so non-Electron contexts (tests) still load this module.
let electronApp = null;
try { ({ app: electronApp } = require('electron')); } catch { /* not under Electron */ }

let dataDir = null;

// Shared config baked into the app (keys / sync endpoint) so the team doesn't
// each re-enter them. The real file is gitignored and bundled at build time;
// fall back to the (empty) example, then to nothing.
let companionConfig = { napster: {}, titling: {}, sync: {} };
try {
  companionConfig = require('./companion.config.cjs');
} catch {
  try { companionConfig = require('./companion.config.example.cjs'); } catch { /* none */ }
}

function init(userDataPath) {
  dataDir = userDataPath;
  fs.mkdirSync(dataDir, { recursive: true });
}

function settingsPath() { return path.join(dataDir, 'settings.json'); }
function checkinsPath() { return path.join(dataDir, 'checkins.jsonl'); }
function checkinCallsPath() { return path.join(dataDir, 'checkin-calls.jsonl'); }
// Companion config fetched from the backend API (central source), cached here.
function remoteConfigPath() { return path.join(dataDir, 'companion-remote.json'); }

function getRemoteConfig() {
  try { return JSON.parse(fs.readFileSync(remoteConfigPath(), 'utf8')); } catch { return null; }
}
function setRemoteConfig(cfg) {
  try { fs.writeFileSync(remoteConfigPath(), JSON.stringify(cfg || {}, null, 2)); } catch { /* ignore */ }
  return cfg;
}

// Sync endpoints by environment. The Settings dropdown and the config's
// `sync.environment` both resolve through this map; nobody types URLs.
const SYNC_ENVIRONMENTS = {
  local: 'http://localhost:3000/api/ropeteam',
  production: 'https://api.ropeteam.ai/api/ropeteam',
};

const DEFAULT_SETTINGS = {
  autostart: false,
  // Dollars are opt-in; the app speaks tokens unless someone turns this on.
  showCost: false,
  claudeBannerDismissed: false, // "Claude Code not detected" banner, dismissed once seen
  // Build-screenshot fallback: when no window title identifies the built app,
  // let the member's own Claude look at up to 3 candidate thumbnails and pick.
  // Off unless the member switches it on — the thumbnails leave the machine.
  visionMatch: false,
  transcriptConsentAt: '', // ISO — when THIS member explicitly accepted on THIS device ('' = default consent)
  transcriptOptOut: false, // consent is ON by default under the org knob; this is the per-device off switch
  avatarDataUrl: '',       // the member's own profile photo, a 256px base64 data URL ('' = initials)
  digestCadence: 'weekly', // 'weekly' | 'daily' | 'off' — how often the team digest emails go out
  stuckMatchOptOut: false, // true = never DM'd a match and shipped work never surfaced as someone's unblock
  // Set once, the first time an already-enrolled device runs a build that knows
  // sign-in should enable sync. Guards the startup heal so a member who LATER
  // turns sharing off in Settings is never re-enabled behind their back.
  signInSyncHealed: false,
  // Sessions the member marked private. Excluded at source: sync.cjs never puts
  // them in a payload, and their ids ride along as a forget list so anything
  // already on the server is deleted.
  privateSessionIds: [],
  // A direct Anthropic API key for the app's own background generation, kept
  // separate from the freeform Model access gateway config. Local only — a
  // top-level passthrough, never run through the central-config overlay and
  // never synced.
  anthropicKey: '',
  sync: {
    enabled: false,          // sync is OFF by default — opt-in (trust rule #1)
    environment: '',         // '' = follow the team config; else a SYNC_ENVIRONMENTS key
    endpoint: '',
    displayName: '',
    historyFrom: '',         // ISO date — activity before this never leaves the machine
    workDetail: false,       // org knob (Tier 1½): repo-relative paths and file sets may sync
    transcriptSync: false,   // org knob (Tier 2): capability only — per-device consent still gates
    collabMcp: false,        // org knob (Collab): serve project context to the member's own Claude
  },
  titling: {
    apiKey: '',              // Anthropic key for Haiku session titling (local only)
  },
  napster: {
    apiKey: '',              // Napster Companion API key for the Sami check-in call (local only)
    companionId: '',         // Avatar / companion ID to use (blank = built-in Sami)
    voiceId: '',             // Voice ID (blank = default 'shimmer')
  },
};

// The user's own saved settings, merged onto defaults — WITHOUT the shared
// config overlay. This is what setSettings persists, so config secrets never
// leak into the user's settings.json.
function readRawSettings() {
  try {
    const raw = JSON.parse(fs.readFileSync(settingsPath(), 'utf8'));
    return {
      ...DEFAULT_SETTINGS,
      ...raw,
      // A hand-edited or half-written file must not hand sync a non-iterable —
      // it would throw mid-payload, and the safe direction is "still private".
      privateSessionIds: (Array.isArray(raw.privateSessionIds) ? raw.privateSessionIds : [])
        .filter((id) => typeof id === 'string' && id),
      sync: { ...DEFAULT_SETTINGS.sync, ...(raw.sync || {}) },
      titling: { ...DEFAULT_SETTINGS.titling, ...(raw.titling || {}) },
      napster: { ...DEFAULT_SETTINGS.napster, ...(raw.napster || {}) },
    };
  } catch (err) {
    // A missing file is a fresh install — nothing has been marked private yet.
    // A corrupt one is different: we cannot know what the member marked, and
    // sync can be switched on by remote config regardless of this file, so
    // falling back to defaults here would quietly share private work.
    if (err && err.code === 'ENOENT') return { ...DEFAULT_SETTINGS };
    return { ...DEFAULT_SETTINGS, privateListUnreadable: true };
  }
}

// First non-empty value, in precedence order.
const firstFilled = (...vals) => {
  for (const v of vals) if (String(v ?? '').trim()) return v;
  return '';
};

// ---- default developer name (zero-setup identity) ----
// If the user never typed a name in Settings, resolve one automatically:
//   1. the team-roster name the backend returned at enrollment (server truth,
//      cached in sync-identity.json)
//   2. the Claude Code account this app audits (~/.claude.json → oauthAccount
//      displayName, else prettified email local-part)
//   3. the OS username
// A Settings value always wins over all of these.

/** "rajeesh.kr-int@napster.com" → "Rajeesh Kr" — same rule as the web's nameFromEmail. */
function prettyFromEmail(email) {
  return String(email || '')
    .split('@')[0]
    .replace(/-int$/, '')
    .split(/[._+-]+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

// ~/.claude.json is large (it carries project history) — parse it once per run.
let cachedClaudeName;
function claudeAccountName() {
  if (cachedClaudeName !== undefined) return cachedClaudeName;
  cachedClaudeName = '';
  try {
    const j = JSON.parse(fs.readFileSync(path.join(os.homedir(), '.claude.json'), 'utf8'));
    const oa = j.oauthAccount || {};
    const typed = String(oa.displayName || '').trim();
    cachedClaudeName = typed && !typed.includes('@') ? typed : prettyFromEmail(oa.emailAddress || typed);
  } catch { /* no Claude account info */ }
  return cachedClaudeName;
}

function defaultDeveloperName() {
  // Roster name from enrollment — tiny file, read fresh so a new enrollment
  // takes effect without a restart.
  try {
    const ident = JSON.parse(fs.readFileSync(path.join(dataDir, 'sync-identity.json'), 'utf8'));
    const rosterName = String(ident.name || '').trim();
    // A member who never set a name carries their email AS the roster name.
    if (rosterName) return rosterName.includes('@') ? prettyFromEmail(rosterName) : rosterName;
  } catch { /* not enrolled */ }
  const fromClaude = claudeAccountName();
  if (fromClaude) return fromClaude;
  try {
    const u = os.userInfo().username;
    return u.charAt(0).toUpperCase() + u.slice(1);
  } catch {
    return '';
  }
}

// What the rest of the app consumes: raw user settings overlaid with the config
// hierarchy, so a member with no keys of their own still gets working defaults.
// Precedence per field: the user's own Settings value  →  the API-fetched config
// (central, `companion-remote.json`)  →  the bundled `companion.config.cjs`  →
// the built-in default. That's why the keys never need to be entered per-person.
function getSettings() {
  const s = readRawSettings();
  const rc = getRemoteConfig() || {};
  const rn = rc.napster || {}, rt = rc.titling || {}, rs = rc.sync || {};
  const cn = companionConfig.napster || {}, ct = companionConfig.titling || {}, cs = companionConfig.sync || {};
  // Zero-setup name: Settings override → roster (enrollment) → Claude account → OS.
  const developerName = firstFilled(s.developerName, defaultDeveloperName());
  return {
    ...s,
    developerName,
    napster: {
      // CENTRAL config wins (API-fetched → bundled), legacy user-saved values
      // only as a last resort: Settings no longer exposes these fields, so a
      // per-user value would be an invisible override nobody can change.
      apiKey: firstFilled(rn.apiKey, cn.apiKey, s.napster.apiKey),
      companionId: firstFilled(rn.companionId, cn.companionId, s.napster.companionId),
      // Voice is central-only, and EMPTY is meaningful: unset means "use the
      // companion's own voice" — a stale user-saved voice must not pin it.
      voiceId: firstFilled(rn.voiceId, cn.voiceId),
    },
    titling: { apiKey: firstFilled(s.titling.apiKey, rt.apiKey, ct.apiKey) },
    sync: (() => {
      // Endpoint resolution: a user's explicit ENVIRONMENT pick (the Settings
      // dropdown) wins; otherwise the team config's environment; either maps
      // through SYNC_ENVIRONMENTS. A raw config `endpoint` acts as a custom
      // override (e.g. a tunnel) when no environment is chosen; legacy
      // user-saved endpoints are the last resort.
      let environment = firstFilled(s.sync.environment, rs.environment, cs.environment);
      let endpoint =
        SYNC_ENVIRONMENTS[environment] ||
        firstFilled(rs.endpoint, cs.endpoint, s.sync.endpoint) ||
        SYNC_ENVIRONMENTS.local;
      // A packaged build has no environment picker on the sign-in screen, so a
      // stale 'local' pick or a legacy localhost endpoint would strand the user
      // with nothing pointing at production. Force production and let the view
      // self-correct — dev builds keep whatever they resolved.
      if (electronApp?.isPackaged && /\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(endpoint)) {
        environment = 'production';
        endpoint = SYNC_ENVIRONMENTS.production;
      }
      return {
        ...s.sync,
        environment,
        endpoint,
        enabled: s.sync.enabled || !!rs.enabled || !!cs.enabled,
        // Enrollment display name falls back to the same auto-resolved name.
        displayName: firstFilled(s.sync.displayName, developerName),
        // What the user actually TYPED (either field), before any machine
        // fallback — the only name ever pushed to the server, so a Claude
        // account or OS-username guess can never overwrite a roster name.
        typedName: firstFilled(s.sync.displayName, s.developerName),
        // Team-wide history floor for the activity backfill (config-managed).
        historyFrom: firstFilled(rs.historyFrom, cs.historyFrom, s.sync.historyFrom),
        // Org-level and server-served ONLY — a member cannot switch these on
        // for themselves and no bundled config can either; revoking lands on
        // every machine at the next fetch. transcriptSync merely enables the
        // capability: the per-device consent gate ships with transcript sync
        // itself, never a server-forced `||` like `enabled` above.
        workDetail: rs.workDetail === true || rs.transcriptSync === true,
        transcriptSync: rs.transcriptSync === true,
        // Collab MCP — same rule: server-served, org-level, off unless the org
        // turned it on. A member cannot enable their own MCP surface.
        collabMcp: rs.collabMcp === true,
        // The server holds a key and answers @ropeteam itself — this device
        // stands down so one question never gets two answers.
        serverAnswersMentions: rs.serverAnswersMentions === true,
      };
    })(),
  };
}

function setSettings(patch) {
  const current = readRawSettings(); // persist the user's own values only
  const merged = { ...current, ...patch };
  if (patch && patch.sync) {
    // Never persist a per-user endpoint anymore — it's config-managed. (Old
    // saved values remain readable as the legacy fallback in getSettings.)
    const { endpoint: _ignored, ...rest } = patch.sync;
    merged.sync = { ...current.sync, ...rest };
  }
  if (patch && patch.titling) merged.titling = { ...current.titling, ...patch.titling };
  if (patch && patch.napster) merged.napster = { ...current.napster, ...patch.napster };
  fs.writeFileSync(settingsPath(), JSON.stringify(merged, null, 2));
  return getSettings(); // return the overlaid view for the UI
}

// ---- Private sessions ----

// Toggle one session and return the new id list. Read-modify-write lives here so
// the renderer never round-trips a whole list it could clobber. Ids from the
// Claude Code transcript filename are stable across rescans and restarts, so a
// mark survives both. Ids for transcripts that no longer exist are kept: a
// transcript can be temporarily unreadable, and dropping an id on that basis
// would silently un-private a session.
function setSessionPrivate(id, isPrivate) {
  const sid = String(id || '').trim();
  const ids = new Set(readRawSettings().privateSessionIds);
  if (sid) {
    if (isPrivate) ids.add(sid); else ids.delete(sid);
    setSettings({ privateSessionIds: [...ids] });
  }
  return [...ids];
}

// ---- Check-ins ----

// `ts`/`source` are for entries ADOPTED from the server (Edo's save_checkin
// tool wrote them there first): keep the server's timestamp, and mark them
// source 'edo' so sync.cjs buildCheckins never round-trips them back up.
function addCheckin({ type, text, ts, source }) {
  const entry = {
    id: crypto.randomUUID(),
    ts: typeof ts === 'string' && !Number.isNaN(Date.parse(ts)) ? ts : new Date().toISOString(),
    type: ['doing', 'blocker', 'win', 'note'].includes(type) ? type : 'note',
    text: String(text || '').trim().slice(0, 4000),
  };
  if (source === 'edo') entry.source = 'edo';
  if (!entry.text) return null;
  fs.appendFileSync(checkinsPath(), JSON.stringify(entry) + '\n');
  return entry;
}

function listCheckins(limit = 200) {
  return readJsonl(checkinsPath(), limit);
}

// ---- Check-in calls (full recorded standup: transcript + Edo's recap) ----
// Unlike the terse check-in lines above, a call keeps the verbatim transcript.
// It's the member's own recorded standup — synced so the manager dashboard can
// replay it (see sync.cjs buildCheckinCalls and docs/SYNC-PROTOCOL.md).

function addCheckinCall({ summary, transcript } = {}) {
  const turns = Array.isArray(transcript)
    ? transcript
        .filter((t) => t && (t.role === 'user' || t.role === 'assistant') && String(t.text || '').trim())
        .map((t) => ({ role: t.role, text: String(t.text).trim().slice(0, 4000) }))
    : [];
  const sum = String(summary || '').trim().slice(0, 4000);
  if (!sum && turns.length === 0) return null;
  const entry = {
    id: crypto.randomUUID(),
    ts: new Date().toISOString(),
    summary: sum,
    transcript: turns,
  };
  fs.appendFileSync(checkinCallsPath(), JSON.stringify(entry) + '\n');
  return entry;
}

function listCheckinCalls(limit = 50) {
  return readJsonl(checkinCallsPath(), limit);
}

// Shared reader for the append-only JSONL stores: newest first, capped.
function readJsonl(file, limit) {
  let lines;
  try {
    lines = fs.readFileSync(file, 'utf8').trim().split('\n');
  } catch {
    return [];
  }
  const out = [];
  for (const line of lines) {
    if (!line.trim()) continue;
    try { out.push(JSON.parse(line)); } catch { /* skip */ }
  }
  out.sort((a, b) => (b.ts || '').localeCompare(a.ts || ''));
  return out.slice(0, limit);
}

module.exports = {
  init, getSettings, setSettings,
  setSessionPrivate,
  getRemoteConfig, setRemoteConfig,
  addCheckin, listCheckins,
  addCheckinCall, listCheckinCalls,
  SYNC_ENVIRONMENTS,
};
