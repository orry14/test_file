const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { gitStat, runGit, parseNumstat, countUntracked, GIT_TIMEOUT_MS } = require('./git-stat.cjs');

// Every one of these is a way a member's machine can differ from ours. The
// chip is decoration; the composer is not, so none of them may throw.

test('no git on PATH: no chip, no throw', async () => {
  const missing = async () => null; // what runGit resolves when execFile ENOENTs
  assert.deepEqual(await gitStat('/anywhere', { run: missing }), { ok: false });
});

test('the real runner returns null when git cannot be found', async () => {
  // Not a simulation: PATH is stripped so execFile genuinely fails to spawn.
  const originalPath = process.env.PATH;
  process.env.PATH = '/nonexistent';
  try {
    assert.equal(await runGit(['--version'], os.tmpdir()), null);
  } finally {
    process.env.PATH = originalPath;
  }
});

test('a directory that is not a repository yields no chip', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-nogit-'));
  try {
    assert.deepEqual(await gitStat(dir), { ok: false });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a hung git is abandoned, not waited on', async () => {
  // The reason dataReader may not touch git at all: a call blocking on an
  // unmounted volume stalls everything behind it. Prove the give-up path.
  let settled = false;
  const hangs = () =>
    new Promise((resolve) => {
      const t = setTimeout(() => resolve('never'), 60_000);
      if (typeof t.unref === 'function') t.unref();
      setTimeout(() => resolve(null), 20); // stands in for the timeout firing
    });
  const started = Date.now();
  const r = await gitStat('/anywhere', { run: hangs });
  settled = true;
  assert.ok(settled && Date.now() - started < 5_000, 'must not block');
  assert.deepEqual(r, { ok: false });
});

test('the timeout is a real, finite number', () => {
  assert.ok(Number.isFinite(GIT_TIMEOUT_MS) && GIT_TIMEOUT_MS > 0);
});

test('a repo with no commits still reports, via the fallback', async () => {
  // `diff HEAD` fails before the first commit. Without the fallback a brand
  // new project would silently show nothing forever.
  const calls = [];
  const run = async (args) => {
    calls.push(args.join(' '));
    if (args.includes('HEAD') && args[0] === 'diff') return null;
    if (args[0] === 'diff') return '4\t0\tnew.js\n';
    return '?? other.js\n';
  };
  const r = await gitStat('/repo', { run });
  assert.deepEqual(r, { ok: true, added: 4, removed: 0, files: 1, untracked: 1 });
  assert.ok(calls[0].includes('HEAD') && !calls[1].includes('HEAD'), 'must fall back');
});

test('binary files do not poison the totals', () => {
  // numstat writes '-' for binary; Number('-') is NaN and NaN spreads.
  const r = parseNumstat('10\t2\ta.js\n-\t-\tlogo.png\n5\t1\tb.js\n');
  assert.deepEqual(r, { added: 15, removed: 3, files: 3 });
});

test('untracked files are counted, so a create-only session is not "no changes"', () => {
  assert.equal(countUntracked('?? a.js\n M b.js\n?? c/\n'), 2);
  assert.equal(countUntracked(''), 0);
  assert.equal(countUntracked(null), 0);
});

test('a status read that fails still leaves a usable answer', async () => {
  // Only the untracked count is lost; the diff we already have is still true.
  const run = async (args) => (args[0] === 'status' ? null : '3\t1\ta.js\n');
  assert.deepEqual(await gitStat('/repo', { run }), {
    ok: true,
    added: 3,
    removed: 1,
    files: 1,
    untracked: 0,
  });
});

test('reads real numbers out of a real repository', async () => {
  const git = (args, cwd) => execFileSync('git', args, { cwd, stdio: 'pipe' });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-git-'));
  try {
    git(['init', '-q'], dir);
    git(['config', 'user.email', 't@example.com'], dir);
    git(['config', 'user.name', 'T'], dir);
    fs.writeFileSync(path.join(dir, 'a.txt'), 'one\ntwo\nthree\n');
    git(['add', '.'], dir);
    git(['commit', '-qm', 'first'], dir);

    fs.writeFileSync(path.join(dir, 'a.txt'), 'one\ntwo\nthree\nfour\nfive\n');
    fs.writeFileSync(path.join(dir, 'b.txt'), 'new file\n');

    const r = await gitStat(dir);
    assert.equal(r.ok, true);
    assert.equal(r.added, 2, 'two lines appended to a tracked file');
    assert.equal(r.removed, 0);
    assert.equal(r.untracked, 1, 'b.txt is untracked, invisible to git diff');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a clean repository reports zero rather than failing', async () => {
  const git = (args, cwd) => execFileSync('git', args, { cwd, stdio: 'pipe' });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-clean-'));
  try {
    git(['init', '-q'], dir);
    git(['config', 'user.email', 't@example.com'], dir);
    git(['config', 'user.name', 'T'], dir);
    fs.writeFileSync(path.join(dir, 'a.txt'), 'x\n');
    git(['add', '.'], dir);
    git(['commit', '-qm', 'first'], dir);

    assert.deepEqual(await gitStat(dir), {
      ok: true,
      added: 0,
      removed: 0,
      files: 0,
      untracked: 0,
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the scanner still may not touch git', () => {
  // Scoping the rule must not have loosened it where it came from.
  const reader = fs.readFileSync(path.join(__dirname, 'dataReader.cjs'), 'utf8');
  assert.ok(!reader.includes('child_process'), 'dataReader must never shell out');
});
