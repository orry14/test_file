'use strict';

// Run: npm run test:capture
//
// The shot caption used to embed 120 chars of the sub-task's own prompt and
// 60 chars of the raw command line, and synced unredacted. The safe caption
// keeps only the whitelisted build phrase — pinned here so it cannot creep
// back.
const test = require('node:test');
const assert = require('node:assert');
const { safeShotCaption } = require('./shot-caption.cjs');

test('an old ledger caption sheds the prompt and keeps the build phrase', () => {
  const old = 'After: “fix the acme merger due diligence doc before legal sees it” — built via `FOO_TOKEN=sk-abc123 npm run dev`';
  const out = safeShotCaption(old);
  assert.strictEqual(out, 'Built via `npm run dev`');
  assert.ok(!out.includes('acme'), 'prompt text survived');
  assert.ok(!out.includes('sk-abc123'), 'secret survived');
});

test('a caption with no whitelisted phrase ships nothing', () => {
  assert.strictEqual(safeShotCaption('After: “deploy prod” — built via `./deploy.sh --host db.internal`'), undefined);
  assert.strictEqual(safeShotCaption(''), undefined);
  assert.strictEqual(safeShotCaption(null), undefined);
});

test('a raw command becomes just its build phrase', () => {
  assert.strictEqual(safeShotCaption('cd apps/web && vite build --mode staging'), 'Built via `vite build`');
});

test('the safe format is a fixed point', () => {
  const once = safeShotCaption('npm run build');
  assert.strictEqual(safeShotCaption(once), once);
});
