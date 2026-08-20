import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseUnifiedDiff, diffTotals, sideBySideRows } from '../dist/diff/parse.js';

/**
 * The parser's input is real `git show --stat --patch` output, capped mid-flight.
 * These pin the two properties that matter: it reads what git actually emits,
 * and it NEVER throws or silently drops a file when the tail is ragged.
 */

const SHOW = `commit fa1b04c9d2b94ce61759763230ac461331980a5f
Author: Dev A <a@example.com>
Date:   Tue Aug 18 02:13:43 2026 +0530

    feat: add device code grant

 src/auth/oauth.ts | 4 ++--
 1 file changed, 2 insertions(+), 2 deletions(-)

diff --git a/src/auth/oauth.ts b/src/auth/oauth.ts
index 1111111..2222222 100644
--- a/src/auth/oauth.ts
+++ b/src/auth/oauth.ts
@@ -10,6 +10,6 @@ export function grant() {
   const base = config.base;
-  const grantType = 'implicit';
-  return { grantType };
+  const grantType = 'device_code';
+  return { grantType, base };
 }
`;

test('reads a real git show: subject, path, counts, line numbers', () => {
  const doc = parseUnifiedDiff(SHOW);
  assert.equal(doc.source, 'local-commit');
  assert.equal(doc.subject, 'feat: add device code grant');
  assert.equal(doc.files.length, 1);
  const f = doc.files[0];
  assert.equal(f.path, 'src/auth/oauth.ts');
  assert.equal(f.status, 'modified');
  assert.equal(f.added, 2);
  assert.equal(f.removed, 2);
  assert.equal(f.hunks.length, 1);
  assert.match(f.hunks[0].header, /^@@ -10,6 \+10,6 @@/);
  // Numbering starts at the hunk's declared start, on the correct side.
  const firstRemoval = f.hunks[0].lines.find((l) => l.kind === '-');
  const firstAddition = f.hunks[0].lines.find((l) => l.kind === '+');
  assert.equal(firstRemoval.oldNumber, 11);
  assert.equal(firstRemoval.newNumber, undefined);
  assert.equal(firstAddition.newNumber, 11);
  assert.equal(firstAddition.oldNumber, undefined);
});

test('the diffstat preamble never becomes content', () => {
  const doc = parseUnifiedDiff(SHOW);
  const all = doc.files.flatMap((f) => f.hunks.flatMap((h) => h.lines.map((l) => l.text)));
  assert.ok(!all.some((t) => t.includes('1 file changed')));
  assert.ok(!all.some((t) => t.includes('Author:')));
});

test('added and deleted files are recognised from /dev/null', () => {
  const added = parseUnifiedDiff(`diff --git a/new.ts b/new.ts
new file mode 100644
index 0000000..3333333
--- /dev/null
+++ b/new.ts
@@ -0,0 +1,2 @@
+export const a = 1;
+export const b = 2;
`);
  assert.equal(added.files[0].status, 'added');
  assert.equal(added.files[0].added, 2);
  assert.equal(added.files[0].removed, 0);

  const deleted = parseUnifiedDiff(`diff --git a/old.ts b/old.ts
deleted file mode 100644
--- a/old.ts
+++ /dev/null
@@ -1,2 +0,0 @@
-export const a = 1;
-export const b = 2;
`);
  assert.equal(deleted.files[0].status, 'deleted');
  assert.equal(deleted.files[0].removed, 2);
});

test('renames keep both paths, with and without content change', () => {
  const pure = parseUnifiedDiff(`diff --git a/src/old-name.ts b/src/new-name.ts
similarity index 100%
rename from src/old-name.ts
rename to src/new-name.ts
`);
  assert.equal(pure.files[0].status, 'renamed');
  assert.equal(pure.files[0].previousPath, 'src/old-name.ts');
  assert.equal(pure.files[0].path, 'src/new-name.ts');
  assert.equal(pure.files[0].hunks.length, 0);

  const edited = parseUnifiedDiff(`diff --git a/a.ts b/b.ts
similarity index 88%
rename from a.ts
rename to b.ts
--- a/a.ts
+++ b/b.ts
@@ -1,1 +1,1 @@
-const x = 1;
+const x = 2;
`);
  assert.equal(edited.files[0].status, 'renamed');
  assert.equal(edited.files[0].previousPath, 'a.ts');
  assert.equal(edited.files[0].path, 'b.ts');
  assert.equal(edited.files[0].added, 1);
});

test('binary files are a state, not an empty diff', () => {
  for (const marker of [
    'Binary files a/logo.png and b/logo.png differ',
    'GIT binary patch',
  ]) {
    const doc = parseUnifiedDiff(`diff --git a/logo.png b/logo.png
index 4444444..5555555 100644
${marker}
`);
    assert.equal(doc.files[0].status, 'binary');
    assert.equal(doc.files[0].hunks.length, 0);
    assert.equal(doc.files[0].added, 0);
  }
});

test('"no newline at end of file" is carried, never treated as content', () => {
  const doc = parseUnifiedDiff(`diff --git a/x.txt b/x.txt
--- a/x.txt
+++ b/x.txt
@@ -1 +1 @@
-old
\\ No newline at end of file
+new
`);
  const kinds = doc.files[0].hunks[0].lines.map((l) => l.kind);
  assert.ok(kinds.includes('\\'));
  assert.equal(doc.files[0].added, 1);
  assert.equal(doc.files[0].removed, 1);
});

test('a diff cut mid-line marks truncation instead of losing the file', () => {
  // Exactly what gitShow's maxChars slice produces: the tail stops mid-token.
  const doc = parseUnifiedDiff(`diff --git a/big.ts b/big.ts
--- a/big.ts
+++ b/big.ts
@@ -1,3 +1,3 @@
 const a = 1;
+const b = 2;
this line has no diff prefix at all`);
  assert.equal(doc.files.length, 1, 'the file must survive a ragged tail');
  assert.equal(doc.files[0].added, 1);
  assert.equal(doc.truncated, true);
  assert.equal(doc.files[0].truncated, true);
  assert.ok(doc.unparsed.some((l) => l.includes('no diff prefix')));
});

test('the caller can declare truncation even when the text parses cleanly', () => {
  const doc = parseUnifiedDiff(SHOW, { truncated: true });
  assert.equal(doc.truncated, true);
});

test('malformed and empty input never throws', () => {
  for (const bad of [
    '',
    'not a diff at all',
    '@@ -1,1 +1,1 @@\n+orphan hunk with no file',
    'diff --git',
    'diff --git a/x b/y\n@@ bogus @@\n+line',
    null,
    undefined,
    12345,
  ]) {
    const doc = parseUnifiedDiff(bad);
    assert.ok(Array.isArray(doc.files), `files must always be an array for ${String(bad)}`);
    assert.equal(typeof doc.truncated, 'boolean');
  }
});

test('multiple files in one commit are separated', () => {
  const doc = parseUnifiedDiff(`diff --git a/one.ts b/one.ts
--- a/one.ts
+++ b/one.ts
@@ -1 +1 @@
-a
+b
diff --git a/two.ts b/two.ts
new file mode 100644
--- /dev/null
+++ b/two.ts
@@ -0,0 +1 @@
+hello
`);
  assert.equal(doc.files.length, 2);
  assert.deepEqual(doc.files.map((f) => f.path), ['one.ts', 'two.ts']);
  assert.deepEqual(doc.files.map((f) => f.status), ['modified', 'added']);
  const t = diffTotals(doc);
  assert.deepEqual(t, { files: 2, added: 2, removed: 1 });
});

test('paths containing spaces survive the header', () => {
  const doc = parseUnifiedDiff(`diff --git a/my dir/file name.ts b/my dir/file name.ts
--- a/my dir/file name.ts
+++ b/my dir/file name.ts
@@ -1 +1 @@
-a
+b
`);
  assert.equal(doc.files[0].path, 'my dir/file name.ts');
});

test('side-by-side pairs edits and pads uneven runs', () => {
  const doc = parseUnifiedDiff(`diff --git a/x b/x
--- a/x
+++ b/x
@@ -1,4 +1,5 @@
 keep
-gone1
-gone2
+new1
+new2
+new3
`);
  const rows = sideBySideRows(doc.files[0].hunks[0]);
  assert.equal(rows[0].left, rows[0].right, 'context occupies both columns');
  assert.equal(rows[1].left.text, 'gone1');
  assert.equal(rows[1].right.text, 'new1');
  assert.equal(rows[3].left, null, 'the extra addition has no counterpart');
  assert.equal(rows[3].right.text, 'new3');
});
