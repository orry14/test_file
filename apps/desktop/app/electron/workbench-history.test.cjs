const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const history = require('./workbench-history.cjs');

const SRC = fs.readFileSync(path.join(__dirname, 'workbench-history.cjs'), 'utf8');

test('never reads a transcript whole', () => {
  // A member wrote a book with Claude; images are stored as base64 INSIDE the
  // jsonl, so one tree is ~200GB and a single line can exceed Node's string
  // limit. readFileSync here would resurrect that crash.
  assert.ok(!/readFileSync\s*\([^)]*file/.test(SRC), 'must stream, not slurp the transcript');
  assert.ok(SRC.includes('MAX_LINE_BYTES'), 'must cap a single line');
  assert.ok(SRC.includes('turns.shift()'), 'must bound how many turns are kept');
});

test('a bad session id never becomes a path', () => {
  assert.equal(history.transcriptPath('../../etc/passwd'), null);
  assert.equal(history.transcriptPath('a/b'), null);
  assert.equal(history.transcriptPath(''), null);
  assert.equal(history.transcriptPath(null), null);
});

test('an unknown session reports plainly rather than throwing', () => {
  const res = history.transcript('00000000-0000-4000-8000-000000000000');
  assert.equal(res.turns, undefined);
  assert.match(res.error, /not on this machine/);
});

// ── parsing, against a transcript in the real on-disk shape ─────────────────

function withFixture(lines, fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-hist-'));
  const prev = process.env.CLAUDE_CONFIG_DIR;
  try {
    const dir = path.join(root, 'projects', '-tmp-proj');
    fs.mkdirSync(dir, { recursive: true });
    const id = '11111111-2222-4333-8444-555555555555';
    fs.writeFileSync(
      path.join(dir, `${id}.jsonl`),
      lines.map((l) => JSON.stringify(l)).join('\n') + '\n',
    );
    process.env.CLAUDE_CONFIG_DIR = root;
    return fn(id);
  } finally {
    if (prev === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = prev;
    fs.rmSync(root, { recursive: true, force: true });
  }
}

test('reads user prompts and assistant replies in order', () => {
  withFixture(
    [
      { type: 'user', message: { role: 'user', content: 'fix the build' } },
      {
        type: 'assistant',
        message: { role: 'assistant', content: [{ type: 'text', text: 'on it' }] },
      },
    ],
    (id) => {
      const { turns } = history.transcript(id);
      assert.equal(turns.length, 2);
      assert.deepEqual(
        turns.map((t) => [t.role, t.text]),
        [
          ['user', 'fix the build'],
          ['assistant', 'on it'],
        ],
      );
    },
  );
});

test('surfaces tool calls on the assistant turn', () => {
  withFixture(
    [
      {
        type: 'assistant',
        message: {
          role: 'assistant',
          content: [
            { type: 'text', text: 'editing' },
            { type: 'tool_use', name: 'Edit', input: { file_path: '/repo/a.ts' } },
          ],
        },
      },
    ],
    (id) => {
      const { turns } = history.transcript(id);
      assert.equal(turns[0].tools.length, 1);
      assert.equal(turns[0].tools[0].name, 'Edit');
      assert.equal(turns[0].tools[0].target, '/repo/a.ts');
    },
  );
});

test('tool RESULTS are not shown as things the member typed', () => {
  // A tool result comes back as a `user` line; rendering it as a prompt would
  // put machine output in the member's own voice.
  withFixture(
    [
      {
        type: 'user',
        message: { role: 'user', content: [{ type: 'tool_result', content: 'ok' }] },
      },
      { type: 'user', message: { role: 'user', content: 'and now the tests' } },
    ],
    (id) => {
      const { turns } = history.transcript(id);
      assert.equal(turns.length, 1);
      assert.equal(turns[0].text, 'and now the tests');
    },
  );
});

test('subagent sidechains stay out of the conversation', () => {
  withFixture(
    [
      { type: 'user', isSidechain: true, message: { role: 'user', content: 'internal' } },
      { type: 'user', message: { role: 'user', content: 'mine' } },
    ],
    (id) => {
      const { turns } = history.transcript(id);
      assert.deepEqual(turns.map((t) => t.text), ['mine']);
    },
  );
});

test('non-conversation line types are ignored', () => {
  withFixture(
    [
      { type: 'queue-operation', operation: 'x' },
      { type: 'attachment', attachment: {} },
      { type: 'system', content: 'hook fired' },
      { type: 'user', message: { role: 'user', content: 'hello' } },
    ],
    (id) => {
      const { turns } = history.transcript(id);
      assert.equal(turns.length, 1);
    },
  );
});
