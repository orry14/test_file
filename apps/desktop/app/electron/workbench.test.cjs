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
    src.includes('EFFORT_LEVELS.includes(effort) ? { extraArgs: { effort } } : {}'),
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
  assert.deepEqual(evt, {
    type: 'init',
    sessionId: 's1',
    cwd: '/repo',
    model: 'claude-opus-5',
    tools: 2,
    mcpServers: [],
  });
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

test('a stop unwinds the run rather than only detaching from it', () => {
  // The runner drives the SDK now, so there is no process group of our own to
  // signal: interrupt() asks the CLI to stop, and the abort signal is the hard
  // stop behind it. Losing BOTH would leave a run editing files after Stop.
  const stop = SRC.slice(SRC.indexOf('function stop('), SRC.indexOf('function stopAll'));
  assert.ok(stop.includes('interrupt'), 'stop must interrupt the query');
  assert.ok(stop.includes('abort.abort()'), 'stop must have a hard stop behind the interrupt');
});

test('quitting aborts immediately rather than scheduling an escalation', () => {
  // An unref'd timer never fires once the app exits, so stopAll cannot rely on
  // one — otherwise a run keeps editing files with no window and no way to stop.
  const stopAll = SRC.slice(SRC.indexOf('function stopAll'), SRC.indexOf('function activeCount'));
  assert.ok(stopAll.includes('entry.abort.abort()'), 'stopAll must abort, not schedule one');
  assert.ok(!stopAll.includes('setTimeout'), 'stopAll must not defer the kill to a timer');
});

test('the stream is parsed by the SDK, not by hand', () => {
  // Hand-rolled NDJSON buffering is where the utf8-across-chunk-boundaries bug
  // lived: decoding per chunk replaced any multi-byte character straddling the
  // boundary with U+FFFD, and the line still parsed as JSON so it was silent.
  assert.ok(SRC.includes('sdk.query('), 'the runner must drive the SDK');
  assert.ok(!SRC.includes('child.stdout'), 'no hand-rolled stdout parsing');
});

test('the terminal result survives to the end of the stream', () => {
  // The last message carries cost, turns and the session id. Hand-rolled
  // parsing used to drop it when it arrived without a trailing newline; the
  // generator cannot, but the run must still not be finished before it drains.
  const run = SRC.slice(SRC.indexOf('void (async () =>'));
  assert.ok(run.includes('for await (const msg of q) emit(normalize(msg));'), 'must drain the stream');
  assert.ok(run.indexOf('finish(') > run.indexOf('for await'), 'must not finish before draining');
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
test('attached directories outside the project are granted to the run', () => {
  // A file attached from outside the project is a mention pointing at a path
  // the run has no permission to open; it fails as a refused tool call, which
  // reads like nothing to do with attaching it.
  assert.ok(SRC.includes('additionalDirectories: addDirs'), 'runner must grant the dirs');
  assert.ok(
    SRC.includes('Array.isArray(addDirs) && addDirs.length'),
    'an empty list must not be sent at all',
  );
});

test('the granted list comes from main, never the renderer', () => {
  // Same rule as the project allowlist: the renderer may ask, main decides.
  const MAIN = fs.readFileSync(path.join(__dirname, 'main.cjs'), 'utf8');
  assert.ok(MAIN.includes('pickedPaths.has(abs)'), 'must check the path was actually picked');
  assert.ok(MAIN.includes('rememberPicked('), 'must record what the dialog handed out');
});

// ── permission prompts ─────────────────────────────────────────────────────
test('an answer for a run that is gone is refused, not crashed', () => {
  // A window that answers late, or after the run ended, must not resurrect it.
  assert.deepEqual(workbench.answerPermission('nope', '1', 'allow'), { ok: false });
  assert.deepEqual(workbench.answerPermission('nope', '1', 'deny'), { ok: false });
});

test('every path out of a run settles its pending prompts', () => {
  // The model is blocked on the answer. A prompt left unsettled holds an
  // editing subprocess open with nothing on screen to release it.
  for (const fn of ['function stop(', 'function stopAll(']) {
    const body = SRC.slice(SRC.indexOf(fn));
    assert.ok(body.includes('p.settle('), `${fn} must settle pending prompts`);
  }
  const finish = SRC.slice(SRC.indexOf('const finish = (payload)'));
  assert.ok(finish.includes('p.settle('), 'finishing a run must settle pending prompts');
});

test('an unanswered prompt denies rather than waiting for ever', () => {
  // Nobody is necessarily watching: the app can be closed mid-run.
  assert.ok(SRC.includes('PERMISSION_TIMEOUT_MS'), 'a prompt must time out');
  const ask = SRC.slice(SRC.indexOf('function askPermission'), SRC.indexOf('function answerPermission'));
  assert.ok(ask.includes("behavior: 'deny'"), 'the timeout must deny, never allow');
});

test('tool input is previewed, never forwarded whole', () => {
  // Write carries the entire file body; the renderer needs enough to decide.
  assert.ok(SRC.includes('MAX_INPUT_PREVIEW'), 'input must be capped');
  assert.ok(SRC.includes('previewInput(input)'), 'the prompt must send the preview');
});

test('"always" carries the SDK\'s own suggestions or it asks again', () => {
  const fn = SRC.slice(SRC.indexOf('function answerPermission'), SRC.indexOf('function start('));
  assert.ok(fn.includes('updatedPermissions: pending.suggestions'), 'always must persist the grant');
});

// ── the project chip's actions ─────────────────────────────────────────────
test('Show in Finder and Open in terminal are gated on a known project', () => {
  // The renderer names the directory, so without this a stale window could
  // open ANY path on the machine in Finder or a shell — the same reasoning as
  // the run allowlist, applied to two channels that are easy to add without it.
  const MAIN = fs.readFileSync(path.join(__dirname, 'main.cjs'), 'utf8');
  const reveal = MAIN.slice(MAIN.indexOf("ipcMain.handle('project:reveal'"));
  const term = MAIN.slice(MAIN.indexOf("ipcMain.handle('project:openTerminal'"));
  for (const [name, body] of [['reveal', reveal], ['openTerminal', term]]) {
    assert.ok(body.includes('await knownProject(dir)'), `${name} must validate the path`);
    assert.ok(body.includes('if (!ok) return { ok: false }'), `${name} must refuse an unknown path`);
  }
  assert.ok(
    MAIN.includes("execFile('open', ['-a', 'Terminal', ok]"),
    'the terminal path must be an argv entry, never interpolated into a shell string',
  );
});

// ── the diff stat ──────────────────────────────────────────────────────────
// The reading itself, and every way it can fail, is exercised in
// git-stat.test.cjs — that logic lives in git-stat.cjs precisely so it can be
// RUN rather than asserted from source. What belongs here is main's own job:
// deciding which directory is allowed to be read at all.
test('the diff stat is read for a known project only', () => {
  const MAIN = fs.readFileSync(path.join(__dirname, 'main.cjs'), 'utf8');
  const body = MAIN.slice(
    MAIN.indexOf("ipcMain.handle('project:gitStat'"),
    MAIN.indexOf("ipcMain.handle('project:reveal'"),
  );
  assert.ok(body.includes('await knownProject(dir)'), 'must validate the path');
  assert.ok(body.includes('if (!root) return { ok: false }'), 'must refuse an unknown path');
});

test('init carries MCP server status so a failed server is debuggable', () => {
  // A broken MCP server never fails the run (Step 2 probe): the session simply
  // lacks its tools. Without this field that is invisible to the Workbench.
  const evt = workbench.normalize({
    type: 'system',
    subtype: 'init',
    session_id: 's1',
    tools: ['Read', 'Bash'],
    mcp_servers: [
      { name: 'ropeteam', status: 'connected' },
      { name: 'broken', status: 'failed' },
    ],
  });
  assert.equal(evt.type, 'init');
  assert.deepEqual(evt.mcpServers, [
    { name: 'ropeteam', status: 'connected' },
    { name: 'broken', status: 'failed' },
  ]);
});

test('init reports an empty MCP list rather than undefined when none are registered', () => {
  const evt = workbench.normalize({ type: 'system', subtype: 'init', session_id: 's1', tools: [] });
  assert.deepEqual(evt.mcpServers, [], 'none configured must be distinguishable from failed');
});
