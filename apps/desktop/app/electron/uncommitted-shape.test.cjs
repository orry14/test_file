'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { gitUncommittedShape, parseNumstatFiles, shapeStoplisted, MAX_SHAPE_FILES } =
  require('./git-stat.cjs');
const sync = require('./sync.cjs');

/**
 * Uncommitted change SHAPE — the deliberate alternative to session patches.
 *
 * The property under test is not "does it count correctly" but "can it ever
 * carry content". `--numstat` emits counts and paths only, so the guarantee is
 * structural; these tests exist to keep it structural as the code changes.
 */

let REPO;
const git = (args, cwd) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

test.before(() => {
  REPO = fs.mkdtempSync(path.join(os.tmpdir(), 'rope-shape-'));
  git(['init', '-q'], REPO);
  git(['config', 'user.email', 't@e.com'], REPO);
  git(['config', 'user.name', 'T'], REPO);
  fs.mkdirSync(path.join(REPO, 'src'));
  fs.writeFileSync(path.join(REPO, 'src/a.ts'), 'const a = 1;\nconst keep = 0;\n');
  fs.writeFileSync(path.join(REPO, 'src/b.ts'), 'const b = 1;\n');
  fs.writeFileSync(path.join(REPO, 'pnpm-lock.yaml'), 'lockfile: 1\n');
  git(['add', '-A'], REPO);
  git(['commit', '-q', '-m', 'base'], REPO);

  // Uncommitted: a big edit, a small edit, a churned lockfile, a secret untracked.
  fs.writeFileSync(
    path.join(REPO, 'src/a.ts'),
    'const a = 2;\nconst keep = 0;\n' + Array.from({ length: 40 }, (_, i) => `const x${i} = ${i};`).join('\n') + '\n',
  );
  fs.writeFileSync(path.join(REPO, 'src/b.ts'), 'const b = 2;\n');
  fs.writeFileSync(path.join(REPO, 'pnpm-lock.yaml'), Array.from({ length: 500 }, (_, i) => `dep${i}: 1`).join('\n'));
  fs.writeFileSync(path.join(REPO, '.env'), 'AWS_SECRET_ACCESS_KEY=super-secret-value\n');
  fs.writeFileSync(path.join(REPO, 'scratch.pem'), '-----BEGIN PRIVATE KEY-----\nabc\n');
});

test.after(() => {
  if (REPO) fs.rmSync(REPO, { recursive: true, force: true });
});

// ── what it measures ───────────────────────────────────────────────────────

test('reports per-file added/removed counts from a real working tree', async () => {
  const s = await gitUncommittedShape(REPO);
  const a = s.files.find((f) => f.path === 'src/a.ts');
  const b = s.files.find((f) => f.path === 'src/b.ts');
  assert.ok(a && a.added >= 40, 'the big edit is counted');
  assert.ok(b && b.added === 1 && b.removed === 1, 'the small edit is counted exactly');
  assert.strictEqual(s.added, s.files.reduce((n, f) => n + f.added, 0), 'totals match the rows');
});

test('the biggest change sorts first — that is the signal a reader wants', async () => {
  const s = await gitUncommittedShape(REPO);
  assert.strictEqual(s.files[0].path, 'src/a.ts');
});

test('generated churn is excluded, or it would bury the real work', async () => {
  const s = await gitUncommittedShape(REPO);
  assert.ok(!s.files.some((f) => f.path.includes('pnpm-lock')), 'a 500-line lockfile must not lead');
  assert.ok(shapeStoplisted('node_modules/x/index.js'));
  assert.ok(shapeStoplisted('dist/app.min.js'));
  assert.ok(!shapeStoplisted('src/auth/oauth.ts'));
});

test('untracked files are COUNTED and never NAMED', async () => {
  const s = await gitUncommittedShape(REPO);
  assert.ok(s.untracked >= 2, 'the untracked files are counted');
  const blob = JSON.stringify(s);
  assert.ok(!blob.includes('.env'), 'an untracked .env must not be named');
  assert.ok(!blob.includes('scratch.pem'), 'nor a key file');
});

test('binary files are marked, not counted as zero-change', async () => {
  fs.writeFileSync(path.join(REPO, 'logo.bin'), Buffer.from([0, 1, 2, 255]));
  git(['add', 'logo.bin'], REPO);
  try {
    const s = await gitUncommittedShape(REPO);
    const bin = s.files.find((f) => f.path === 'logo.bin');
    assert.ok(bin && bin.binary === true);
    assert.strictEqual(bin.added, 0);
  } finally {
    git(['rm', '-q', '-f', '--cached', 'logo.bin'], REPO);
    fs.rmSync(path.join(REPO, 'logo.bin'));
  }
});

test('narrowing to a path set describes nothing else', async () => {
  const s = await gitUncommittedShape(REPO, { paths: ['src/b.ts'] });
  assert.deepStrictEqual(s.files.map((f) => f.path), ['src/b.ts']);
});

test('a long list is capped and says so', async () => {
  const s = await gitUncommittedShape(REPO, { max: 1 });
  assert.strictEqual(s.files.length, 1);
  assert.strictEqual(s.moreFiles, true);
});

test('a clean tree, a non-repo and a missing dir are all handled', async () => {
  const clean = fs.mkdtempSync(path.join(os.tmpdir(), 'rope-clean-'));
  try {
    git(['init', '-q'], clean);
    git(['config', 'user.email', 't@e.com'], clean);
    git(['config', 'user.name', 'T'], clean);
    fs.writeFileSync(path.join(clean, 'f.txt'), 'x\n');
    git(['add', '-A'], clean);
    git(['commit', '-q', '-m', 'only'], clean);
    const s = await gitUncommittedShape(clean);
    assert.deepStrictEqual(s.files, []);
    assert.strictEqual(s.added, 0);
  } finally {
    fs.rmSync(clean, { recursive: true, force: true });
  }
  const notRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'rope-nr-'));
  try {
    assert.strictEqual(await gitUncommittedShape(notRepo), null);
    assert.strictEqual(await gitUncommittedShape(''), null);
  } finally {
    fs.rmSync(notRepo, { recursive: true, force: true });
  }
});

test('parseNumstatFiles handles tabs, renames and malformed rows', () => {
  const rows = parseNumstatFiles('3\t1\tsrc/a.ts\n-\t-\tlogo.png\n\n5\t0\tpath with\tspaces.ts\ngarbage\n');
  assert.strictEqual(rows.length, 3);
  assert.deepStrictEqual(rows[0], { path: 'src/a.ts', added: 3, removed: 1 });
  assert.strictEqual(rows[1].binary, true);
  assert.strictEqual(rows[2].path, 'path with\tspaces.ts');
});

// ── the gate and the narrowing, at the sync layer ──────────────────────────

const session = (over = {}) => ({
  id: 's1',
  projectPath: REPO,
  lastTs: new Date().toISOString(),
  files: { edited: [path.join(REPO, 'src/a.ts'), path.join(REPO, 'src/b.ts')], read: [] },
  ...over,
});

test('nothing is captured unless the org turned workDetail on', async () => {
  const off = await sync.collectUncommittedShape([session()], new Set(), { sync: { workDetail: false } });
  assert.strictEqual(off.size, 0, 'the gate is the org knob, same as the file sets');
  const on = await sync.collectUncommittedShape([session()], new Set(), { sync: { workDetail: true } });
  assert.ok(on.size >= 1);
});

test('a private session is never measured', async () => {
  const m = await sync.collectUncommittedShape([session()], new Set(['s1']), { sync: { workDetail: true } });
  assert.strictEqual(m.size, 0);
});

test('a stale session is not measured — the tree may be dirty for other reasons', async () => {
  const old = session({ lastTs: new Date(Date.now() - 400 * 86400e3).toISOString() });
  const m = await sync.collectUncommittedShape([old], new Set(), { sync: { workDetail: true } });
  assert.strictEqual(m.size, 0);
});

test('one git call per project, not per session', async () => {
  let calls = 0;
  const run = async (...args) => {
    calls += 1;
    return require('./git-stat.cjs').runGit(...args);
  };
  const three = [session({ id: 'a' }), session({ id: 'b' }), session({ id: 'c' })];
  await sync.collectUncommittedShape(three, new Set(), { sync: { workDetail: true } }, { run });
  assert.ok(calls > 0 && calls <= 4, `three sessions in one repo must not cost three scans (saw ${calls})`);
});

test('a session is described by ITS OWN files, not the whole dirty tree', async () => {
  const byRoot = await sync.collectUncommittedShape([session()], new Set(), { sync: { workDetail: true } });
  const narrow = sync.shapeForSession(
    session({ files: { edited: [path.join(REPO, 'src/b.ts')], read: [] } }),
    { sync: { workDetail: true } },
    byRoot,
  );
  assert.deepStrictEqual(narrow.files.map((f) => f.path), ['src/b.ts'], 'a.ts belongs to another session');
});

// ── the invariant that makes this the safe alternative ─────────────────────

test('no source code can appear anywhere in the captured shape', async () => {
  const byRoot = await sync.collectUncommittedShape([session()], new Set(), { sync: { workDetail: true } });
  const shaped = sync.shapeForSession(session(), { sync: { workDetail: true } }, byRoot);
  const blob = JSON.stringify(shaped);
  for (const content of ['const a = 2', 'const x0', 'AWS_SECRET', 'BEGIN PRIVATE KEY', '@@ -', '+const']) {
    assert.ok(!blob.includes(content), `captured shape must never contain ${content}`);
  }
  // Every value is a number, an ISO date, or a repo-relative path.
  for (const f of shaped.files) {
    assert.strictEqual(typeof f.added, 'number');
    assert.strictEqual(typeof f.removed, 'number');
    assert.ok(!f.path.startsWith('/'), 'paths must be repo-relative, never absolute');
    assert.deepStrictEqual(
      Object.keys(f).filter((k) => !['path', 'added', 'removed', 'binary'].includes(k)),
      [],
      'no field beyond path and counts may exist',
    );
  }
});

test('the capture path never reads file contents', () => {
  const src = fs.readFileSync(path.join(__dirname, 'git-stat.cjs'), 'utf8');
  const fn = src.slice(src.indexOf('async function gitUncommittedShape'));
  const body = fn.slice(0, fn.indexOf('\nmodule.exports'));
  // --numstat and --porcelain emit counts and paths; a patch flag here would
  // silently turn this into the very feature it was designed to avoid.
  for (const banned of ['--patch', '-p ', 'readFile', 'cat-file', 'show']) {
    assert.ok(!body.includes(banned), `the shape capture must not use ${banned}`);
  }
  assert.ok(body.includes('--numstat'));
});
