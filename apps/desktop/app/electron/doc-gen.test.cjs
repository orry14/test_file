const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

// doc-gen is a thin loop over sync + claude-cli; both are stubbed through the
// require cache so the gates and the org guard can be exercised without a
// server or a binary.
const state = {
  identity: { orgId: 'org-a', memberId: 'me' },
  prep: { status: 'ok', projectKey: 'alpha', kind: 'prd', prompt: 'P', model: 'claude-opus-4-8', rev: 0 },
  fetches: [],
  pushes: [],
  runResult: { data: { sections: [], changeNote: 'x' } },
  cleaned: 0,
};

const stub = (rel, exports) => {
  const p = require.resolve(rel);
  require.cache[p] = { id: p, filename: p, loaded: true, exports };
};
stub('./sync.cjs', {
  getIdentity: () => state.identity,
  fetchDocEvidence: async (args) => {
    state.fetches.push(args);
    return state.prep;
  },
  pushDoc: async (args) => {
    state.pushes.push(args);
    return { stored: true, rev: (state.prep.rev || 0) + 1 };
  },
});
stub('./claude-cli.cjs', {
  init: () => {},
  available: () => true,
  runJson: async () => {
    // The org guard compares the identity AFTER the run — flip it mid-run here.
    if (state.switchOrgDuringRun) state.identity = { orgId: 'org-b', memberId: 'me' };
    return state.runResult;
  },
  cleanupScratchTranscripts: () => {
    state.cleaned += 1;
  },
});

const docGen = require('./doc-gen.cjs');
const SRC = fs.readFileSync(path.join(__dirname, 'doc-gen.cjs'), 'utf8');

const SETTINGS = { sync: { enabled: true, endpoint: 'https://x' } };
const IDLE = () => Date.now() - 10 * 60 * 1000;

test.beforeEach(() => {
  docGen.reset();
  state.identity = { orgId: 'org-a', memberId: 'me' };
  state.prep = { status: 'ok', projectKey: 'alpha', kind: 'prd', prompt: 'P', model: 'claude-opus-4-8', rev: 0 };
  state.fetches = [];
  state.pushes = [];
  state.switchOrgDuringRun = false;
});

test('never competes with the member: a live session skips the tick', async () => {
  const r = await docGen.refreshDocs({ settings: SETTINGS, lastActivityMs: Date.now() });
  assert.equal(r.skipped, 'active');
  assert.equal(state.fetches.length, 0);
});

test('an idle tick generates the server-picked doc and pushes with CLI provenance', async () => {
  const r = await docGen.refreshDocs({ settings: SETTINGS, lastActivityMs: IDLE() });
  assert.equal(r.generated, true);
  assert.equal(r.target, 'alpha:prd');
  assert.equal(state.pushes.length, 1);
  assert.equal(state.pushes[0].projectKey, 'alpha');
  assert.equal(state.pushes[0].kind, 'prd');
  assert.match(state.pushes[0].model, /\(member CLI\)$/);
  assert.equal(state.cleaned >= 1, true);
  // The very next tick is paced, not another generation.
  const again = await docGen.refreshDocs({ settings: SETTINGS, lastActivityMs: IDLE() });
  assert.equal(again.skipped, 'paced');
});

test('up_to_date rests the loop until new activity', async () => {
  state.prep = { status: 'up_to_date' };
  const activity = IDLE();
  await docGen.refreshDocs({ settings: SETTINGS, lastActivityMs: activity });
  // Same activity level: covered (checked before pacing) — no server call at all.
  const r = await docGen.refreshDocs({ settings: SETTINGS, lastActivityMs: activity });
  assert.equal(r.skipped, 'covered');
  assert.equal(state.fetches.length, 1);
});

test('insufficient rests the loop too — no 30s re-ask forever', async () => {
  state.prep = { status: 'insufficient' };
  const activity = IDLE();
  await docGen.refreshDocs({ settings: SETTINGS, lastActivityMs: activity });
  const r = await docGen.refreshDocs({ settings: SETTINGS, lastActivityMs: activity });
  assert.equal(r.skipped, 'covered');
});

test('an org switch mid-run drops the result instead of signing it into the new org', async () => {
  state.switchOrgDuringRun = true;
  const r = await docGen.refreshDocs({ settings: SETTINGS, lastActivityMs: IDLE() });
  assert.equal(r.generated, false);
  assert.equal(state.pushes.length, 0);
});

test('generateNow skips the idle gate and asks with force for the named doc', async () => {
  const r = await docGen.generateNow({ settings: SETTINGS, projectKey: 'alpha', kind: 'decisions' });
  assert.equal(r.pushed, true);
  assert.equal(state.fetches[0].force, true);
  assert.equal(state.fetches[0].projectKey, 'alpha');
  assert.equal(state.fetches[0].kind, 'decisions');
});

test('runs through claude-cli, whose scratch cwd is excluded from metrics', () => {
  assert.ok(SRC.includes("require('./claude-cli.cjs')"));
  assert.ok(SRC.includes('cleanupScratchTranscripts'));
  assert.ok(!SRC.includes('child_process'));
});
