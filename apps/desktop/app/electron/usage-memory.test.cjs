'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const main = fs.readFileSync(path.join(__dirname, 'main.cjs'), 'utf8');
const reader = fs.readFileSync(path.join(__dirname, 'dataReader.cjs'), 'utf8');

/**
 * A member's app crash-looped with:
 *   ERR_WORKER_OUT_OF_MEMORY: Worker terminated due to reaching memory limit
 *
 * A transcript scan costs ~649MB of heap on a 2.4GB tree. Reproduced exactly:
 * a 256MB cap gives that error, 4096MB completes in 7s. Both halves of the fix
 * are asserted from source because the failure only shows up on a machine with
 * enough history, which is never the machine running the tests.
 */
test('the usage worker is given an explicit, generous heap ceiling', () => {
  assert.match(main, /usage\.worker\.cjs'\),\s*\{\s*resourceLimits:/s,
    'worker must be constructed with resourceLimits');
  const m = main.match(/USAGE_WORKER_HEAP_MB\s*=\s*(\d+)/);
  assert.ok(m, 'heap size should be a named constant');
  assert.ok(Number(m[1]) >= 2048, `heap cap ${m[1]}MB is too small for a real transcript tree`);
});

test('the previous scan is released before the next one is built', () => {
  // Holding both meant peak heap was two full scans at the handover.
  const fn = reader.slice(reader.indexOf('function readAllCached'), reader.indexOf('function readAllUsage'));
  const clear = fn.indexOf('_scanCache = null');
  const build = fn.indexOf('readAll()');
  assert.ok(clear !== -1, 'must drop the old cache');
  assert.ok(clear < build, 'must drop the old cache BEFORE rebuilding');
});

test('an out-of-memory kill backs off instead of respawning into the same scan', () => {
  assert.match(main, /ERR_WORKER_OUT_OF_MEMORY/, 'the OOM code must be handled by name');
  assert.match(main, /USAGE_OOM_BACKOFF_MS/, 'there must be a backoff');
  assert.match(main, /usageOomUntil/, 'the backoff must gate new scans');
});
