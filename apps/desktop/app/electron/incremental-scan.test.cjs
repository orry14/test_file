'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

/**
 * The scan is incremental: each file's parse is cached against (mtime, size).
 * Measured on a 2.4GB tree — 9.5s cold, 169ms when nothing changed.
 *
 * The risk it carries is silent wrongness, not breakage, so these tests build a
 * throwaway tree and assert the incremental result equals a from-scratch scan
 * after every kind of change. Dedup is what makes this delicate: requestIds and
 * tool_use ids genuinely appear in more than one file (1,096 and 1,263 on a real
 * tree), so a cached parse cannot simply be trusted — an earlier file may
 * already have claimed its ids.
 */
const MOD = require.resolve('./dataReader.cjs');
const sortDeep = (v) => {
  if (Array.isArray(v)) return v.map(sortDeep);
  if (v && typeof v === 'object') {
    const o = {};
    for (const k of Object.keys(v).sort()) { if (k === '_actions') continue; o[k] = sortDeep(v[k]); }
    return o;
  }
  return v;
};
const freshScan = () => {
  delete require.cache[MOD];
  return JSON.stringify(sortDeep(require(MOD).readAll()));
};

let home, projects, incr;
const line = (o) => JSON.stringify(o) + '\n';
const assistant = (rid, ts, out) => line({
  type: 'assistant', timestamp: ts, requestId: rid,
  message: { id: `msg_${rid}`, role: 'assistant', model: 'claude-opus-4-8',
    content: [{ type: 'tool_use', id: `tu_${rid}`, name: 'Bash', input: { command: 'ls' } }],
    usage: { input_tokens: 10, output_tokens: out, cache_read_input_tokens: 0 } },
});
const human = (ts, text) => line({ type: 'user', timestamp: ts, message: { role: 'user', content: text } });

test.before(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-scan-'));
  projects = path.join(home, '.claude', 'projects', '-Users-x-demo');
  fs.mkdirSync(projects, { recursive: true });
  process.env.HOME = home;
  fs.writeFileSync(path.join(projects, 'a.jsonl'),
    human('2026-07-01T10:00:00.000Z', 'build the thing') + assistant('req_a1', '2026-07-01T10:00:01.000Z', 50));
  // Shares req_a1 with a.jsonl on purpose: the cross-file dedup case.
  fs.writeFileSync(path.join(projects, 'b.jsonl'),
    human('2026-07-01T11:00:00.000Z', 'other work') + assistant('req_a1', '2026-07-01T11:00:01.000Z', 50)
      + assistant('req_b1', '2026-07-01T11:00:02.000Z', 70));
  delete require.cache[MOD];
  incr = require(MOD);
});
test.after(() => { try { fs.rmSync(home, { recursive: true, force: true }); } catch {} });

const agrees = (label) => assert.equal(
  JSON.stringify(sortDeep(incr.readAll())), freshScan(), `${label}: incremental disagreed with a cold scan`);

test('a duplicated requestId across files is counted once', () => {
  const r = incr.readAll();
  const ids = r.records.map((x) => x.requestId).filter(Boolean);
  assert.equal(ids.filter((x) => x === 'req_a1').length, 1, 'req_a1 must be counted exactly once');
  agrees('baseline');
});

test('appending to a file is picked up', () => {
  fs.appendFileSync(path.join(projects, 'a.jsonl'), assistant('req_a2', '2026-07-01T10:05:00.000Z', 90));
  agrees('append');
});

test('a new file is picked up', () => {
  fs.writeFileSync(path.join(projects, 'c.jsonl'),
    human('2026-07-02T09:00:00.000Z', 'third') + assistant('req_c1', '2026-07-02T09:00:01.000Z', 30));
  agrees('add');
});

test('a removed file is forgotten', () => {
  fs.unlinkSync(path.join(projects, 'c.jsonl'));
  agrees('remove');
});

test('rewriting a file to its earlier content restores the earlier result', () => {
  fs.writeFileSync(path.join(projects, 'a.jsonl'),
    human('2026-07-01T10:00:00.000Z', 'build the thing') + assistant('req_a1', '2026-07-01T10:00:01.000Z', 50));
  agrees('rewrite');
});

test('typed words in a session with no billable usage still count', () => {
  // inputs are collected BEFORE the "no requests" guard. Returning early once
  // dropped them, undercounting the member's typed words with no other symptom.
  fs.writeFileSync(path.join(projects, 'd.jsonl'), human('2026-07-03T08:00:00.000Z', 'a b c d e'));
  const r = incr.readAll();
  assert.ok(r.inputs.some((i) => i.words === 5), 'the typed prompt must appear in inputs');
  assert.ok(!r.sessions.some((s) => s.id === 'd'), 'and it must not become a session');
  agrees('inputs-without-usage');
});

/**
 * Transcripts are read in 1MB chunks now, and a 1MB read lands mid-character
 * sooner or later. `buf.toString('utf8', …)` turned that into replacement
 * characters — verified corrupting an emoji at every seam offset — which would
 * have quietly mangled titles and prompts for anyone whose text is not pure
 * ASCII. StringDecoder holds the incomplete bytes until the next chunk.
 */
test('multi-byte characters survive a chunk boundary', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'seam-'));
  const CHUNK = 1 << 20;
  const src = fs.readFileSync(path.join(__dirname, 'dataReader.cjs'), 'utf8');
  const body = src.slice(src.indexOf('function forEachLine'), src.indexOf('function salvageLine'));
  const make = new Function(
    'fs', 'StringDecoder',
    'const READ_CHUNK = 1 << 20; const MAX_LINE_BYTES = 512*1024; const LINE_EDGE = 96*1024;' +
      body + '; return forEachLine;',
  )(fs, require('node:string_decoder').StringDecoder);

  for (const cut of [1, 2, 3]) {
    const f = path.join(dir, `s${cut}.txt`);
    fs.writeFileSync(f, Buffer.concat([
      Buffer.alloc(CHUNK - cut, 0x78), Buffer.from('🚀', 'utf8'), Buffer.from('TAIL\n', 'utf8'),
    ]));
    const got = [];
    make(f, (l) => got.push(l));
    assert.equal(got.length, 1);
    assert.ok(got[0].includes('🚀'), `emoji corrupted when split after ${cut} byte(s)`);
    assert.ok(!got[0].includes('�'), `replacement characters when split after ${cut} byte(s)`);
  }
  fs.rmSync(dir, { recursive: true, force: true });
});
