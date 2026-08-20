import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement as h } from 'react';
import { readFileSync } from 'node:fs';
import { markOverlaps, fileOverlaps, overlapSet } from '../dist/diff/overlap.js';
import { parseUnifiedDiff } from '../dist/diff/parse.js';
import { DiffViewer } from '../dist/diff/DiffViewer.js';

/**
 * Overlap marking and freshness — the two signals a general diff viewer cannot
 * produce. Both are computed from data the caller already holds, so the tests
 * that matter are the honest-failure ones: absent data must never read as
 * "no overlap" or "you are up to date".
 */

const DIFF = parseUnifiedDiff(`diff --git a/src/auth/oauth.ts b/src/auth/oauth.ts
--- a/src/auth/oauth.ts
+++ b/src/auth/oauth.ts
@@ -1 +1 @@
-a
+b
diff --git a/src/unrelated.ts b/src/unrelated.ts
--- a/src/unrelated.ts
+++ b/src/unrelated.ts
@@ -1 +1 @@
-c
+d
`);

const doc = (over) => ({ source: 'local-commit', files: [], truncated: false, ...over });
const render = (d, props = {}) => renderToStaticMarkup(h(DiffViewer, { doc: d, ...props }));
const byPath = (d, p) => d.files.find((f) => f.path === p);

// ── matching and non-matching paths ────────────────────────────────────────

test('marks the file the reader also edited, and leaves the other alone', () => {
  const marked = markOverlaps(DIFF, ['src/auth/oauth.ts']);
  assert.equal(byPath(marked, 'src/auth/oauth.ts').overlapsMine, true);
  assert.equal(byPath(marked, 'src/unrelated.ts').overlapsMine, undefined);
});

test('a non-matching set marks nothing', () => {
  const marked = markOverlaps(DIFF, ['some/other/file.ts']);
  assert.ok(marked.files.every((f) => f.overlapsMine === undefined));
});

test('path noise does not defeat a real match', () => {
  for (const mine of ['./src/auth/oauth.ts', '/src/auth/oauth.ts', '  src/auth/oauth.ts  ']) {
    const marked = markOverlaps(DIFF, [mine]);
    assert.equal(byPath(marked, 'src/auth/oauth.ts').overlapsMine, true, `failed for ${mine}`);
  }
});

test('a near-miss path is NOT a match', () => {
  for (const mine of ['src/auth/oauth.tsx', 'auth/oauth.ts', 'src/auth/OAuth.ts']) {
    const marked = markOverlaps(DIFF, [mine]);
    assert.equal(byPath(marked, 'src/auth/oauth.ts').overlapsMine, undefined, `matched ${mine}`);
  }
});

// ── renames ────────────────────────────────────────────────────────────────

test('a rename matches on the OLD name too — that is the name the reader knows', () => {
  const renamed = doc({
    files: [{ path: 'src/new.ts', previousPath: 'src/old.ts', status: 'renamed',
      added: 1, removed: 1, hunks: [] }],
  });
  assert.equal(markOverlaps(renamed, ['src/old.ts']).files[0].overlapsMine, true);
  assert.equal(markOverlaps(renamed, ['src/new.ts']).files[0].overlapsMine, true);
  assert.equal(markOverlaps(renamed, ['src/other.ts']).files[0].overlapsMine, undefined);
});

// ── missing / unavailable data ─────────────────────────────────────────────

test('absent overlap data leaves the document untouched, not marked "no overlap"', () => {
  for (const mine of [null, undefined, [], new Set()]) {
    const out = markOverlaps(DIFF, mine);
    assert.ok(out.files.every((f) => f.overlapsMine === undefined));
  }
  // Identity is preserved when there is nothing to compare — no needless copy.
  assert.equal(markOverlaps(DIFF, null), DIFF);
});

test('marking never mutates the input document', () => {
  const before = JSON.stringify(DIFF);
  markOverlaps(DIFF, ['src/auth/oauth.ts']);
  assert.equal(JSON.stringify(DIFF), before);
});

test('overlapSet drops empties and normalizes', () => {
  const s = overlapSet(['./a.ts', '', '   ', 'b.ts/', null]);
  assert.deepEqual([...s].sort(), ['a.ts', 'b.ts']);
});

test('fileOverlaps is false for an empty set rather than throwing', () => {
  assert.equal(fileOverlaps({ path: 'a.ts' }, new Set()), false);
  assert.equal(fileOverlaps({ path: 'a.ts' }, null), false);
});

// ── rendering ──────────────────────────────────────────────────────────────

test('an overlapping file is visibly flagged; a non-overlapping one is not', () => {
  const html = render(markOverlaps(DIFF, ['src/auth/oauth.ts']));
  assert.match(html, /you too/);
  assert.equal((html.match(/you too/g) || []).length, 1, 'only the matching file is flagged');
});

// ── freshness: current / behind / unknown ──────────────────────────────────

test('all three freshness states render distinctly', () => {
  const withFiles = { files: [{ path: 'a.ts', status: 'modified', added: 1, removed: 0, hunks: [] }] };

  const behind = render(doc({ ...withFiles, freshness: { state: 'behind' } }));
  assert.match(behind, /data-freshness="behind"/);
  assert.match(behind, /behind this change/i);

  const current = render(doc({ ...withFiles, freshness: { state: 'current' } }));
  assert.match(current, /data-freshness="current"/);
  assert.match(current, /contains this change/i);

  const unknown = render(doc({ ...withFiles, freshness: { state: 'unknown' } }));
  assert.match(unknown, /data-freshness="unknown"/);
  assert.match(unknown, /unknown/i);
});

test('UNKNOWN is shown, never hidden — silence would read as "fine"', () => {
  const html = render(doc({
    files: [{ path: 'a.ts', status: 'modified', added: 1, removed: 0, hunks: [] }],
    freshness: { state: 'unknown', detail: "the working directory's origin does not match" },
  }));
  assert.match(html, /origin does not match/);
});

test('absent freshness renders no banner at all', () => {
  const html = render(doc({
    files: [{ path: 'a.ts', status: 'modified', added: 1, removed: 0, hunks: [] }],
  }));
  assert.ok(!html.includes('data-freshness'));
});

test('a supplied detail wins over the default sentence', () => {
  const html = render(doc({
    files: [{ path: 'a.ts', status: 'modified', added: 1, removed: 0, hunks: [] }],
    freshness: { state: 'behind', detail: 'Pull first — recorded commit fa1b04c9.' },
  }));
  assert.match(html, /recorded commit fa1b04c9/);
  assert.ok(!/pull before relying/i.test(html));
});

// ── branch-compare reuses the same document and signals ────────────────────

test('a branch-compare document renders through the same viewer, with overlap', () => {
  const cmp = parseUnifiedDiff(`diff --git a/src/auth/oauth.ts b/src/auth/oauth.ts
--- a/src/auth/oauth.ts
+++ b/src/auth/oauth.ts
@@ -1 +1 @@
-a
+b
`, { source: 'branch-compare' });
  assert.equal(cmp.source, 'branch-compare');
  const html = render(markOverlaps(cmp, ['src/auth/oauth.ts']));
  assert.match(html, /you too/, 'overlap highlighting is shared with commit diffs');
  assert.match(html, /src\/auth\/oauth\.ts/);
});

test('an explained empty comparison shows the note, not "no file changes"', () => {
  const html = render(doc({ note: 'Your checkout already contains this commit.' }));
  assert.match(html, /already contains this commit/);
  assert.ok(!/No file changes to show/.test(html));
});

test('a branch-compare can carry freshness like any other source', () => {
  const html = render(doc({
    source: 'branch-compare',
    files: [{ path: 'a.ts', status: 'modified', added: 1, removed: 0, hunks: [] }],
    freshness: { state: 'behind' },
  }));
  assert.match(html, /data-freshness="behind"/);
});

// ── the invariant this phase must not break ────────────────────────────────

test('no network or data collection is introduced by either signal', () => {
  for (const f of ['../src/diff/overlap.ts', '../src/diff/DiffViewer.tsx', '../src/diff/parse.ts']) {
    const src = readFileSync(new URL(f, import.meta.url), 'utf8');
    for (const banned of ['fetch(', 'XMLHttpRequest', 'WebSocket', 'ipcRenderer', 'localStorage']) {
      assert.ok(!src.includes(banned), `${f} must not contain ${banned}`);
    }
  }
  // The rail may only ASK the host for a diff; it must not reach out itself.
  const rail = readFileSync(new URL('../src/collab/ContextRail.tsx', import.meta.url), 'utf8');
  for (const banned of ['fetch(', 'XMLHttpRequest', 'WebSocket']) {
    assert.ok(!rail.includes(banned), `ContextRail must not contain ${banned}`);
  }
});
