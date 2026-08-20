'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { gitCompare, resolveRef, REF_RE } = require('./git-stat.cjs');

/**
 * Local ref comparison, exercised against REAL git repositories.
 *
 * A hand-written fixture proves the parser; only real git proves the flags, the
 * merge-base semantics, and — the part that matters most — that a ref cannot
 * become an argument. Every repository here is built in a temp dir and removed.
 */

let REPO;
let OTHER;
const git = (args, cwd) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

test.before(() => {
  REPO = fs.mkdtempSync(path.join(os.tmpdir(), 'rope-cmp-'));
  git(['init', '-q'], REPO);
  git(['config', 'user.email', 't@e.com'], REPO);
  git(['config', 'user.name', 'T'], REPO);
  fs.writeFileSync(path.join(REPO, 'a.ts'), 'export const a = 1;\n');
  fs.writeFileSync(path.join(REPO, 'doomed.ts'), 'export const gone = true;\n');
  fs.writeFileSync(path.join(REPO, 'oldname.txt'), 'old name\n');
  git(['add', '-A'], REPO);
  git(['commit', '-q', '-m', 'base'], REPO);
  git(['branch', 'base-branch'], REPO);

  fs.writeFileSync(path.join(REPO, 'a.ts'), 'export const a = 2;\nexport const b = 3;\n');
  fs.rmSync(path.join(REPO, 'doomed.ts'));
  git(['mv', 'oldname.txt', 'newname.txt'], REPO);
  fs.writeFileSync(path.join(REPO, 'logo.bin'), Buffer.from([0, 1, 2, 255, 0]));
  git(['add', '-A'], REPO);
  git(['commit', '-q', '-m', 'feature work'], REPO);

  // A genuinely unrelated history, fetched in so both roots live in one clone.
  OTHER = fs.mkdtempSync(path.join(os.tmpdir(), 'rope-oth-'));
  git(['init', '-q'], OTHER);
  git(['config', 'user.email', 't@e.com'], OTHER);
  git(['config', 'user.name', 'T'], OTHER);
  fs.writeFileSync(path.join(OTHER, 'z.txt'), 'unrelated\n');
  git(['add', '-A'], OTHER);
  git(['commit', '-q', '-m', 'unrelated root'], OTHER);
  git(['fetch', '-q', OTHER, 'HEAD'], REPO);
  git(['branch', 'unrelated', 'FETCH_HEAD'], REPO);
});

test.after(() => {
  for (const d of [REPO, OTHER]) if (d) fs.rmSync(d, { recursive: true, force: true });
});

const paths = (r) =>
  (r.text.match(/^diff --git a\/.* b\/(.*)$/gm) || []).map((l) => l.replace(/^.* b\//, ''));

// ── the comparisons themselves ─────────────────────────────────────────────

test('branch vs branch reports every file state git produced', async () => {
  const r = await gitCompare(REPO, 'base-branch', 'HEAD');
  assert.strictEqual(r.ok, true);
  const files = paths(r).sort();
  assert.deepStrictEqual(files, ['a.ts', 'doomed.ts', 'logo.bin', 'newname.txt']);
  assert.match(r.text, /deleted file mode/, 'a deletion must be visible');
  assert.match(r.text, /rename (from|to)/, 'a rename must be visible');
  assert.match(r.text, /Binary files|GIT binary patch/, 'a binary must be named');
  assert.ok(/^[0-9a-f]{40}$/.test(r.baseSha) && /^[0-9a-f]{40}$/.test(r.headSha));
});

test('commit vs commit works with ~ navigation', async () => {
  const r = await gitCompare(REPO, 'HEAD~1', 'HEAD');
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(paths(r).sort(), ['a.ts', 'doomed.ts', 'logo.bin', 'newname.txt']);
});

test('ancestor vs descendant shows what the descendant adds', async () => {
  const r = await gitCompare(REPO, 'base-branch', 'HEAD');
  assert.strictEqual(r.ok, true);
  assert.ok(r.text.includes('export const b = 3;'));
});

test('descendant vs ancestor is explained, not silently empty', async () => {
  const r = await gitCompare(REPO, 'HEAD', 'base-branch');
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.headIsAncestor, true, 'the caller must be able to explain the empty result');
  assert.strictEqual(r.text, '');
});

test('two-dot mode gives the literal tree difference instead', async () => {
  const r = await gitCompare(REPO, 'HEAD', 'base-branch', { mergeBase: false });
  assert.strictEqual(r.ok, true);
  assert.ok(r.text.length > 0, 'the reverse diff is real when merge-base is off');
  assert.strictEqual(r.headIsAncestor, undefined);
});

test('identical refs produce an empty, successful diff', async () => {
  const r = await gitCompare(REPO, 'HEAD', 'HEAD');
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.text, '');
});

// ── failure shapes ─────────────────────────────────────────────────────────

test('a missing ref is unknown-ref, not an error', async () => {
  const r = await gitCompare(REPO, 'no-such-branch', 'HEAD');
  assert.deepStrictEqual(r, { ok: false, reason: 'unknown-ref' });
});

test('unrelated histories say so rather than diffing everything', async () => {
  const r = await gitCompare(REPO, 'unrelated', 'HEAD');
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.reason, 'unrelated');
});

test('a directory that is not a repository is no-repo', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rope-norepo-'));
  try {
    assert.deepStrictEqual(await gitCompare(dir, 'HEAD', 'HEAD'), { ok: false, reason: 'no-repo' });
    assert.deepStrictEqual(await gitCompare('', 'HEAD', 'HEAD'), { ok: false, reason: 'no-repo' });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a large diff is truncated, and says so', async () => {
  const r = await gitCompare(REPO, 'base-branch', 'HEAD', { maxChars: 40 });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.truncated, true);
  assert.strictEqual(r.text.length, 40);
});

// ── the security property ──────────────────────────────────────────────────

test('a ref can never become a git ARGUMENT', async () => {
  for (const evil of [
    '--upload-pack=/bin/sh',
    '--output=/tmp/pwned',
    '-x',
    '--exec=id',
    '; rm -rf /',
    '$(id)',
    '`id`',
    '--no-index',
    'HEAD..HEAD',
    'HEAD^{tree}',
    '../../etc/passwd',
  ]) {
    const r = await gitCompare(REPO, evil, 'HEAD');
    assert.strictEqual(r.ok, false, `${evil} must not resolve`);
    assert.ok(['bad-ref', 'unknown-ref'].includes(r.reason), `${evil} → ${r.reason}`);
    // And the same in the head slot.
    const r2 = await gitCompare(REPO, 'HEAD', evil);
    assert.strictEqual(r2.ok, false, `${evil} must not resolve as head`);
  }
  assert.ok(!fs.existsSync('/tmp/pwned'), 'no file may be written by a crafted ref');
});

test('resolveRef returns a real sha for a real ref and null otherwise', async () => {
  const sha = await resolveRef(REPO, 'HEAD');
  assert.match(sha, /^[0-9a-f]{40}$/);
  assert.strictEqual(await resolveRef(REPO, '-x'), null);
  assert.strictEqual(await resolveRef(REPO, 'nope'), null);
  assert.strictEqual(await resolveRef(REPO, ''), null);
  assert.strictEqual(await resolveRef(REPO, null), null);
});

test('the ref pattern admits ordinary refs and refuses flags', () => {
  for (const ok of ['main', 'HEAD', 'HEAD~1', 'feature/x-1', 'v1.2.3', 'origin/main', 'HEAD^']) {
    assert.ok(REF_RE.test(ok), `${ok} should be allowed`);
  }
  for (const no of ['-x', '--flag', '', ' main', '^HEAD', 'a{b}']) {
    assert.ok(!REF_RE.test(no), `${no} should be refused`);
  }
});

// ── the invariant this phase must not break ────────────────────────────────

test('comparison introduces no network call whatsoever', () => {
  const src = fs.readFileSync(path.join(__dirname, 'git-stat.cjs'), 'utf8');
  // Network CALLS, not the word "http" — normalizeRemote legitimately matches
  // https:// URLs in order to strip credentials out of a remote.
  for (const banned of [
    'fetch(',
    'XMLHttpRequest',
    'WebSocket',
    "require('http",
    "require('https",
    "require('net')",
    "require('./sync",
  ]) {
    assert.ok(!src.includes(banned), `git-stat.cjs must not contain ${banned}`);
  }
  // Nothing here may reach the Ropeteam client either.
  assert.ok(!/contextClient|sync\.[a-zA-Z]+\(/.test(src));
  // The only external process it may start is git itself.
  const execs = [...src.matchAll(/execFile\(\s*'([^']+)'/g)].map((m) => m[1]);
  assert.deepStrictEqual([...new Set(execs)], ['git']);
});
