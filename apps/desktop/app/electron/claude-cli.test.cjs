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
