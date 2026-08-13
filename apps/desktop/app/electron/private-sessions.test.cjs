'use strict';

// Run: npm run test:private
//
// The per-session private toggle is the one promise in this app where a bug means
// data leaves the machine, so the exclusion is pinned rather than trusted: not
// just "no row in sessions[]" but "no trace in the aggregates that ride along
// with it" — the model rollup is the easy one to forget, and the heartbeat's live
// block carries a title and a project every ~45s.
const test = require('node:test');
const assert = require('node:assert');
const { buildSessionSummaries, buildHeartbeat, privateIdsFrom } = require('./sync.cjs');

const iso = (ms) => new Date(ms).toISOString();

/** A session shaped the way dataReader emits them. */
const session = (id, { cost = 10, model = 'claude-sonnet-4', project = 'api' } = {}) => ({
  id,
  title: `work on ${project}`,
  project,
  projectName: project,
  source: 'code',
  firstTs: iso(Date.now() - 3600e3),
  lastTs: iso(Date.now() - 60e3),
  cost,
  tokens: 1000,
  requests: 5,
  subtasks: [{ label: 'a subtask', cost: cost / 2, actions: null }],
  models: { [model]: { name: model, cost, tokens: 1000, requests: 5 } },
  sittings: [],
});

test('a private session contributes nothing to the shared payload', () => {
  const sessions = [session('keep-me', { cost: 4 }), session('hide-me', { cost: 96 })];
  const body = buildSessionSummaries(sessions, new Set(['hide-me']), [], [], null);

  assert.deepStrictEqual(body.sessions.map((s) => s.sessionId), ['keep-me']);
  const json = JSON.stringify(body.sessions);
  assert.ok(!json.includes('hide-me'), 'the private session id reached sessions[]');

  // The model rollup is the leak that a "no row in sessions[]" assertion misses:
  // one shared model name whose cost is the shared session's alone.
  assert.strictEqual(body.models.length, 1);
  assert.strictEqual(body.models[0].cost, 4, 'private cost leaked into the model rollup');
  assert.strictEqual(body.models[0].tokens, 1000);
  assert.strictEqual(body.models[0].requests, 5);

  // What a private session IS allowed to say: how many, and how much they cost.
  assert.strictEqual(body.privateSessionCount, 1);
  assert.strictEqual(body.privateTotalCostUsd, 96);
});

test('every private id travels as a forget list, and nothing else does', () => {
  const body = buildSessionSummaries([session('a')], new Set(['b', 'a']), [], [], null);
  assert.deepStrictEqual(body.forgetSessionIds, ['a', 'b'], 'ids missing or unsorted');
  // Ids only — a forget list that carried content would defeat its own purpose.
  for (const id of body.forgetSessionIds) assert.strictEqual(typeof id, 'string');
});

test('an id marked private for a session no longer on disk is still asked to be forgotten', () => {
  const body = buildSessionSummaries([], new Set(['gone']), [], [], null);
  assert.deepStrictEqual(body.forgetSessionIds, ['gone']);
  assert.deepStrictEqual(body.sessions, []);
});

test('the live heartbeat drops a private session instead of naming it', () => {
  const live = session('live-one', { project: 'secret-thing' });
  live.sittings = [{ startTs: iso(Date.now() - 600e3), endTs: iso(Date.now() - 1000), tokens: 50, cost: 1, liveSummary: 'wiring the toggle' }];

  const shared = buildHeartbeat([live]);
  assert.strictEqual(shared.live.sessionId, 'live-one');

  const hidden = buildHeartbeat([live], new Set(['live-one']));
  assert.deepStrictEqual(hidden, {}, 'a private session was still announced as live');
  assert.ok(!JSON.stringify(hidden).includes('secret-thing'));
});

test('the live heartbeat carries the narration, or nothing — never the session title', () => {
  // The wall card reads live.text first, so a title echo here flips the headline
  // off its AI summary on every new prompt until the narration lands. The card's
  // echo-detection is a backstop; the source must never emit the title.
  const withSummary = session('narrated', { project: 'api' });
  withSummary.sittings = [{ startTs: iso(Date.now() - 600e3), endTs: iso(Date.now() - 1000), tokens: 50, cost: 1, liveSummary: 'wiring the toggle' }];
  assert.strictEqual(buildHeartbeat([withSummary]).live.text, 'wiring the toggle');

  const bare = session('pre-narration', { project: 'secret-thing' });
  bare.sittings = [{ startTs: iso(Date.now() - 600e3), endTs: iso(Date.now() - 1000), tokens: 50, cost: 1 }];
  const shared = buildHeartbeat([bare]);
  assert.strictEqual(shared.live.text, '', 'a bare session emitted a title as live.text');
  assert.ok(!JSON.stringify(shared).includes('work on secret-thing'), 'the session title reached the heartbeat');
});

test('the id set is read off settings, and bad input fails closed to empty', () => {
  assert.deepStrictEqual([...privateIdsFrom({ privateSessionIds: ['x', 'y'] })], ['x', 'y']);
  for (const bad of [null, undefined, {}, { privateSessionIds: null }, { privateSessionIds: 'x' }]) {
    assert.strictEqual(privateIdsFrom(bad).size, 0, `${JSON.stringify(bad)} produced ids`);
  }
});

// ── the leaks an audit found after the first pass ──────────────────────────
//
// Excluding a session from sessions[] was never enough. A usage record carries a
// project and a timestamp, so the aggregate and trail builders could not filter
// private work even in principle until dataReader started tagging each record
// with its session id. These pin the worst case: a private session that is the
// ONLY work in its project, where the aggregate IS the session, named and priced.

const { withoutPrivate, buildWindows } = require('./sync.cjs');

const rec = (sessionId, project, cost, model = 'Opus 4') => ({
  timestamp: iso(Date.now() - 600e3),
  sessionId,
  project,
  cost,
  totalTokens: 500000,
  input: 5000,
  output: 9000,
  cacheRead: 486000,
  modelName: model,
});

test('a private session never names its project in the window aggregates', () => {
  const records = [rec('hide-me', 'acme-merger-duediligence', 96), rec('keep-me', 'api', 4)];
  const open = withoutPrivate({ sessions: [], records, inputs: [] }, new Set(['hide-me']));
  const w = buildWindows(open.records, open.inputs, null);

  const json = JSON.stringify(w);
  assert.ok(!json.includes('acme-merger-duediligence'), 'private project name reached the windows');
  assert.ok(!json.includes('hide-me'), 'private session id reached the windows');
  assert.deepStrictEqual((w.today.projects || []).map((p) => p.name), ['api']);
  assert.strictEqual(Math.round(w.today.cost), 4, 'private cost leaked into the window total');
});

test('both model rollups in one payload agree about a private session', () => {
  const sessions = [session('keep-me', { cost: 4 }), session('hide-me', { cost: 96 })];
  const records = [rec('hide-me', 'secret', 96, 'Opus 4'), rec('keep-me', 'api', 4, 'Sonnet 4')];
  const priv = new Set(['hide-me']);
  const open = withoutPrivate({ sessions, records, inputs: [] }, priv);
  const body = buildSessionSummaries(sessions, priv, open.records, open.inputs, null);

  // body.models excluded it from the start; body.windows.*.models is the one that
  // disagreed, and a disagreement between the two is itself the bug.
  const windowModels = (body.windows.today.models || []).map((m) => m.name).sort();
  assert.ok(!windowModels.includes('Opus 4'), `private model survived: ${windowModels}`);
  assert.ok(!JSON.stringify(body.windows).includes('secret'), 'private project reached windows');
});

test('withoutPrivate filters records and inputs by session id, not by project', () => {
  const records = [rec('hide-me', 'shared-project', 96), rec('keep-me', 'shared-project', 4)];
  const inputs = [
    { timestamp: iso(Date.now()), chars: 10, words: 2, project: 'shared-project', sessionId: 'hide-me' },
    { timestamp: iso(Date.now()), chars: 10, words: 2, project: 'shared-project', sessionId: 'keep-me' },
  ];
  const open = withoutPrivate({ sessions: [], records, inputs }, new Set(['hide-me']));

  // Two sessions in ONE project: filtering by project would take both.
  assert.deepStrictEqual(open.records.map((r) => r.sessionId), ['keep-me']);
  assert.deepStrictEqual(open.inputs.map((i) => i.sessionId), ['keep-me']);
});

test('an untagged record is kept — old data must not vanish from a member own totals', () => {
  const untagged = { ...rec('x', 'api', 5), sessionId: undefined };
  const open = withoutPrivate({ sessions: [], records: [untagged], inputs: [] }, new Set(['hide-me']));
  assert.strictEqual(open.records.length, 1);
});

test('no private ids means the lists pass through untouched', () => {
  const records = [rec('a', 'api', 1)];
  const open = withoutPrivate({ sessions: [], records, inputs: [] }, new Set());
  assert.strictEqual(open.records, records, 'should not copy when there is nothing to filter');
});

test('privateIdsFrom ignores a malformed list rather than throwing mid-payload', () => {
  assert.strictEqual(privateIdsFrom({ privateSessionIds: 'not-an-array' }).size, 0);
  assert.strictEqual(privateIdsFrom(null).size, 0);
  assert.strictEqual(privateIdsFrom({ privateSessionIds: ['a', 'b'] }).size, 2);
});

test('a raw ledger caption never reaches the shot payload', () => {
  // Ledgers written before the caption went safe hold the sub-task prompt and
  // the raw command line for up to 200 shots — the boundary rebuilds them.
  const s = session('shot-raw-caption');
  s.shot = {
    ts: iso(Date.now() - 30e3),
    caption: 'After: “rotate the AWS_SECRET=wJalrXUtnFEMI key in prod” — built via `API_KEY=sk-live-9f2 npm run dev`',
    dataUrl: `data:image/jpeg;base64,${'a'.repeat(400)}`,
  };
  const body = buildSessionSummaries([s], new Set(), [], [], null);
  const shot = body.sessions[0].shot;
  assert.strictEqual(shot.caption, 'Built via `npm run dev`');
  const json = JSON.stringify(body);
  assert.ok(!json.includes('AWS_SECRET'), 'prompt text reached the payload');
  assert.ok(!json.includes('sk-live-9f2'), 'secret reached the payload');
});

test('a caption with no build phrase ships without one', () => {
  const s = session('shot-no-phrase');
  s.shot = {
    ts: iso(Date.now() - 30e3),
    caption: 'After: “ship it” — built via `./deploy.sh`',
    dataUrl: `data:image/jpeg;base64,${'a'.repeat(400)}`,
  };
  const body = buildSessionSummaries([s], new Set(), [], [], null);
  assert.strictEqual(body.sessions[0].shot.caption, undefined);
});

test('prompt-derived text stays home whatever the settings claim', () => {
  // shareFullDetail is retired: no setting revives the raw description or the
  // sub-task label. Descriptions are the AI summary or nothing.
  const s = session('no-flag-revival');
  s.description = 'raw first prompt with a client name in it';
  s.seedText = 'seed text is also the prompt';
  s.aiSummary = '';
  s.subtasks = [{ label: 'the sub-task prompt text', cost: 1, actions: null }];
  const body = buildSessionSummaries([s], new Set(), [], [], { sync: { shareFullDetail: true } });
  const json = JSON.stringify(body);
  assert.ok(!json.includes('raw first prompt'), 'description prompt leaked');
  assert.ok(!json.includes('seed text'), 'seed text leaked');
  assert.ok(!json.includes('sub-task prompt'), 'sub-task label leaked');
  assert.strictEqual(body.sessions[0].description, undefined);
  assert.strictEqual(body.sessions[0].subTasks[0].summary, undefined);
});

test('file sets ship only for an opted-in org, repo-relative, outside-repo reduced', () => {
  const os = require('node:os');
  const fs = require('node:fs');
  const path = require('node:path');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-repo-'));
  fs.mkdirSync(path.join(root, '.git'), { recursive: true });

  const mk = (id) => {
    const s = session(id, { project: 'acme-checkout' });
    s.projectPath = root;
    s.files = {
      edited: [path.join(root, 'src/auth/jwt.guard.ts'), '/Users/someone/personal/taxes-2026.xlsx'],
      read: [path.join(root, 'src/auth/otp.store.ts')],
    };
    return s;
  };

  const off = buildSessionSummaries([mk('wd-off')], new Set(), [], [], null);
  assert.strictEqual(off.sessions[0].files, undefined, 'files shipped without the org knob');

  const on = buildSessionSummaries([mk('wd-on')], new Set(), [], [], { sync: { workDetail: true } });
  const f = on.sessions[0].files;
  assert.deepStrictEqual(f.edited, ['src/auth/jwt.guard.ts', 'taxes-2026.xlsx']);
  assert.deepStrictEqual(f.read, ['src/auth/otp.store.ts']);
  const json = JSON.stringify(on);
  assert.ok(!json.includes('/Users/someone'), 'an outside-repo path leaked layout');
  assert.ok(!json.includes(root), 'the absolute repo root leaked');
});

test('a stale session ships no file set even when the org opted in', () => {
  const s = session('wd-stale');
  s.lastTs = iso(Date.now() - 40 * 86400e3);
  s.firstTs = iso(Date.now() - 41 * 86400e3);
  s.files = { edited: ['/tmp/x/a.ts'], read: [] };
  const body = buildSessionSummaries([s], new Set(), [], [], { sync: { workDetail: true } });
  assert.strictEqual(body.sessions[0].files, undefined);
});

test('committed ships as a bare fact, flag or nothing', () => {
  const yes = session('committed-yes');
  yes.closure = { finalTodos: null, committed: true };
  const no = session('committed-no');
  no.closure = { finalTodos: null, committed: false };
  const body = buildSessionSummaries([yes, no], new Set(), [], [], null);
  assert.strictEqual(body.sessions.find((s) => s.sessionId === 'committed-yes').committed, true);
  assert.strictEqual(body.sessions.find((s) => s.sessionId === 'committed-no').committed, undefined);
});

test('a backslash path reduces to its basename instead of shipping whole', () => {
  const s = session('wd-win');
  s.projectPath = null;
  s.files = { edited: ['C:\\Users\\name\\clients\\acme\\src\\a.ts'], read: [] };
  const body = buildSessionSummaries([s], new Set(), [], [], { sync: { workDetail: true } });
  assert.deepStrictEqual(body.sessions[0].files.edited, ['a.ts']);
  assert.ok(!JSON.stringify(body).includes('clients'), 'windows layout leaked');
});
