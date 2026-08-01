'use strict';

// Off-main-thread transcript scanner. readAll() walks ~/.claude/projects and
// reads every .jsonl synchronously — cheap for a light user, but seconds of
// blocking for a heavy one. Running it on the main process froze the whole app
// (macOS beachball over every page) on each refresh. Here it runs in a worker
// thread, so the main event loop — and thus the UI and IPC — stays responsive.

const { parentPort } = require('worker_threads');
const { readAllCached, cacheNote } = require('./dataReader.cjs');

// Report the scale of the tree and what the scan cost, once per process and
// then only when it changes materially. A crash report that says "out of
// memory" is not actionable without knowing whether the machine holds 500 files
// or 50,000 — every fix here is sized against that number.
let lastReport = 0;
parentPort.on('message', (msg) => {
  const id = msg && msg.id;
  try {
    // Cached: an unchanged tree skips the full re-parse (see dataReader.cjs).
    const t0 = Date.now();
    const data = readAllCached();
    const ms = Date.now() - t0;
    // A worker has its OWN console, and the log file is written by the main
    // process — so stats have to ride the message home or they go nowhere.
    let stats = null;
    if (ms > 2000 || Date.now() - lastReport > 30 * 60_000) {
      lastReport = Date.now();
      const h = process.memoryUsage();
      stats =
        `scan ${ms}ms · ${data.sessions.length} sessions · ${data.records.length} records · ` +
        `heap ${Math.round(h.heapUsed / 1048576)}MB · rss ${Math.round(h.rss / 1048576)}MB` +
        (cacheNote() ? ` · ${cacheNote()}` : '');
    }
    parentPort.postMessage({ id, ok: true, data, stats });
  } catch (e) {
    parentPort.postMessage({ id, ok: false, error: String((e && e.message) || e) });
  }
});
