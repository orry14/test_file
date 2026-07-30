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

test('only ONE cache is retained, not an assembled copy on top of it', () => {
  // The original held a full assembled result AND rebuilt another before
  // releasing it, so peak heap was two complete scans at the handover — that is
  // what hit the worker's ceiling. The per-file cache replaced it: readAllCached
  // now just delegates, so nothing keeps a second copy of the whole tree.
  assert.ok(!/_scanCache/.test(reader), 'the result-level cache should be gone');
  const fn = reader.slice(reader.indexOf('function readAllCached'), reader.indexOf('function readAllUsage'));
  assert.match(fn, /return readAll\(\);/, 'readAllCached should delegate, not cache a second copy');
});

test('the per-file cache is bounded — vanished files are evicted', () => {
  // Without eviction the map grows for the life of the process as branches are
  // switched and old transcripts are pruned.
  assert.match(reader, /_fileCache\.delete\(/, 'must evict entries for files that are gone');
  assert.match(reader, /_fileCache\.get\(file\)/, 'must look up per file');
  assert.match(reader, /mtimeMs === st\.mtimeMs && hit\.size === st\.size/,
    'a cache hit must require BOTH mtime and size to match');
});

test('a cached parse is re-checked against cross-file dedup before reuse', () => {
  // 1,096 requestIds appear in more than one file on a real tree. Trusting a
  // cached parse blindly would count that usage twice — money, silently wrong.
  assert.match(reader, /claimsSeenIds\(/, 'must check whether an earlier file claimed these ids');
  assert.match(reader, /absorbIds\(/, 'must register a reused parse so later files dedup against it');
});

test('an out-of-memory kill backs off instead of respawning into the same scan', () => {
  assert.match(main, /ERR_WORKER_OUT_OF_MEMORY/, 'the OOM code must be handled by name');
  assert.match(main, /USAGE_OOM_BACKOFF_MS/, 'there must be a backoff');
  assert.match(main, /usageOomUntil/, 'the backoff must gate new scans');
});
