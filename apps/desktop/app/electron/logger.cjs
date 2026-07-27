'use strict';

// Lightweight file logger. Tees the main process's console output to a rolling
// file under userData/logs so a teammate hitting an issue (connection hang,
// worker crash, sync failure) can send us the log instead of us guessing.
// Logging must never crash the app — every path is defensive.

const fs = require('fs');
const path = require('path');

const MAX_BYTES = 2 * 1024 * 1024; // rotate at ~2 MB (keeps one .1 backup)
let logFile = null;
let stream = null;
const original = {};

function fmt(args) {
  return args
    .map((a) => {
      if (typeof a === 'string') return a;
      if (a instanceof Error) return a.stack || a.message;
      try { return JSON.stringify(a); } catch { return String(a); }
    })
    .join(' ');
}

function write(level, text) {
  if (!stream) return;
  try { stream.write(`[${new Date().toISOString()}] [${level}] ${text}\n`); } catch { /* ignore */ }
}

function patchConsole() {
  for (const level of ['log', 'info', 'warn', 'error']) {
    if (original[level]) continue;
    original[level] = console[level].bind(console);
    console[level] = (...args) => {
      original[level](...args);
      write(level, fmt(args));
    };
  }
}

// Call once at startup with app.getPath('userData').
function init(userDataDir) {
  try {
    const dir = path.join(userDataDir, 'logs');
    fs.mkdirSync(dir, { recursive: true });
    logFile = path.join(dir, 'ropeteam.log');
    // Rotate a too-big log so the file stays openable and mailable.
    try {
      const st = fs.statSync(logFile);
      if (st.size > MAX_BYTES) fs.renameSync(logFile, logFile + '.1');
    } catch { /* no existing log */ }
    stream = fs.createWriteStream(logFile, { flags: 'a' });
    patchConsole();
    write('info', `=== Ropeteam started (pid ${process.pid}, ${process.platform}) ===`);
  } catch { /* logging is best-effort */ }
}

// Append a line originating from the renderer (crashes, connection errors).
function fromRenderer(level, text) {
  write(`renderer:${level || 'log'}`, String(text || ''));
}

function getPath() { return logFile; }

module.exports = { init, fromRenderer, getPath };
