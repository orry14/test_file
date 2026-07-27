'use strict';

// Run: npm run test:signals   (node --test, no dependencies)
const test = require('node:test');
const assert = require('node:assert');
const { computeClosureRate, computeDivergenceFlag, sessionClosed, buildSignals } = require('./signals.cjs');

const NOW = Date.parse('2026-07-16T12:00:00Z');
const IN_WINDOW = '2026-07-15T10:00:00Z';   // 1 day ago — counts
const OUT_OF_WINDOW = '2026-06-01T00:00:00Z'; // >14 days ago — ignored
const IN_BASELINE = '2026-06-20T10:00:00Z';   // ~26 days ago — inside the baseline window
const BEFORE_BASELINE = '2026-04-01T00:00:00Z'; // >56 days ago — outside even the baseline

// Minimal session with the fields computeClosureRate / sessionClosed read.
function session(over = {}) {
  return {
    agentKind: 'main',
    firstTs: IN_WINDOW,
    lastTs: IN_WINDOW,
    closure: { finalTodos: null, committed: false },
    subtasks: [],
    ...over,
  };
}

const reviewSubtasks = [{ actions: { skills: ['code-review'], subagents: [] } }];

test('a fully-checked to-do list closes a session', () => {
  assert.equal(sessionClosed(session({ closure: { finalTodos: { total: 3, completed: 3 }, committed: false } })), true);
});

test('a partially-checked list does not close it', () => {
  assert.equal(sessionClosed(session({ closure: { finalTodos: { total: 3, completed: 2 }, committed: false } })), false);
});

test('an empty to-do list does not count as completed', () => {
  assert.equal(sessionClosed(session({ closure: { finalTodos: { total: 0, completed: 0 }, committed: false } })), false);
});

test('a commit closes a session', () => {
  assert.equal(sessionClosed(session({ closure: { finalTodos: null, committed: true } })), true);
});

test('a deliberate review closes a session', () => {
  assert.equal(sessionClosed(session({ subtasks: reviewSubtasks })), true);
});

test('a session with none of the marks stays open', () => {
  assert.equal(sessionClosed(session()), false);
});

test('closure rate is the fraction of recent main sessions that closed', () => {
  const sessions = [
    session({ closure: { finalTodos: { total: 2, completed: 2 }, committed: false } }), // closed
    session({ closure: { finalTodos: null, committed: true } }),                         // closed
    session(),                                                                            // open
    session(),                                                                            // open
  ];
  assert.equal(computeClosureRate(sessions, NOW), 0.5);
});

test('below MIN_TO_JUDGE it declines to judge (undefined, not 0)', () => {
  assert.equal(computeClosureRate([session()], NOW), undefined);
});

test('sessions outside the trailing window are ignored', () => {
  const sessions = [
    session({ firstTs: OUT_OF_WINDOW, lastTs: OUT_OF_WINDOW, closure: { finalTodos: null, committed: true } }),
    session({ firstTs: OUT_OF_WINDOW, lastTs: OUT_OF_WINDOW, closure: { finalTodos: null, committed: true } }),
    session({ closure: { finalTodos: { total: 1, completed: 1 }, committed: false } }),
    session(),
  ];
  // Only the two in-window sessions count: one closed of two → 0.5.
  assert.equal(computeClosureRate(sessions, NOW), 0.5);
});

test('folded agent/workflow transcripts are not the human’s sessions', () => {
  const sessions = [
    session({ agentKind: 'subagent', closure: { finalTodos: null, committed: true } }),
    session({ agentKind: 'workflow', closure: { finalTodos: null, committed: true } }),
    session({ closure: { finalTodos: { total: 1, completed: 1 }, committed: false } }),
    session(),
  ];
  assert.equal(computeClosureRate(sessions, NOW), 0.5);
});

test('buildSignals carries closureRate, null when it cannot judge', () => {
  const sig = buildSignals([session()], NOW);
  assert.ok('closureRate' in sig);
  assert.equal(sig.closureRate, null);
});

// ---- divergenceFlag ----
// Baseline sessions with modest tokens + decent closure (unless overridden);
// current sessions with configurable tokens/closure — mirrors the shape a
// real fortnight-vs-six-weeks comparison would have.
function baselineSession(over = {}) {
  return session({ firstTs: IN_BASELINE, lastTs: IN_BASELINE, tokens: 100_000, closure: { committed: true }, ...over });
}
function currentSession(over = {}) {
  return session({ firstTs: IN_WINDOW, lastTs: IN_WINDOW, ...over });
}

test('flags real divergence: tokens way up per session, closure flat', () => {
  const sessions = [
    baselineSession(), baselineSession(), baselineSession(), // 100k tok, all closed
    currentSession({ tokens: 400_000, closure: { committed: false } }), // 4x tokens, open
    currentSession({ tokens: 400_000, closure: { committed: true } }),  // 4x tokens, closed
  ];
  assert.equal(computeDivergenceFlag(sessions, NOW), true);
});

test('does not flag when closure genuinely improved, even with tokens way up', () => {
  const sessions = [
    // Baseline has real room to improve: 2 of 4 closed (50%).
    baselineSession({ closure: { committed: true } }),
    baselineSession({ closure: {} }),
    baselineSession({ closure: { committed: true } }),
    baselineSession({ closure: {} }),
    // Current: tokens way up, both closed (100% — genuinely better).
    currentSession({ tokens: 400_000, closure: { committed: true } }),
    currentSession({ tokens: 400_000, closure: { committed: true } }),
  ];
  assert.equal(computeDivergenceFlag(sessions, NOW), false);
});

test('does not flag a merely small token increase', () => {
  const sessions = [
    baselineSession(), baselineSession(), baselineSession(),
    currentSession({ tokens: 110_000, closure: { committed: false } }), // +10%, not 1.5x
    currentSession({ tokens: 110_000, closure: { committed: true } }),
  ];
  assert.equal(computeDivergenceFlag(sessions, NOW), false);
});

test('below MIN_TO_JUDGE in the baseline window it declines to judge', () => {
  const sessions = [
    baselineSession(), // only one baseline session
    currentSession({ tokens: 400_000, closure: { committed: false } }),
    currentSession({ tokens: 400_000, closure: { committed: true } }),
  ];
  assert.equal(computeDivergenceFlag(sessions, NOW), undefined);
});

test('below MIN_TO_JUDGE in the current window it declines to judge', () => {
  const sessions = [
    baselineSession(), baselineSession(), baselineSession(),
    currentSession({ tokens: 400_000, closure: { committed: false } }), // only one current session
  ];
  assert.equal(computeDivergenceFlag(sessions, NOW), undefined);
});

test('sessions before the baseline window do not count toward it', () => {
  const sessions = [
    // These are older than even the baseline window — must not pad it out.
    baselineSession({ firstTs: BEFORE_BASELINE, lastTs: BEFORE_BASELINE }),
    baselineSession({ firstTs: BEFORE_BASELINE, lastTs: BEFORE_BASELINE }),
    baselineSession(), // only one genuinely-in-baseline session
    currentSession({ tokens: 400_000, closure: { committed: false } }),
    currentSession({ tokens: 400_000, closure: { committed: true } }),
  ];
  // Baseline has only 1 qualifying session (below MIN_TO_JUDGE) — undefined.
  assert.equal(computeDivergenceFlag(sessions, NOW), undefined);
});

test('buildSignals carries divergenceFlag, null when it cannot judge', () => {
  const sig = buildSignals([session()], NOW);
  assert.ok('divergenceFlag' in sig);
  assert.equal(sig.divergenceFlag, null);
});
