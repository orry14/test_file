const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { buildTurns, classifyUserText } = require('./workbench-history.cjs');

const SRC = fs.readFileSync(path.join(__dirname, 'workbench-history.cjs'), 'utf8');

// SessionMessage shapes as documented for the Agent SDK's getSessionMessages().
const user = (content) => ({ type: 'user', uuid: 'u', session_id: 's', message: { content } });
const assistant = (content) => ({
  type: 'assistant',
  uuid: 'a',
  session_id: 's',
  message: { content },
});
const sub = (type, text, parentToolUseId) => ({
  type,
  uuid: 'x',
  session_id: 's',
  parent_tool_use_id: parentToolUseId,
  message: { content: [{ type: 'text', text }] },
});

test('reads history through the official SDK, not a hand-rolled parser', () => {
  // The vendor owns the on-disk format and points at these functions for
  // exactly this job, so a format change is theirs to absorb, not ours to
  // discover in production.
  assert.ok(SRC.includes("require('@anthropic-ai/claude-agent-sdk')"));
  assert.ok(SRC.includes('listSessions'));
  assert.ok(SRC.includes('getSessionMessages'));
});

test('paging is bounded regardless of session size', () => {
  // Claude Code stores images as base64 inside the transcript; one member's
  // tree is ~200GB. Reading a whole session must never be possible.
  assert.ok(SRC.includes('MAX_MESSAGES'), 'must cap retained messages');
  assert.ok(SRC.includes('MAX_PAGES'), 'must cap how far it pages');
  assert.ok(SRC.includes('kept.splice('), 'must drop the head as it pages');
});

test('a prompt and a reply become two turns', () => {
  const turns = buildTurns([
    user('fix the build'),
    assistant([{ type: 'text', text: 'on it' }]),
  ]);
  assert.deepEqual(
    turns.map((t) => [t.role, t.text]),
    [
      ['user', 'fix the build'],
      ['assistant', 'on it'],
    ],
  );
});

test('a tool result attaches to the call that produced it', () => {
  // It is SHOWN, not dropped — but on its own tool call, so machine output
  // never appears in the member's voice.
  const turns = buildTurns([
    assistant([
      { type: 'text', text: 'checking' },
      { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'pnpm test' } },
    ]),
    user([{ type: 'tool_result', tool_use_id: 't1', content: '615 passing' }]),
  ]);
  assert.equal(turns.length, 1, 'the result is not a separate user turn');
  const tool = turns[0].tools[0];
  assert.equal(tool.name, 'Bash');
  assert.equal(tool.target, 'pnpm test');
  assert.equal(tool.result.text, '615 passing');
  assert.equal(tool.result.isError, false);
});

test('a failed tool result is marked as an error', () => {
  const turns = buildTurns([
    assistant([{ type: 'tool_use', id: 't1', name: 'Bash', input: {} }]),
    user([{ type: 'tool_result', tool_use_id: 't1', content: 'boom', is_error: true }]),
  ]);
  assert.equal(turns[0].tools[0].result.isError, true);
});

test('a tool result carried as content blocks is flattened', () => {
  const turns = buildTurns([
    assistant([{ type: 'tool_use', id: 't1', name: 'Read', input: { file_path: '/a.ts' } }]),
    user([
      {
        type: 'tool_result',
        tool_use_id: 't1',
        content: [{ type: 'text', text: 'file body' }],
      },
    ]),
  ]);
  assert.equal(turns[0].tools[0].result.text, 'file body');
});

test('subagent turns nest under the Task that spawned them', () => {
  // parent_tool_use_id is what makes this possible; without it subagent work
  // would either interleave with the member's conversation or be dropped.
  const turns = buildTurns([
    assistant([{ type: 'tool_use', id: 'task1', name: 'Task', input: {} }]),
    sub('assistant', 'searched 40 files', 'task1'),
    sub('assistant', 'found the cause', 'task1'),
    user([{ type: 'tool_result', tool_use_id: 'task1', content: 'done' }]),
  ]);
  assert.equal(turns.length, 1, 'subagent turns are not top-level');
  const task = turns[0].tools[0];
  assert.equal(task.name, 'Task');
  assert.deepEqual(task.subTurns.map((s) => s.text), ['searched 40 files', 'found the cause']);
  assert.equal(task.result.text, 'done');
});

test('a real prompt in the same message as tool results is still shown', () => {
  const turns = buildTurns([
    assistant([{ type: 'tool_use', id: 't1', name: 'Read', input: {} }]),
    user([
      { type: 'tool_result', tool_use_id: 't1', content: 'ok' },
      { type: 'text', text: 'now also check the tests' },
    ]),
  ]);
  const userTurn = turns.find((t) => t.role === 'user');
  assert.equal(userTurn.text, 'now also check the tests');
  assert.equal(turns[0].tools[0].result.text, 'ok');
});

test('thinking is captured separately from the reply', () => {
  const turns = buildTurns([
    assistant([
      { type: 'thinking', thinking: 'weighing options' },
      { type: 'text', text: 'here is the plan' },
    ]),
  ]);
  assert.equal(turns[0].thinking, 'weighing options');
  assert.equal(turns[0].text, 'here is the plan');
});

test('an empty session yields no turns rather than throwing', () => {
  assert.deepEqual(buildTurns([]), []);
  assert.deepEqual(buildTurns(null), []);
});

// Claude Code writes its own machinery into the transcript as USER lines.
// Shapes below are copied verbatim from real transcripts on this machine.
test('a slash command reads as a command, not as something the member said', () => {
  const t = classifyUserText(
    '<command-name>/compact</command-name>\n            <command-message>compact</command-message>\n            <command-args></command-args>',
  );
  assert.equal(t.role, 'command');
  assert.equal(t.name, '/compact');
  assert.equal(t.args, '');
});

test('a command keeps its arguments', () => {
  const t = classifyUserText(
    '<command-name>/model</command-name><command-message>model</command-message><command-args>claude-opus-5</command-args>',
  );
  assert.equal(t.name, '/model');
  assert.equal(t.args, 'claude-opus-5');
});

test("a command's stdout attaches to the command above it", () => {
  const turns = buildTurns([
    { type: 'user', message: { content: '<command-name>/compact</command-name><command-args></command-args>' } },
    { type: 'user', message: { content: '<local-command-stdout>Compacted </local-command-stdout>' } },
  ]);
  assert.equal(turns.length, 1, 'output is not a turn of its own');
  assert.equal(turns[0].role, 'command');
  assert.equal(turns[0].output, 'Compacted');
});

test('the local-command caveat is dropped but the real words survive', () => {
  // The caveat is boilerplate the member never wrote; the prompt beside it is.
  const t = classifyUserText(
    '<local-command-caveat>Caveat: The messages below were generated by the user while running local commands. DO NOT respond to these.</local-command-caveat>\nfix the failing test',
  );
  assert.deepEqual([t.role, t.text], ['user', 'fix the failing test']);
  assert.equal(classifyUserText('<local-command-caveat>only noise</local-command-caveat>'), null);
});

test('an injected system reminder never reaches the screen', () => {
  const t = classifyUserText('move it a bit up<system-reminder>injected context</system-reminder>');
  assert.equal(t.text, 'move it a bit up');
  assert.ok(!t.text.includes('system-reminder'));
});

test('an ordinary prompt is untouched', () => {
  assert.deepEqual(classifyUserText('move it a bit up'), {
    role: 'user',
    text: 'move it a bit up',
    ts: null,
  });
});

test('a session loads without being told which project it is in', () => {
  // The transcript FILE lives under the encoded path Claude was launched from,
  // which is not always the cwd the session reports — a worktree session
  // resumed from the repo root (or the reverse) is stored under the other one.
  // Passing a `dir` that guesses wrong returns an EMPTY transcript rather than
  // an error, so the session opens blank and nothing says why.
  // Measured on 10 real sessions: 10/10 load with no dir, 9/10 with it.
  assert.ok(!SRC.includes('dir ? { dir }'), 'must not pass a guessed dir');
  assert.ok(
    /getSessionMessages\(sessionId, \{\s*limit/.test(SRC),
    'getSessionMessages takes the id and paging only',
  );
});

test('a first prompt is tidied into something readable as a title', () => {
  const { titleOf } = require('./workbench-history.cjs');
  // A custom title is already a title and is used verbatim.
  assert.equal(titleOf({ customTitle: 'Fix the build', summary: 'raw' }), 'Fix the build');
  // A raw prompt arrives with newlines and pasted output.
  assert.equal(
    titleOf({ summary: 'why this\n\n  Undefined symbols   for arm64' }),
    'why this Undefined symbols for arm64',
  );
  // Long ones cut at a word, never mid-word.
  const long = titleOf({ summary: 'a'.repeat(20) + ' ' + 'b'.repeat(80) });
  assert.ok(long.endsWith('…'));
  assert.ok(long.length <= 62, `too long: ${long.length}`);
  assert.equal(titleOf({}), 'Untitled session');
});
