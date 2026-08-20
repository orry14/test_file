import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement as h } from 'react';
import { DiffViewer } from '../dist/diff/DiffViewer.js';
import { parseUnifiedDiff } from '../dist/diff/parse.js';

/**
 * SSR-rendered, so no effects run and no state is toggled: what is asserted is
 * the surface the viewer presents from its PROPS. The properties that matter
 * are the honest ones — truncation stated, binary named, a merge explained —
 * because the failure mode of a diff viewer is not crashing, it is quietly
 * showing less than there is.
 */

const render = (doc, props = {}) =>
  renderToStaticMarkup(h(DiffViewer, { doc, ...props }));

const doc = (over) => ({ source: 'local-commit', files: [], truncated: false, ...over });

const SIMPLE = parseUnifiedDiff(`diff --git a/src/a.ts b/src/a.ts
--- a/src/a.ts
+++ b/src/a.ts
@@ -1,2 +1,2 @@
 const keep = 1;
-const old = 2;
+const now = 3;
`);

test('renders the file, its path and its counts', () => {
  const html = render(SIMPLE);
  assert.match(html, /src\/a\.ts/);
  assert.match(html, /\+1/);
  assert.match(html, /−1/);
  assert.match(html, /1 file/);
});

test('a short diff opens expanded; the content is actually present', () => {
  const html = render(SIMPLE);
  assert.match(html, /const now = 3;/, 'the added line must render');
  assert.match(html, /const old = 2;/, 'the removed line must render');
  assert.match(html, /aria-expanded="true"/);
});

test('a long diff opens collapsed, so it reads as a list', () => {
  const many = doc({
    files: Array.from({ length: 6 }, (_, i) => ({
      path: `src/f${i}.ts`, status: 'modified', added: 1, removed: 1,
      hunks: [{ header: '@@ -1 +1 @@', oldStart: 1, newStart: 1,
        lines: [{ kind: '+', text: `secret-body-${i}`, newNumber: 1 }] }],
    })),
  });
  const html = render(many);
  assert.match(html, /aria-expanded="false"/);
  assert.ok(!html.includes('secret-body-0'), 'collapsed files must not render their hunks');
  assert.match(html, /6 files/);
});

test('truncation is stated at both document and file level', () => {
  const html = render(doc({
    truncated: true,
    files: [{ path: 'big.ts', status: 'modified', added: 1, removed: 0, truncated: true,
      hunks: [{ header: '@@ -1 +1 @@', oldStart: 1, newStart: 1,
        lines: [{ kind: '+', text: 'x', newNumber: 1 }] }] }],
  }));
  assert.match(html, /truncated/i, 'document-level truncation must be visible');
  assert.match(html, /cut short/i, 'file-level truncation must be visible');
});

test('binary files say so rather than showing an empty diff', () => {
  const html = render(doc({
    files: [{ path: 'logo.png', status: 'binary', added: 0, removed: 0, hunks: [] }],
  }));
  assert.match(html, /Binary file/);
  assert.match(html, /no line changes/);
});

test('renames show both paths', () => {
  const html = render(doc({
    files: [{ path: 'src/new.ts', previousPath: 'src/old.ts', status: 'renamed',
      added: 0, removed: 0, hunks: [] }],
  }));
  assert.match(html, /src\/old\.ts/);
  assert.match(html, /src\/new\.ts/);
  assert.match(html, /Renamed with no content change/);
});

test('added and deleted files are labelled', () => {
  const html = render(doc({
    files: [
      { path: 'new.ts', status: 'added', added: 2, removed: 0, hunks: [] },
      { path: 'gone.ts', status: 'deleted', added: 0, removed: 2, hunks: [] },
    ],
  }));
  assert.match(html, /added/);
  assert.match(html, /deleted/);
});

test('a merge commit is explained, never reported as "no changes"', () => {
  const html = render(doc({ isMerge: true }));
  assert.match(html, /Merge commit/);
  assert.ok(!/No file changes/.test(html));
});

test('an empty diff and a truncated-to-nothing diff read differently', () => {
  assert.match(render(doc({})), /No file changes to show/);
  assert.match(render(doc({ truncated: true })), /cut short before any file/);
});

test('overlap with the reader’s own work is flagged', () => {
  const html = render(doc({
    files: [{ path: 'src/auth/oauth.ts', status: 'modified', added: 1, removed: 1,
      overlapsMine: true, hunks: [] }],
  }));
  assert.match(html, /you too/);
});

test('a behind-checkout freshness verdict surfaces above the files', () => {
  const html = render(doc({
    files: [{ path: 'a.ts', status: 'modified', added: 1, removed: 0, hunks: [] }],
    freshness: { state: 'behind', detail: 'Pull before relying on this.' },
  }));
  assert.match(html, /Pull before relying on this\./);
});

test('side-by-side mode renders both columns', () => {
  const html = render(SIMPLE, { mode: 'split' });
  assert.match(html, /const old = 2;/);
  assert.match(html, /const now = 3;/);
  assert.match(html, /unified/, 'the toggle offers the other mode');
});

test('content is escaped, not injected', () => {
  const nasty = doc({
    files: [{ path: '<img src=x onerror=alert(1)>', status: 'modified', added: 1, removed: 0,
      hunks: [{ header: '@@ -1 +1 @@', oldStart: 1, newStart: 1,
        lines: [{ kind: '+', text: '<script>alert(2)</script>', newNumber: 1 }] }] }],
  });
  const html = render(nasty);
  assert.ok(!html.includes('<script>alert(2)</script>'), 'diff content must be escaped');
  assert.ok(!html.includes('onerror=alert(1)>'), 'paths must be escaped');
  assert.match(html, /&lt;script&gt;/);
});
