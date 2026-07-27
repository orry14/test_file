'use strict';

// Run: npm run test:windows
//
// The history floor has been broken three separate times — once for trails, once
// for sessions, once here for the window aggregates behind the KPI tiles and the
// Top projects table. These aggregates are the worst place to get it wrong: they
// are the biggest numbers on the page, `all` starts at the epoch, and the server
// cannot recompute them, so a miss ships pre-floor spend straight to a manager.
const test = require('node:test');
const assert = require('node:assert');
const { buildWindows } = require('./sync.cjs');

const DAY = 86400000;
const iso = (ms) => new Date(ms).toISOString();

/** A usage record shaped the way dataReader emits them. */
const rec = (ms, project, cost) => ({
  timestamp: iso(ms),
  project,
  cost,
  totalTokens: 30,
  input: 10,
  output: 20,
  cacheRead: 100,
  modelName: 'claude-sonnet-4',
});

const settingsWithFloor = (ms) => ({ sync: { historyFrom: iso(ms) } });

const projectNames = (w) => (w.projects || []).map((p) => p.project || p.name).sort();

test('pre-floor projects never reach the all-time window', () => {
  const now = Date.now();
  const floor = now - 5 * DAY;
  const records = [rec(now - 40 * DAY, 'orangepill', 2576.69), rec(now - 1 * DAY, 'api', 12)];

  const open = buildWindows(records, [], {});
  assert.deepStrictEqual(projectNames(open.all), ['api', 'orangepill']);

  const floored = buildWindows(records, [], settingsWithFloor(floor));
  assert.deepStrictEqual(projectNames(floored.all), ['api'], 'pre-floor project survived `all`');
});

test('a floor inside a rolling window trims it rather than emptying it', () => {
  const now = Date.now();
  const floor = now - 3 * DAY;
  // 5 days back is inside the rolling week but below the floor.
  const records = [rec(now - 5 * DAY, 'old', 500), rec(now - 1 * DAY, 'new', 7)];

  const w = buildWindows(records, [], settingsWithFloor(floor)).week;
  assert.deepStrictEqual(projectNames(w), ['new']);
  assert.strictEqual(Math.round(w.cost), 7, 'pre-floor cost leaked into the week total');
});

test('every window reports the start it actually used', () => {
  const now = Date.now();
  const floor = now - 2 * DAY;
  const w = buildWindows([], [], settingsWithFloor(floor));
  for (const [key, win] of Object.entries(w)) {
    assert.strictEqual(typeof win.fromMs, 'number', `${key} has no fromMs marker`);
    assert.ok(win.fromMs >= floor, `${key} starts ${floor - win.fromMs}ms below the floor`);
  }
});

test('no floor configured leaves the epoch start intact', () => {
  const w = buildWindows([], [], {});
  assert.strictEqual(w.all.fromMs, 0);
});

test('an unparseable floor is ignored rather than clamping everything to now', () => {
  const records = [rec(Date.now() - 2 * DAY, 'api', 5)];
  const w = buildWindows(records, [], { sync: { historyFrom: 'not a date' } });
  assert.deepStrictEqual(projectNames(w.all), ['api']);
});
