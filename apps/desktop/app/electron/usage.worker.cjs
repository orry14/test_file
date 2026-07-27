'use strict';

// Off-main-thread transcript scanner. readAll() walks ~/.claude/projects and
// reads every .jsonl synchronously — cheap for a light user, but seconds of
// blocking for a heavy one. Running it on the main process froze the whole app
// (macOS beachball over every page) on each refresh. Here it runs in a worker
// thread, so the main event loop — and thus the UI and IPC — stays responsive.

const { parentPort } = require('worker_threads');
const { readAllCached } = require('./dataReader.cjs');

parentPort.on('message', (msg) => {
  const id = msg && msg.id;
  try {
    // Cached: an unchanged tree skips the full re-parse (see dataReader.cjs).
    const data = readAllCached();
    parentPort.postMessage({ id, ok: true, data });
  } catch (e) {
    parentPort.postMessage({ id, ok: false, error: String((e && e.message) || e) });
  }
});
