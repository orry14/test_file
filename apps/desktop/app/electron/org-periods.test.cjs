const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const sync = require('./sync.cjs');
const { boundOrgAt, scopeItems } = sync;

// A fresh data dir per lifecycle test — init() re-homes every journal path and
// clears the module cache, so tests can't bleed into each other.
const freshDir = (files = {}) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orgscope-'));
  for (const [name, content] of Object.entries(files)) {
    fs.writeFileSync(path.join(dir, name), content);
  }
  sync.init(dir);
  return dir;
};
const identity = (orgId) =>
  JSON.stringify({ memberId: 'm1', orgId, deviceId: 'd1', name: '', email: 'a@b.com' });
const auditLine = (event, extra) => JSON.stringify({ at: extra.at, event, ...extra }) + '\n';

// The confidentiality boundary between a member's orgs: work done while bound
// to one org must never ride a sync into another. These pin the attribution
// rules — by time, sessions by LAST activity, lenient on missing timestamps.

const T1 = Date.parse('2026-08-04T09:00:00Z'); // napster → scaleus
const T2 = Date.parse('2026-08-07T09:00:00Z'); // scaleus → napster
const PERIODS = [
  { orgId: 'napster', from: 0 },
  { orgId: 'scaleus', from: T1 },
  { orgId: 'napster', from: T2 },
];

test('boundOrgAt walks the journal', () => {
  assert.equal(boundOrgAt(T1 - 1, PERIODS), 'napster');
  assert.equal(boundOrgAt(T1, PERIODS), 'scaleus'); // boundary belongs to the new org
  assert.equal(boundOrgAt(T2 - 1, PERIODS), 'scaleus');
  assert.equal(boundOrgAt(T2 + 1, PERIODS), 'napster');
  assert.equal(boundOrgAt(5, []), null); // no journal — nobody's time
});

test('a logged-out gap belongs to nobody', () => {
  const withGap = [{ orgId: 'napster', from: 0 }, { orgId: null, from: T1 }, { orgId: 'napster', from: T2 }];
  assert.equal(boundOrgAt(T1 + 1, withGap), null);
  assert.equal(boundOrgAt(T2 + 1, withGap), 'napster');
});

test('items land only in the org bound when they happened', () => {
  const iso = (ms) => new Date(ms).toISOString();
  const lists = {
    sessions: [
      { id: 'n', lastTs: iso(T1 - 1000) },
      { id: 's', lastTs: iso(T1 + 1000) },
      { id: 'n2', firstTs: iso(T2 + 1000) }, // no lastTs — falls back to firstTs
    ],
    records: [{ timestamp: iso(T1 - 1), v: 1 }, { timestamp: iso(T1 + 1), v: 2 }],
    inputs: [{ timestamp: iso(T2 + 1), words: 3 }],
    checkins: [{ ts: iso(T1 + 60_000), text: 'scaleus standup' }],
    checkinCalls: [{ ts: iso(T1 - 60_000), id: 'call-n' }],
  };
  const nap = scopeItems(lists, PERIODS, 'napster');
  assert.deepEqual(nap.sessions.map((s) => s.id), ['n', 'n2']);
  assert.deepEqual(nap.records.map((r) => r.v), [1]);
  assert.equal(nap.inputs.length, 1);
  assert.equal(nap.checkins.length, 0);
  assert.equal(nap.checkinCalls.length, 1);

  const sca = scopeItems(lists, PERIODS, 'scaleus');
  assert.deepEqual(sca.sessions.map((s) => s.id), ['s']);
  assert.deepEqual(sca.records.map((r) => r.v), [2]);
  assert.equal(sca.inputs.length, 0);
  assert.equal(sca.checkins.length, 1);
  assert.equal(sca.checkinCalls.length, 0);
});

test('a session straddling the switch belongs where it ended', () => {
  const iso = (ms) => new Date(ms).toISOString();
  const s = { id: 'x', firstTs: iso(T1 - 3600e3), lastTs: iso(T1 + 3600e3) };
  assert.equal(scopeItems({ sessions: [s] }, PERIODS, 'scaleus').sessions.length, 1);
  assert.equal(scopeItems({ sessions: [s] }, PERIODS, 'napster').sessions.length, 0);
});

test('unparseable timestamps stay in — live items cannot be proven foreign', () => {
  const lists = { sessions: [{ id: 'live' }], records: [{ v: 1 }], inputs: [], checkins: [], checkinCalls: [] };
  const out = scopeItems(lists, PERIODS, 'scaleus');
  assert.equal(out.sessions.length, 1);
  assert.equal(out.records.length, 1);
});

test('seeding: a never-switched device owns its WHOLE history, not just post-enroll', () => {
  freshDir({
    'sync-identity.json': identity('napster'),
    'audit.jsonl': auditLine('enroll', { at: '2026-06-01T08:00:00Z', orgId: 'napster' }),
  });
  const periods = sync.ensureOrgPeriods();
  assert.deepEqual(periods, [{ orgId: 'napster', from: 0 }]);
  assert.equal(boundOrgAt(Date.parse('2026-01-01T00:00:00Z'), periods), 'napster');
});

test('seeding: switch events give pre-journal history to its rightful owner', () => {
  freshDir({
    'sync-identity.json': identity('scaleus'),
    'audit.jsonl':
      auditLine('enroll', { at: '2026-06-01T08:00:00Z', orgId: 'napster' }) +
      auditLine('switch-org', { at: '2026-08-01T08:00:00Z', fromOrgId: 'napster', orgId: 'scaleus' }),
  });
  const periods = sync.ensureOrgPeriods();
  assert.deepEqual(periods, [
    { orgId: 'napster', from: 0 },
    { orgId: 'scaleus', from: Date.parse('2026-08-01T08:00:00Z') },
  ]);
});

test('a lost journal append heals from the live identity on the next read', () => {
  const dir = freshDir({
    'sync-identity.json': identity('scaleus'), // switched to scaleus…
    'org-periods.json': JSON.stringify([{ orgId: 'napster', from: 0 }]), // …but the append was lost
  });
  const periods = sync.ensureOrgPeriods();
  assert.equal(periods.length, 2);
  assert.equal(periods[1].orgId, 'scaleus');
  // Switch back (identity swaps first, as switchOrg does) must append a REAL
  // boundary rather than deduping away against the healed tail.
  fs.writeFileSync(path.join(dir, 'sync-identity.json'), identity('napster'));
  sync.recordOrgPeriod('napster');
  const healed = sync.ensureOrgPeriods();
  assert.equal(healed.length, 3);
  assert.equal(healed[2].orgId, 'napster');
});

test('logout closes the period while the identity still exists', () => {
  const dir = freshDir({
    'sync-identity.json': identity('napster'),
    'audit.jsonl': auditLine('enroll', { at: '2026-06-01T08:00:00Z', orgId: 'napster' }),
  });
  sync.logout();
  const periods = JSON.parse(fs.readFileSync(path.join(dir, 'org-periods.json'), 'utf8'));
  assert.equal(periods[0].orgId, 'napster');
  assert.equal(periods[0].from, 0); // history still belongs to napster
  assert.equal(periods[periods.length - 1].orgId, null); // gap owned by nobody
});

test('journal appends are clamped monotonic against clock steps', () => {
  freshDir({
    'sync-identity.json': identity('napster'),
    'org-periods.json': JSON.stringify([
      { orgId: 'napster', from: 0 },
      { orgId: 'scaleus', from: Date.now() + 3600e3 }, // written under a fast clock
    ]),
  });
  // Identity says napster, tail says scaleus → heal appends napster, clamped
  // to never precede the (future-stamped) tail.
  const periods = sync.ensureOrgPeriods();
  const tail = periods[periods.length - 1];
  assert.equal(tail.orgId, 'napster');
  assert.ok(tail.from >= periods[periods.length - 2].from);
});

// ---- project → org assignment ----
// Time-based periods say nothing about concurrent work: while bound to one org,
// every project on the machine used to ship there. These pin the project map.

const { scopeToProjects, projectForgetIds, excludedProjectNames, buildSessionSummaries, mergeServerProjectSync, projectSyncMap } = sync;

const projSession = (id, project, orgless = {}) => ({
  id,
  title: `work on ${project}`,
  project,
  projectName: project,
  source: 'code',
  firstTs: new Date(Date.now() - 3600e3).toISOString(),
  lastTs: new Date(Date.now() - 60e3).toISOString(),
  cost: 10,
  tokens: 1000,
  requests: 5,
  subtasks: [{ label: 'a subtask', cost: 5, actions: null }],
  models: { m: { name: 'claude-sonnet-4', cost: 10, tokens: 1000, requests: 5 } },
  sittings: [],
  ...orgless,
});

test('an assigned project syncs only to its org; unassigned follows the binding', () => {
  const settings = { projectSync: { 'comex-api': 'org-b', 'mentorsite-api': 'off' } };
  const lists = {
    sessions: [projSession('s1', 'ropeteam-monorepo'), projSession('s2', 'comex-api'), projSession('s3', 'mentorsite-api')],
    records: [{ project: 'comex-api', timestamp: 'x' }, { project: 'ropeteam-monorepo', timestamp: 'y' }],
    inputs: [{ project: 'mentorsite-api', timestamp: 'z' }],
    checkins: [{ ts: 't' }],
  };
  const a = scopeToProjects(lists, settings, 'org-a');
  assert.deepStrictEqual(a.sessions.map((s) => s.id), ['s1']);
  assert.deepStrictEqual(a.records.map((r) => r.project), ['ropeteam-monorepo']);
  assert.deepStrictEqual(a.inputs, []);
  assert.deepStrictEqual(a.checkins, lists.checkins, 'checkins carry no project and pass through');

  const b = scopeToProjects(lists, settings, 'org-b');
  assert.deepStrictEqual(b.sessions.map((s) => s.id).sort(), ['s1', 's2']);
});

test('no map means no filtering at all', () => {
  const lists = { sessions: [projSession('s1', 'x')], records: [], inputs: [] };
  assert.strictEqual(scopeToProjects(lists, {}, 'org-a').sessions.length, 1);
  assert.strictEqual(scopeToProjects(lists, null, 'org-a').sessions.length, 1);
});

test('reassigning a project retracts its sessions from the org that held them', () => {
  const settings = { projectSync: { 'comex-api': 'org-b', 'dead-project': 'off' } };
  const sessions = [projSession('s1', 'ropeteam-monorepo'), projSession('s2', 'comex-api'), projSession('s3', 'dead-project')];
  assert.deepStrictEqual(projectForgetIds(sessions, settings, 'org-a').sort(), ['s2', 's3']);
  assert.deepStrictEqual(projectForgetIds(sessions, settings, 'org-b'), ['s3']);
  assert.deepStrictEqual(projectForgetIds(sessions, {}, 'org-a'), []);
});

test('the exclusion list names only projects mapped away, lowercased', () => {
  const settings = { projectSync: { 'Comex-API': 'org-b', 'mentorsite-api': 'off', 'mine': 'org-a' } };
  assert.deepStrictEqual(excludedProjectNames(settings, 'org-a'), ['comex-api', 'mentorsite-api']);
  assert.deepStrictEqual(excludedProjectNames(settings, 'org-b'), ['mentorsite-api', 'mine']);
});

test('project retraction and exclusions ride the session_summaries payload', () => {
  const body = buildSessionSummaries(
    [projSession('keep', 'mine')],
    new Set(['private-1']),
    [], [], null,
    { forgetIds: ['gone-1', 'private-1'], excludeProjects: ['comex-api'] },
  );
  assert.deepStrictEqual(body.forgetSessionIds, ['gone-1', 'private-1']);
  assert.deepStrictEqual(body.excludeProjects, ['comex-api']);
  // With scoping active but nothing excluded, the field is an EMPTY LIST, not
  // absent — the server replaces its copy, so this is what clears a revert.
  const emptied = buildSessionSummaries([projSession('keep', 'mine')], new Set(), [], [], null, { forgetIds: [], excludeProjects: [] });
  assert.deepStrictEqual(emptied.excludeProjects, []);
  const bare = buildSessionSummaries([projSession('keep', 'mine')], new Set(), [], [], null);
  assert.ok(!('excludeProjects' in bare), 'no project scoping at all → field absent');
});

// The key space is lowercase everywhere so a rule set as 'ropeteam-api' matches
// a session named 'Ropeteam-API' — otherwise a web edit would never bite.
test('project rules match case-insensitively', () => {
  const settings = { projectSync: { 'comex-api': 'off' } };
  const lists = { sessions: [projSession('s1', 'Comex-API'), projSession('s2', 'Other')], records: [], inputs: [] };
  assert.deepStrictEqual(scopeToProjects(lists, settings, 'org-a').sessions.map((s) => s.id), ['s2']);
  assert.deepStrictEqual(projectForgetIds(lists.sessions, settings, 'org-a'), ['s1']);
});

test('projectSyncMap lowercases and trims keys, dropping blanks', () => {
  assert.deepStrictEqual(
    projectSyncMap({ projectSync: { ' Comex-API ': 'off', 'MINE': 'org-a', '  ': 'off' } }),
    { 'comex-api': 'off', mine: 'org-a' },
  );
  assert.deepStrictEqual(projectSyncMap({}), {});
  assert.deepStrictEqual(projectSyncMap(null), {});
});

// mergeServerProjectSync folds the web-edited routing (served for ONE org as
// 'sync'/'off'/absent) into this device's local map (orgId|'off', plus pins to
// the member's OTHER orgs). Delta is against the previously served map.
test('merge: server sync/off land as this-org pin / off', () => {
  const out = mergeServerProjectSync({}, {}, { a: 'sync', b: 'off' }, 'org-a');
  assert.deepStrictEqual(out, { a: 'org-a', b: 'off' });
});

test('merge: a row the server dropped since the baseline falls back to follow', () => {
  const local = { a: 'org-a', b: 'off' };
  const prev = { a: 'sync', b: 'off' };
  const next = { a: 'sync' }; // b cleared on the web → follow
  assert.deepStrictEqual(mergeServerProjectSync(local, prev, next, 'org-a'), { a: 'org-a' });
});

test('merge: a pin to ANOTHER org is never touched by this org\'s config', () => {
  const local = { a: 'org-b' }; // pinned elsewhere, locally
  // Even if this org's map somehow named it, a delete only fires for a row that
  // is this-org or off — never a cross-org pin.
  assert.deepStrictEqual(mergeServerProjectSync(local, { a: 'sync' }, {}, 'org-a'), { a: 'org-b' });
});

test('merge: a local-only edit not yet pushed survives a refresh', () => {
  const local = { a: 'off' }; // set offline, not in any server map yet
  assert.deepStrictEqual(mergeServerProjectSync(local, {}, {}, 'org-a'), { a: 'off' });
});

test('merge: server wins for a row it still carries', () => {
  const local = { a: 'off' };
  assert.deepStrictEqual(mergeServerProjectSync(local, { a: 'off' }, { a: 'sync' }, 'org-a'), { a: 'org-a' });
});

test('merge: keys normalize to lowercase on both sides', () => {
  const out = mergeServerProjectSync({ 'Keep-Me': 'org-b' }, {}, { 'New-One': 'off' }, 'org-a');
  assert.deepStrictEqual(out, { 'keep-me': 'org-b', 'new-one': 'off' });
});

// A pin to org B is pushed to org A as 'off' (the org-relative truth there);
// that 'off' echoing back must not unpin the project from B — it is this
// device's own translation, not an instruction.
test("merge: a server 'off' echo never destroys a cross-org pin", () => {
  const local = { a: 'org-b' };
  const out = mergeServerProjectSync(local, {}, { a: 'off' }, 'org-a');
  assert.deepStrictEqual(out, { a: 'org-b' });
  // With no pin underneath, the same 'off' lands normally.
  assert.deepStrictEqual(mergeServerProjectSync({}, {}, { a: 'off' }, 'org-a'), { a: 'off' });
});

// The cross-tenant case: org A's map still says 'sync' from before the member
// re-pinned the project to org B. Repointing here would route one client's
// work into another client's org — the pin wins, and the refusal is surfaced
// so the caller re-expresses the truth ('off') to org A.
test("merge: a stale server 'sync' never repoints a cross-org pin, and is reported", () => {
  const { mergeServerProjectSync: merge, projectSyncRefusals } = sync;
  const local = { a: 'org-b' };
  const out = merge(local, { a: 'sync' }, { a: 'sync' }, 'org-a');
  assert.deepStrictEqual(out, { a: 'org-b' });
  assert.deepStrictEqual(projectSyncRefusals(out, { a: 'sync' }, 'org-a'), ['a']);
  // No pin underneath → the same 'sync' lands as a this-org pin, no refusal.
  const clean = merge({}, {}, { a: 'sync' }, 'org-a');
  assert.deepStrictEqual(clean, { a: 'org-a' });
  assert.deepStrictEqual(projectSyncRefusals(clean, { a: 'sync' }, 'org-a'), []);
});

// A dirty row is a local edit the server has not acknowledged — its copy is
// stale by definition, so it may neither win nor delete that row.
test('merge: a dirty row is never overwritten or deleted by a stale server copy', () => {
  const local = { a: 'off', b: 'org-a' };
  const prev = { a: 'sync', b: 'sync' };
  const next = { a: 'sync' }; // stale: push of a='off' and b-deletion not reflected yet
  const out = mergeServerProjectSync(local, prev, next, 'org-a', ['a', 'B']);
  assert.deepStrictEqual(out, { a: 'off', b: 'org-a' }, 'a keeps the local edit, b survives the delete');
  // Even without the dirty mark, a's row is UNCHANGED since last served, so it
  // cannot revert the local edit (three-way). The b-deletion is a real change
  // and still applies.
  const clean = mergeServerProjectSync(local, prev, next, 'org-a');
  assert.deepStrictEqual(clean, { a: 'off' });
});

// The desktop can only push to the BOUND org, so every other org's row goes
// stale the moment a rule is edited while bound elsewhere. An unchanged served
// row therefore carries no new information and must never beat a local value —
// without this, re-binding reverts a global 'off' set from another org and
// ships the project's sessions here.
test("merge: an unchanged served row never beats a local value; changed rows still win", () => {
  const stale = mergeServerProjectSync({ a: 'off' }, { a: 'sync' }, { a: 'sync' }, 'org-a');
  assert.deepStrictEqual(stale, { a: 'off' });
  assert.deepStrictEqual(sync.projectSyncRefusals(stale, { a: 'sync' }, 'org-a'), ['a']);
  // A row with no local value still applies — state-loss recovery, not a conflict.
  assert.deepStrictEqual(mergeServerProjectSync({}, { a: 'sync' }, { a: 'sync' }, 'org-a'), { a: 'org-a' });
  // A CHANGED row is a real web edit and wins over a non-dirty local value.
  assert.deepStrictEqual(mergeServerProjectSync({ a: 'org-a' }, { a: 'sync' }, { a: 'off' }, 'org-a'), { a: 'off' });
});

// Refusals cover the other half of healing: a rule the server never learned
// (legacy local map, or one set while bound elsewhere) gets re-expressed.
test('refusals: any disagreement between the merged truth and the served map is reported', () => {
  const { projectSyncRefusals } = sync;
  assert.deepStrictEqual(projectSyncRefusals({ a: 'org-b' }, {}, 'org-a'), ['a']); // truth 'off' vs follow
  assert.deepStrictEqual(projectSyncRefusals({ a: 'org-a' }, {}, 'org-a'), ['a']); // truth 'sync' vs follow
  assert.deepStrictEqual(projectSyncRefusals({ a: 'off' }, { a: 'off' }, 'org-a'), []);
  assert.deepStrictEqual(projectSyncRefusals({}, {}, 'org-a'), []);
});
