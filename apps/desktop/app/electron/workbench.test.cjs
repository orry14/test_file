const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const os = require('os');
const workbench = require('./workbench.cjs');

const SRC = fs.readFileSync(path.join(__dirname, 'workbench.cjs'), 'utf8');

test('the cwd invariant: a workbench run never uses the metrics-excluded scratch dir', () => {
  // claude-cli runs generation (stories, titles) in a scratch cwd that
  // dataReader excludes, so summarising work cannot inflate a member's metrics.
  // The Workbench must do the OPPOSITE — run in the real project — or the work
  // it produces becomes invisible to reports. Reintroducing scratchCwd here is
  // the bug this test exists to catch.
  assert.ok(!SRC.includes('scratchCwd'), 'workbench.cjs must not use the scratch cwd');
  assert.ok(!SRC.includes('STORY_SCRATCH_MARKER'), 'workbench.cjs must not use the scratch marker');
});

test('start refuses without an explicit project cwd', () => {
  const res = workbench.start({ prompt: 'hi' });
  assert.equal(res.error, 'Pick a project first.');
  assert.equal(res.runId, undefined);
});

test('start refuses an empty prompt', () => {
  const res = workbench.start({ prompt: '   ', cwd: os.tmpdir() });
  assert.ok(res.error);
});

test('start refuses a cwd that is not a directory', () => {
  const res = workbench.start({ prompt: 'hi', cwd: path.join(os.tmpdir(), 'no-such-dir-xyz') });
  assert.equal(res.error, 'That project folder is missing.');
});

test('normalize maps an init line', () => {
  const evt = workbench.normalize({
    type: 'system',
    subtype: 'init',
    session_id: 's1',
    cwd: '/repo',
    model: 'claude-opus-5',
    tools: ['Read', 'Bash'],
  });
  assert.deepEqual(evt, { type: 'init', sessionId: 's1', cwd: '/repo', model: 'claude-opus-5', tools: 2 });
});

test('normalize drops hook chatter', () => {
  assert.equal(workbench.normalize({ type: 'system', subtype: 'hook_started' }), null);
  assert.equal(workbench.normalize({ type: 'system', subtype: 'hook_response' }), null);
});

test('normalize splits assistant text and tool use', () => {
  const evts = workbench.normalize({
    type: 'assistant',
    message: {
      content: [
        { type: 'text', text: 'working on it' },
        { type: 'tool_use', name: 'Edit', input: { file_path: '/repo/a.ts' } },
      ],
    },
  });
  assert.equal(evts.length, 2);
  assert.deepEqual(evts[0], { type: 'text', text: 'working on it' });
  assert.equal(evts[1].type, 'tool');
  assert.equal(evts[1].name, 'Edit');
});

test('normalize surfaces an auth failure as its own event, not as text', () => {
  // Measured on a real run: the stream COMPLETES on stale credentials, carrying
  // the failure in-band. Without this branch it would render as a chat message.
  const evt = workbench.normalize({
    type: 'assistant',
    error: 'authentication_failed',
    is_api_error_message: true,
    message: { content: [{ type: 'text', text: 'OAuth session expired' }] },
  });
  assert.equal(evt.type, 'auth');
  assert.match(evt.message, /OAuth session expired/);
});

test('normalize maps the terminal result with cost and turns', () => {
  const evt = workbench.normalize({
    type: 'result',
    session_id: 's1',
    is_error: false,
    total_cost_usd: 0.42,
    duration_ms: 1234,
    num_turns: 3,
  });
  assert.deepEqual(evt, {
    type: 'result',
    ok: true,
    sessionId: 's1',
    costUsd: 0.42,
    durationMs: 1234,
    turns: 3,
    error: null,
  });
});

test('normalize reports an errored result without leaking raw upstream text as copy', () => {
  const evt = workbench.normalize({ type: 'result', is_error: true, result: 'boom' });
  assert.equal(evt.ok, false);
  assert.equal(evt.error, 'boom');
});

test('stop on an unknown run is a no-op', () => {
  assert.deepEqual(workbench.stop('nope'), { stopped: false });
});

test('no runs are active at rest', () => {
  assert.equal(workbench.activeCount(), 0);
});
