'use strict';

// Run: npm run test:cli   (node --test, no dependencies)
const test = require('node:test');
const assert = require('node:assert');
const { extractJson } = require('./claude-cli.cjs');

test('parses a bare object', () => {
  assert.deepStrictEqual(extractJson('{"a":1}').data, { a: 1 });
});

test('ignores prose before and after', () => {
  const r = extractJson('Sure! Here you go:\n{"title":"x"}\nHope that helps.');
  assert.deepStrictEqual(r.data, { title: 'x' });
});

test('handles a fenced block', () => {
  const r = extractJson('```json\n{"steps":["a","b"]}\n```');
  assert.deepStrictEqual(r.data, { steps: ['a', 'b'] });
});

test('does not stop at a brace inside a string value', () => {
  const r = extractJson('{"summary":"fixed the } bug","n":2}');
  assert.deepStrictEqual(r.data, { summary: 'fixed the } bug', n: 2 });
});

test('survives an escaped quote inside a string', () => {
  const r = extractJson('{"t":"he said \\"hi\\" then left"}');
  assert.deepStrictEqual(r.data, { t: 'he said "hi" then left' });
});

test('handles nested objects', () => {
  const r = extractJson('noise {"a":{"b":{"c":3}},"d":[1,{"e":4}]} noise');
  assert.deepStrictEqual(r.data, { a: { b: { c: 3 } }, d: [1, { e: 4 }] });
});

test('parses a top-level array', () => {
  assert.deepStrictEqual(extractJson('[{"a":1},{"b":2}]').data, [{ a: 1 }, { b: 2 }]);
});

test('reports no-json when there is no JSON at all', () => {
  assert.strictEqual(extractJson('I cannot help with that.').error, 'no-json');
});

test('reports unterminated-json on a truncated reply', () => {
  // Real case: the model hit max output mid-object.
  assert.strictEqual(extractJson('{"a":1,"b":{"c":').error, 'unterminated-json');
});

test('reports bad-json on malformed content', () => {
  const r = extractJson("{'a': 1}"); // single quotes are not JSON
  assert.ok((r.error || '').startsWith('bad-json'), `got ${JSON.stringify(r)}`);
});

test('tolerates empty and nullish input', () => {
  assert.strictEqual(extractJson('').error, 'no-json');
  assert.strictEqual(extractJson(undefined).error, 'no-json');
});

const { noteLimitFailure, limited, clearLimit, parseModelEnv } = require('./claude-cli.cjs');

test('a quota reply pauses generation; other failures do not', () => {
  clearLimit();
  noteLimitFailure('timeout');
  noteLimitFailure('exit 1: no output');
  assert.strictEqual(limited(), false);
  noteLimitFailure("You've hit your weekly limit · resets Aug 17 at 8:30am (Asia/Calcutta)");
  assert.strictEqual(limited(), true);
  clearLimit();
  assert.strictEqual(limited(), false);
});

test('the limit folds into authStatus as its own reason', async () => {
  clearLimit();
  noteLimitFailure('Usage limit reached — your limit resets at 9:00am');
  const { authStatus } = require('./claude-cli.cjs');
  const s = await authStatus();
  assert.strictEqual(s.ok, false);
  assert.strictEqual(s.reason, 'limit');
  assert.ok(s.limitMessage.includes('limit'));
  clearLimit();
});

test('ambient provider routing is stripped — the launching terminal must not pick the account', () => {
  const cli = require('./claude-cli.cjs');
  process.env.CLAUDE_CODE_USE_FOUNDRY = '1';
  process.env.ANTHROPIC_FOUNDRY_API_KEY = 'inherited-by-accident';
  try {
    cli.setModelEnv('');
    const env = cli.childEnv();
    assert.strictEqual(env.CLAUDE_CODE_USE_FOUNDRY, undefined);
    assert.strictEqual(env.ANTHROPIC_FOUNDRY_API_KEY, undefined);
    // The explicit Model access setting is the one sanctioned route back in.
    cli.setModelEnv('CLAUDE_CODE_USE_FOUNDRY=1');
    assert.strictEqual(cli.childEnv().CLAUDE_CODE_USE_FOUNDRY, '1');
  } finally {
    delete process.env.CLAUDE_CODE_USE_FOUNDRY;
    delete process.env.ANTHROPIC_FOUNDRY_API_KEY;
    cli.setModelEnv('');
  }
});

test('model env parses KEY=VALUE lines, skipping comments and junk', () => {
  const text = '# my foundry route\nCLAUDE_CODE_USE_FOUNDRY=1\n\nANTHROPIC_FOUNDRY_API_KEY=abc=def\nnot a var\nlower_case=x\nEMPTY=\n';
  assert.deepStrictEqual(parseModelEnv(text), {
    CLAUDE_CODE_USE_FOUNDRY: '1',
    ANTHROPIC_FOUNDRY_API_KEY: 'abc=def',
  });
});

test('explicit model env survives the accidental-key strip', () => {
  const cli = require('./claude-cli.cjs');
  cli.setModelEnv('ANTHROPIC_API_KEY=deliberate\nCLAUDE_CODE_USE_FOUNDRY=1');
  const env = cli.childEnv();
  assert.strictEqual(env.ANTHROPIC_API_KEY, 'deliberate');
  assert.strictEqual(env.CLAUDE_CODE_USE_FOUNDRY, '1');
  cli.setModelEnv('');
  const env2 = cli.childEnv();
  assert.notStrictEqual(env2.ANTHROPIC_API_KEY, 'deliberate');
});

test('the dedicated Anthropic key lands as ANTHROPIC_API_KEY past the strip', () => {
  const cli = require('./claude-cli.cjs');
  process.env.ANTHROPIC_API_KEY = 'inherited-by-accident';
  try {
    cli.setModelEnv('');
    cli.setAnthropicKey('  sk-mine  '); // trimmed
    assert.strictEqual(cli.childEnv().ANTHROPIC_API_KEY, 'sk-mine');
    // Clearing it falls back to the subscription, not the ambient key.
    cli.setAnthropicKey('');
    assert.notStrictEqual(cli.childEnv().ANTHROPIC_API_KEY, 'inherited-by-accident');
  } finally {
    delete process.env.ANTHROPIC_API_KEY;
    cli.setAnthropicKey('');
  }
});

test('an ANTHROPIC_API_KEY line in Model access overrides the dedicated field', () => {
  const cli = require('./claude-cli.cjs');
  cli.setAnthropicKey('sk-dedicated');
  cli.setModelEnv('ANTHROPIC_API_KEY=sk-advanced');
  assert.strictEqual(cli.childEnv().ANTHROPIC_API_KEY, 'sk-advanced');
  cli.setModelEnv('');
  assert.strictEqual(cli.childEnv().ANTHROPIC_API_KEY, 'sk-dedicated');
  cli.setAnthropicKey('');
});
