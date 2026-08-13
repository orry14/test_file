'use strict';

// Run: npm run test:titler
//
// The save guard, pinned. A long native-titled session is asked to re-title AND
// summarise, but Haiku routinely returns a summary and no title for a session
// that already reads fine. The summary is the load-bearing field — the card,
// feed and report all read it — so a summary-only reply must still save its
// summary and keep the native title. Agent runs are title-only: a title-less
// save would create an entry that blocks their re-title forever, so they still
// require a title.
const test = require('node:test');
const assert = require('node:assert');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');

const cli = require('./claude-cli.cjs');
const titler = require('./titler.cjs');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-titler-'));
titler.init(tmp);
const cachePath = path.join(tmp, 'title-cache.json');
const entry = (id) => {
  try { return JSON.parse(fs.readFileSync(cachePath, 'utf8')).entries[id] || null; }
  catch { return null; }
};

// Force the CLI available and control the model reply for a single batch.
let nextReply = {};
cli.available = () => true;
cli.runJson = async () => ({ data: nextReply });

const staleMain = (id, lastTs) => ({
  id, agentKind: 'main', project: 'p',
  title: 'Old opening title', needsTitle: false, titleIsOurs: true,
  prompts: 57, seedText: 'seed', subtasks: [],
  firstTs: '2026-08-10T00:00:00.000Z', lastTs,
});

test('one batch: the save guard keeps a summary when the re-title is absent', async () => {
  const sessions = [
    // Stale re-title candidates: model returns summary only vs both.
    staleMain('stale-summary-only', '2026-08-13T10:00:00.000Z'),
    staleMain('stale-both', '2026-08-13T09:00:00.000Z'),
    // A parent carrying two agent runs that both need a title.
    {
      id: 'parent', agentKind: 'main', project: 'p',
      title: 'Parent', needsTitle: false, titleIsOurs: true,
      prompts: 5, seedText: 'seed', subtasks: [],
      firstTs: '2026-08-13T00:00:00.000Z', lastTs: '2026-08-13T08:00:00.000Z',
      agentRuns: [
        { id: 'run-summary-only', kind: 'subagent', needsTitle: true, seedText: 'run seed a' },
        { id: 'run-title', kind: 'subagent', needsTitle: true, seedText: 'run seed b' },
      ],
    },
  ];

  nextReply = {
    'stale-summary-only': { summary: 'Wired the transcript pipeline; now verifying sync.' },
    'stale-both': { title: 'New Title Here', summary: 'Built X, now at Y.' },
    'parent': { summary: 'Reviewed the parent thread.' },
    // Agent run without a title must NOT be saved, or it can never be titled.
    'run-summary-only': { summary: 'A run summary but no title.' },
    'run-title': { title: 'Run Title', summary: 'ok' },
  };

  const res = await titler.refreshTitles(sessions, {});
  assert.ok(!res.skipped, 'batch should run, not skip');

  // The fix: a stale main returning summary-only saves the summary, native title untouched.
  const a = entry('stale-summary-only');
  assert.ok(a, 'summary-only stale main must be saved');
  assert.equal(a.summary, 'Wired the transcript pipeline; now verifying sync.');
  assert.equal(a.title, undefined, 'no title proposed, so none stored — native stays');

  // Both fields present save as-is.
  const b = entry('stale-both');
  assert.equal(b.title, 'New Title Here');
  assert.equal(b.summary, 'Built X, now at Y.');

  // A summary-wanting main with a summary saves it.
  assert.equal(entry('parent').summary, 'Reviewed the parent thread.');

  // Agent run without a title is NOT saved, so it stays a re-title candidate.
  assert.equal(entry('run-summary-only'), null, 'title-less agent run must not create an entry');
  // Agent run with a title is saved.
  assert.equal(entry('run-title').title, 'Run Title');
});

test('a settled summary re-summarises once the session outgrows it, native title untouched', async () => {
  // Fresh module instance so the previous batch's throttle does not gate this one.
  delete require.cache[require.resolve('./titler.cjs')];
  const titler2 = require('./titler.cjs');
  const tmp2 = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-titler2-'));
  titler2.init(tmp2);
  const cachePath2 = path.join(tmp2, 'title-cache.json');
  const entry2 = (id) => {
    try { return JSON.parse(fs.readFileSync(cachePath2, 'utf8')).entries[id] || null; }
    catch { return null; }
  };

  // Two Claude-named mains that already carry OUR summary. `grown` has moved on
  // well past SUMMARY_REFRESH_PROMPTS since it was summarised; `steady` has not.
  fs.writeFileSync(cachePath2, JSON.stringify({
    entries: {
      grown: { summary: 'Set up the initial scaffold.', prompts: 10, summaryPrompts: 10, at: '2026-08-13T00:00:00.000Z' },
      steady: { summary: 'Set up the initial scaffold.', prompts: 20, summaryPrompts: 20, at: '2026-08-13T00:00:00.000Z' },
    },
  }));

  const named = (id, prompts) => ({
    id, agentKind: 'main', project: 'p',
    // Claude Code named it (titleIsOurs false), so the re-title path stays shut.
    title: 'A native name', needsTitle: false, titleIsOurs: false,
    prompts, seedText: 'seed',
    subtasks: [{ label: 'opening step', ts: '2026-08-13T00:00:00.000Z', requests: 1, actions: null }],
    sittings: [{
      startTs: '2026-08-13T09:00:00.000Z', endTs: '2026-08-13T10:00:00.000Z',
      steps: [
        { label: 'latest cheap step A', ts: '2026-08-13T09:50:00.000Z', actions: { files: ['a.ts'], cmds: [], tools: {} } },
        { label: 'latest cheap step B', ts: '2026-08-13T09:59:00.000Z', actions: { files: ['b.ts'], cmds: [], tools: {} } },
      ],
    }],
    firstTs: '2026-08-13T00:00:00.000Z', lastTs: '2026-08-13T10:00:00.000Z',
  });

  nextReply = {
    // Lowercase-first active tense, as Haiku routinely returns it.
    grown: { summary: 'now wiring the transcript pipeline; verifying sync.' },
    // `steady` is not a candidate, so even offered a reply it must be ignored.
    steady: { summary: 'THIS MUST NOT BE SAVED.' },
  };

  const res = await titler2.refreshTitles([named('grown', 20), named('steady', 22)], {});
  assert.ok(!res.skipped, 'batch should run, not skip');

  const g = entry2('grown');
  assert.equal(g.summary, 'Now wiring the transcript pipeline; verifying sync.', 'grown re-summarises, first letter capitalised');
  assert.equal(g.summaryPrompts, 20, 'baseline advances to the current prompt count');
  assert.equal(g.title, undefined, 'no title proposed — the native name stays');

  const s = entry2('steady');
  assert.equal(s.summary, 'Set up the initial scaffold.', 'steady is below the refresh floor — summary untouched');
  assert.equal(s.summaryPrompts, 20, 'steady baseline unchanged');
});
