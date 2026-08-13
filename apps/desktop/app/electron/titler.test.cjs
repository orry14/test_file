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
