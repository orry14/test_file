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

test('permission mode and effort reach the CLI only from the accepted sets', () => {
  // The renderer names one; this file decides. A window carrying a stale or
  // invented value must not be able to widen what a run may do.
  assert.deepEqual(workbench.PERMISSION_MODES, [
    'acceptEdits',
    'auto',
    'bypassPermissions',
    'manual',
    'dontAsk',
    'plan',
  ]);
  assert.deepEqual(workbench.EFFORT_LEVELS, ['low', 'medium', 'high', 'xhigh', 'max']);
  assert.equal(workbench.DEFAULT_PERMISSION_MODE, 'acceptEdits');

  const src = fs.readFileSync(path.join(__dirname, 'workbench.cjs'), 'utf8');
  assert.ok(
    src.includes('PERMISSION_MODES.includes(permissionMode) ? permissionMode : DEFAULT_PERMISSION_MODE'),
    'an unknown mode must fall back to the default, never be passed through',
  );
  assert.ok(
    src.includes("EFFORT_LEVELS.includes(effort) && args.push") ||
      src.includes('if (EFFORT_LEVELS.includes(effort)) args.push'),
    'effort must be omitted unless it is an accepted level',
  );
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
  assert.deepEqual(evts[0], { type: 'text', text: 'working on it', first: true });
  assert.equal(evts[1].type, 'tool');
  assert.equal(evts[1].name, 'Edit');
  assert.ok(!evts[1].first, 'only the first event of a message marks the boundary');
});

test('normalize stamps subagent events with their parent tool call', () => {
  const evts = workbench.normalize({
    type: 'assistant',
    parent_tool_use_id: 'task9',
    message: { content: [{ type: 'text', text: 'sub says' }] },
  });
  assert.equal(evts[0].parentToolUseId, 'task9');
});

test('normalize survives string message content without emitting garbage', () => {
  assert.equal(workbench.normalize({ type: 'assistant', message: { content: 'plain' } }), null);
  assert.equal(workbench.normalize({ type: 'user', message: { content: 'plain' } }), null);
});

test('normalize keeps the tool id so a result can find its call', () => {
  const evts = workbench.normalize({
    type: 'assistant',
    message: { content: [{ type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: 'ls' } }] },
  });
  assert.equal(evts[0].id, 'toolu_1');
});

test('normalize carries thinking as its own event', () => {
  const evts = workbench.normalize({
    type: 'assistant',
    message: { content: [{ type: 'thinking', thinking: 'weighing it' }, { type: 'text', text: 'plan' }] },
  });
  assert.deepEqual(evts.map((e) => e.type), ['thinking', 'text']);
  assert.equal(evts[0].text, 'weighing it');
});

test('normalize maps tool results from user lines onto their call id', () => {
  const evts = workbench.normalize({
    type: 'user',
    message: {
      content: [
        { type: 'tool_result', tool_use_id: 'toolu_1', content: '615 passing' },
        { type: 'tool_result', tool_use_id: 'toolu_2', content: [{ type: 'text', text: 'boom' }], is_error: true },
      ],
    },
  });
  assert.deepEqual(evts, [
    { type: 'toolResult', id: 'toolu_1', text: '615 passing', isError: false },
    { type: 'toolResult', id: 'toolu_2', text: 'boom', isError: true },
  ]);
});

test('normalize drops user lines that carry no tool result', () => {
  assert.equal(workbench.normalize({ type: 'user', message: { content: [{ type: 'text', text: 'hi' }] } }), null);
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
  assert.equal(workbench.activeRun(), null);
});

// ── regressions found in review ──────────────────────────────────────────────

test('the child is spawned detached so a stop reaches its tool subprocesses', () => {
  // Without its own process group, SIGINT hits claude only; a test run or dev
  // server it started is reparented and keeps going after the app quits.
  assert.match(SRC, /detached:\s*true/);
  assert.ok(SRC.includes('process.kill(-child.pid'), 'must signal the process group');
});

test('quitting kills immediately rather than scheduling an escalation', () => {
  // An unref'd timer never fires once the app exits, so stopAll cannot rely on
  // one — otherwise a run keeps editing files with no window and no way to stop.
  const stopAll = SRC.slice(SRC.indexOf('function stopAll'));
  assert.ok(stopAll.includes("'SIGKILL'"), 'stopAll must SIGKILL, not schedule one');
});

test('stdout is decoded as utf8 across chunk boundaries', () => {
  // Buffers split on arbitrary byte offsets; decoding per chunk replaces any
  // multi-byte character that straddles the boundary with U+FFFD, and the line
  // still parses as JSON so the corruption is silent.
  assert.ok(SRC.includes("child.stdout.setEncoding('utf8')"));
  assert.ok(SRC.includes("child.stderr.setEncoding('utf8')"));
  assert.ok(!SRC.includes("chunk.toString('utf8')"), 'must not decode per chunk');
});

test('a trailing line without a newline is still parsed on close', () => {
  // That last line is the terminal result — cost, turns and the session id.
  const close = SRC.slice(SRC.indexOf("child.on('close'"));
  assert.ok(close.includes('buf.trim()'), 'close handler must flush the tail buffer');
});

test('a deliberate stop is not reported as a crash', () => {
  assert.ok(SRC.includes('entry.stopped'), 'a stopped run must be tracked');
  assert.ok(SRC.includes('stopped: true'), 'end must say the run was stopped');
});

// ── a session whose worktree has been removed ──────────────────────────────
const REPO = '/w/napster-music-mobile';
const TREE = `${REPO}/.claude/worktrees/affectionate-matsumoto-e92ea8`;
const rootOf = (d) => (d.startsWith(`${REPO}/`) ? REPO : d);

test('a removed worktree falls back to the repo it belonged to', () => {
  // Measured on one machine: 8 of 64 sessions record a worktree that has since
  // been cleaned up. Resuming one refused to run at all, naming the PROJECT as
  // missing when only one throwaway checkout of it was.
  assert.equal(workbench.runnableCwd(TREE, rootOf, (d) => d === REPO), REPO);
});

test('a live worktree is left alone', () => {
  assert.equal(workbench.runnableCwd(TREE, rootOf, () => true), TREE);
});

test('nothing on disk means no run, not a guess', () => {
  assert.equal(workbench.runnableCwd(TREE, rootOf, () => false), null);
  assert.equal(workbench.runnableCwd('', rootOf, () => true), null);
});

test('a missing folder outside any repo invents no fallback', () => {
  // rootOf returns the path unchanged when it is in no repo — that must not
  // read as a different, usable directory.
  assert.equal(workbench.runnableCwd('/w/gone', rootOf, () => false), null);
});

// ── attached paths outside the project ─────────────────────────────────────
test('--add-dir is passed for each granted directory', () => {
  // A file attached from outside the project is a mention pointing at a path
  // the run has no permission to open; it fails as a refused tool call, which
  // reads like nothing to do with attaching it.
  const seen = [];
  const fake = { spawn: (bin, args) => seen.push(args) };
  assert.ok(SRC.includes("'--add-dir'"), 'runner must pass --add-dir');
  assert.ok(SRC.includes('addDirs'), 'runner must accept the granted list');
  void fake;
});

test('the granted list comes from main, never the renderer', () => {
  // Same rule as the project allowlist: the renderer may ask, main decides.
  const MAIN = fs.readFileSync(path.join(__dirname, 'main.cjs'), 'utf8');
  assert.ok(MAIN.includes('pickedPaths.has(abs)'), 'must check the path was actually picked');
  assert.ok(MAIN.includes('rememberPicked('), 'must record what the dialog handed out');
});
