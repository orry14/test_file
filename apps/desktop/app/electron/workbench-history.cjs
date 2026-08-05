/**
 * Reading a member's own Claude Code history — the sessions list and one
 * session's transcript.
 *
 * This is the member's own machine and their own transcripts, which is exactly
 * what "My feed" already shows them. Nothing here syncs; the server never sees
 * a prompt from this file.
 *
 * NEVER READ A TRANSCRIPT WHOLE. One member's tree is ~200GB because Claude Code
 * stores images as base64 inside the JSONL, and a single line can exceed Node's
 * ~512MB string limit. Both readers stream, cap the line, and keep a bounded
 * window — the same discipline dataReader learned the hard way.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

/** Keep the tail of a conversation; older turns are a scroll-back we don't need. */
const MAX_TURNS = 300;
/** A single line past this is truncated, not buffered — images live here. */
const MAX_LINE_BYTES = 2 * 1024 * 1024;
const CHUNK_BYTES = 1024 * 1024;
/** Assistant text longer than this is trimmed for display. */
const MAX_TEXT = 20000;

/** Every Claude Code project root we know about, including CLAUDE_CONFIG_DIR. */
function projectRoots() {
  const roots = [path.join(os.homedir(), '.claude', 'projects')];
  if (process.env.CLAUDE_CONFIG_DIR) {
    roots.push(path.join(process.env.CLAUDE_CONFIG_DIR, 'projects'));
  }
  return roots.filter((r) => {
    try {
      return fs.statSync(r).isDirectory();
    } catch {
      return false;
    }
  });
}

/** Locate `<sessionId>.jsonl` across the project roots. */
function transcriptPath(sessionId) {
  if (!sessionId || !/^[\w-]+$/.test(sessionId)) return null;
  for (const root of projectRoots()) {
    let dirs = [];
    try {
      dirs = fs.readdirSync(root);
    } catch {
      continue;
    }
    for (const d of dirs) {
      const p = path.join(root, d, `${sessionId}.jsonl`);
      try {
        if (fs.statSync(p).isFile()) return p;
      } catch {
        /* keep looking */
      }
    }
  }
  return null;
}

/** Stream a file line by line with a hard per-line cap. */
function forEachLine(file, onLine) {
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.allocUnsafe(CHUNK_BYTES);
    let carry = '';
    let read;
    while ((read = fs.readSync(fd, buf, 0, CHUNK_BYTES, null)) > 0) {
      carry += buf.toString('utf8', 0, read);
      let nl;
      while ((nl = carry.indexOf('\n')) >= 0) {
        const line = carry.slice(0, nl);
        carry = carry.slice(nl + 1);
        if (line.length && line.length <= MAX_LINE_BYTES) onLine(line);
      }
      // An oversized line (a base64 image) is dropped rather than grown.
      if (carry.length > MAX_LINE_BYTES) carry = '';
    }
    if (carry.trim() && carry.length <= MAX_LINE_BYTES) onLine(carry);
  } finally {
    fs.closeSync(fd);
  }
}

function textOfContent(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((b) => b && b.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text)
    .join('')
    .trim();
}

function toolsOfContent(content) {
  if (!Array.isArray(content)) return [];
  return content
    .filter((b) => b && b.type === 'tool_use')
    .map((b) => ({
      name: b.name || 'tool',
      target:
        (b.input && (b.input.file_path || b.input.command || b.input.pattern || b.input.path)) ||
        '',
    }));
}

/**
 * One session's conversation, oldest → newest, capped at the last MAX_TURNS.
 * Returns `{ turns }` or `{ error }` — never throws.
 */
function transcript(sessionId) {
  const file = transcriptPath(sessionId);
  if (!file) return { error: 'That session is not on this machine.' };
  const turns = [];
  const push = (t) => {
    turns.push(t);
    if (turns.length > MAX_TURNS) turns.shift();
  };
  try {
    forEachLine(file, (line) => {
      let d;
      try {
        d = JSON.parse(line);
      } catch {
        return;
      }
      if (!d || (d.type !== 'user' && d.type !== 'assistant')) return;
      // Sidechain entries are subagent chatter, not the member's conversation.
      if (d.isSidechain) return;
      const msg = d.message || {};
      const text = textOfContent(msg.content);
      const tools = d.type === 'assistant' ? toolsOfContent(msg.content) : [];
      if (!text && tools.length === 0) return;
      // A tool RESULT arrives as a user turn; it is machine output, not typing.
      if (d.type === 'user' && Array.isArray(msg.content)) {
        const onlyResults = msg.content.every((b) => b && b.type === 'tool_result');
        if (onlyResults) return;
      }
      push({
        role: d.type,
        text: text.slice(0, MAX_TEXT),
        tools,
        ts: d.timestamp || null,
      });
    });
  } catch (e) {
    return { error: `Could not read that session (${e?.message || e}).` };
  }
  return { turns };
}

module.exports = { transcript, transcriptPath, MAX_TURNS };
