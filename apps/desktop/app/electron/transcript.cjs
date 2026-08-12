'use strict';

// Tier 2 — the conversation leaves the machine only when the org turned
// transcript sync on, and consent is ON BY DEFAULT under that knob (ruled by
// Edo): a member turns it OFF per device in Settings, and nothing uploads
// from an opted-out machine. History ships back to the org's historyFrom
// floor — keyed on LAST activity, like every floor in the product — so the
// chat Work timeline can show what My feed shows. Code SHIPS in turns (ruled
// 12 Aug), secrets redacted at the source. What never serializes: thinking
// blocks, tool inputs and outputs, images and every other non-text block. A
// turn the redactor throws on ships as [redaction failed], never unredacted.

const fs = require('fs');
const path = require('path');
const { redact } = require('./redact.cjs');
const { forEachLine, isInjection, resolveProjectDirs } = require('./dataReader.cjs');

const MAX_TURN_CHARS = 16000;
const MAX_TURNS = 500;
const HEAD_TURNS = 50;
// A session syncs its turns only once it has been idle this long — the window
// in which the private toggle still keeps the whole conversation home.
const IDLE_BEFORE_SYNC_MS = 10 * 60 * 1000;
const POST_BUDGET_BYTES = 512 * 1024;
// Mirrors the server's per-envelope session cap — a session past it waits for
// the next tick; a session the server silently dropped would lose its turns
// forever once the cursor advanced.
const MAX_SESSIONS_PER_POST = 40;

let dataDir = null;
function init(userDataPath) {
  dataDir = userDataPath;
}
const cursorPath = () => path.join(dataDir, 'transcript-cursor.json');

function readCursors() {
  try {
    return JSON.parse(fs.readFileSync(cursorPath(), 'utf8'));
  } catch {
    return {};
  }
}
function writeCursors(cursors) {
  try {
    fs.writeFileSync(cursorPath(), JSON.stringify(cursors));
  } catch {
    /* best effort — the server dedupes by uuid either way */
  }
}

function textOf(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((b) => b && b.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text)
    .join('\n');
}

const hasToolResult = (c) => Array.isArray(c) && c.some((b) => b && b.type === 'tool_result');

function findSessionFile(sessionId) {
  if (!/^[\w.-]+$/.test(String(sessionId))) return null; // never a path fragment
  for (const root of resolveProjectDirs()) {
    let entries = [];
    try {
      entries = fs.readdirSync(root, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      const f = path.join(root, e.name, `${sessionId}.jsonl`);
      if (fs.existsSync(f)) return f;
    }
  }
  return null;
}

/** One line → one shippable turn, or null. Exported for the golden tests. */
function turnFromLine(line) {
  let obj;
  try {
    obj = JSON.parse(line);
  } catch {
    return null; // oversized/salvaged lines (image payloads) never serialize
  }
  if (!obj || !obj.uuid || obj.isSidechain || obj.isMeta) return null;
  const msg = obj.message;
  if (!msg || typeof msg !== 'object') return null;
  let role = null;
  if (obj.type === 'user' && msg.role === 'user' && !hasToolResult(msg.content)) role = 'user';
  else if (obj.type === 'assistant' && msg.role === 'assistant') role = 'assistant';
  if (!role) return null;
  let raw = textOf(msg.content).trim();
  if (!raw) return null;
  if (role === 'user') {
    // The transcript records plenty under role:user the member never typed —
    // slash-command wrappers, bang-command stdout, system reminders, resume
    // summaries. dataReader's injection filter already names them; a turn it
    // refuses is not conversation. Reminders glued to a real prompt strip.
    raw = raw.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim();
    if (!raw || isInjection(raw)) return null;
  }
  let text;
  try {
    text = redact(raw).slice(0, MAX_TURN_CHARS);
  } catch {
    text = '[redaction failed]';
  }
  if (!text) return null;
  return { uuid: String(obj.uuid), ts: String(obj.timestamp || ''), role, text };
}

/** Every shippable turn of one session, oldest first, explicitly truncated. */
function readTurns(sessionId) {
  const file = findSessionFile(sessionId);
  if (!file) return { turns: [], omittedTurns: 0 };
  const turns = [];
  forEachLine(file, (line) => {
    const t = turnFromLine(line);
    if (t) turns.push(t);
  });
  if (turns.length <= MAX_TURNS) return { turns, omittedTurns: 0 };
  // First HEAD + latest tail, and the count of what fell out — a truncated
  // conversation must never read as a complete one.
  return {
    turns: [...turns.slice(0, HEAD_TURNS), ...turns.slice(turns.length - (MAX_TURNS - HEAD_TURNS))],
    omittedTurns: turns.length - MAX_TURNS,
  };
}

/** The wire consentAt when the member never clicked accept — consent under
 *  the org knob is the default, and only an explicit opt-out stops it. */
const DEFAULT_CONSENT = '1970-01-01T00:00:00.000Z';

/**
 * The next transcript payload: newest sessions first, each resumed after the
 * last uuid the server already has, drained across ticks under a byte budget.
 * Only under the org knob, never from an opted-out device, never below the
 * history floor, only after the idle window, never private ones. Returns
 * null when there is nothing to send.
 */
function buildTranscriptBatch(sessions, privateIds, settings, now = Date.now()) {
  if (!(settings && settings.sync && settings.sync.transcriptSync)) return null;
  if (settings.transcriptOptOut === true) return null;
  const consentAt = settings.transcriptConsentAt || DEFAULT_CONSENT;
  // The org's history floor — same date the rest of sync clips at, keyed on
  // LAST activity (sessions span weeks; a floor on first activity drops one
  // still being worked today).
  const floorRaw = settings.sync.historyFrom;
  const floorMs = floorRaw ? Date.parse(floorRaw) : NaN;
  const cursors = readCursors();
  // A session marked private forgets its cursor too: if it is ever unmarked,
  // everything re-uploads from the start — the server holds nothing anymore.
  let cursorsDirty = false;
  for (const id of privateIds) {
    if (cursors[id] !== undefined) {
      delete cursors[id];
      cursorsDirty = true;
    }
  }
  if (cursorsDirty) writeCursors(cursors);
  const out = [];
  let bytes = 0;
  const eligible = (sessions || [])
    .filter((s) => (s.agentKind || 'main') === 'main')
    .filter((s) => !privateIds.has(s.id))
    .filter((s) => {
      if (!Number.isFinite(floorMs)) return true;
      const t = Date.parse(s.lastTs || s.firstTs || '');
      return Number.isNaN(t) || t >= floorMs;
    })
    .filter((s) => s.lastTs && now - new Date(s.lastTs).getTime() >= IDLE_BEFORE_SYNC_MS)
    .sort((a, b) => (b.lastTs || '').localeCompare(a.lastTs || ''));
  for (const s of eligible) {
    if (bytes >= POST_BUDGET_BYTES || out.length >= MAX_SESSIONS_PER_POST) break;
    const cursor = typeof cursors[s.id] === 'string' ? { uuid: cursors[s.id] } : cursors[s.id];
    // Unchanged file since the last commit → nothing new; skip the parse. A
    // stat miss falls through to the full read — the server dedupes by uuid.
    const file = findSessionFile(s.id);
    if (!file) continue;
    let stat = null;
    try {
      stat = fs.statSync(file);
    } catch {
      continue;
    }
    if (cursor && cursor.mtimeMs === stat.mtimeMs && cursor.size === stat.size) continue;
    const { turns, omittedTurns } = readTurns(s.id);
    if (!turns.length) continue;
    let from = 0;
    if (cursor && cursor.uuid) {
      const at = turns.findIndex((t) => t.uuid === cursor.uuid);
      // Cursor uuid gone (truncation shifted the window) → resend the window;
      // the server upserts by uuid, so a resend is never a duplicate.
      from = at >= 0 ? at + 1 : 0;
    }
    const fresh = turns.slice(from);
    if (!fresh.length) continue;
    const entry = {
      sessionId: s.id,
      project: s.projectName || s.project,
      startedAt: s.firstTs,
      omittedTurns,
      turns: [],
    };
    for (const t of fresh) {
      const size = t.text.length + 120;
      if (bytes + size > POST_BUDGET_BYTES && entry.turns.length) break;
      entry.turns.push(t);
      bytes += size;
    }
    // The freshness stat commits only when this send drains the session —
    // a budget-cut tail must re-read next tick, not be skipped as unchanged.
    if (entry.turns.length === fresh.length) {
      entry._stat = { mtimeMs: stat.mtimeMs, size: stat.size };
    }
    if (entry.turns.length) out.push(entry);
  }
  if (!out.length) return null;
  return { consentAt, sessions: out };
}

/**
 * After a POST: advance cursors ONLY for sessions the server says it stored —
 * an ack that stored nothing (org knob raced off, key unset) must not eat the
 * turns. The file stat rides along so an unchanged file skips its next parse.
 */
function commitTranscriptBatch(body, storedIds) {
  const stored = storedIds instanceof Set ? storedIds : new Set(storedIds || []);
  const cursors = readCursors();
  for (const s of body.sessions) {
    if (!stored.has(s.sessionId)) continue;
    const last = s.turns[s.turns.length - 1];
    if (last) {
      cursors[s.sessionId] = { uuid: last.uuid, ...(s._stat || {}) };
    }
  }
  writeCursors(cursors);
}

module.exports = {
  init,
  buildTranscriptBatch,
  commitTranscriptBatch,
  readTurns,
  turnFromLine,
  findSessionFile,
};
