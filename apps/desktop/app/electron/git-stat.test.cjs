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

// ── Phase D: commit metadata capture ───────────────────────────────────────

const { gitCommits, gitShow, normalizeRemote } = require('./git-stat.cjs');

const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);

/** A fake git that answers by subcommand. `null` means "this call failed". */
const fakeGit = (answers) => (args) => Promise.resolve(
  answers[args[0]] === undefined ? null : answers[args[0]],
);

test('normalizeRemote strips credentials but keeps the repo identity', () => {
  assert.equal(
    normalizeRemote('https://user:ghp_livetoken@github.com/org/repo.git'),
    'https://github.com/org/repo.git',
  );
  assert.equal(normalizeRemote('git@github.com:org/repo.git'), 'git@github.com:org/repo.git');
  assert.equal(normalizeRemote(''), undefined);
  assert.equal(normalizeRemote(null), undefined);
});

test('gitCommits returns sha/branch/remote — and never a message or a diff', async () => {
  const run = fakeGit({
    log: `${SHA_A} 2026-08-18T09:00:00Z\n${SHA_B} 2026-08-18T08:00:00Z`,
    'rev-parse': 'feature/auth\n',
    config: 'https://user:tok@github.com/org/repo.git\n',
  });
  const commits = await gitCommits('/repo', { sinceIso: '2026-08-18T00:00:00Z', run });
  assert.equal(commits.length, 2);
  assert.deepEqual(commits[0], {
    sha: SHA_A,
    at: '2026-08-18T09:00:00Z',
    branch: 'feature/auth',
    remote: 'https://github.com/org/repo.git',
  });
  // The whole privacy argument: metadata only.
  const keys = new Set(commits.flatMap((c) => Object.keys(c)));
  assert.deepEqual([...keys].sort(), ['at', 'branch', 'remote', 'sha']);
  assert.ok(!JSON.stringify(commits).includes('ghp_'), 'credentials never ride along');
});

test('gitCommits asks git for exactly two fields — no %s, no patch', async () => {
  let seen = null;
  await gitCommits('/repo', {
    sinceIso: '2026-08-18T00:00:00Z',
    run: (args) => {
      if (args[0] === 'log') seen = args;
      return Promise.resolve('');
    },
  });
  const fmt = seen.find((a) => a.startsWith('--pretty='));
  assert.equal(fmt, '--pretty=format:%H %cI', 'the format cannot carry a subject or a body');
  assert.ok(!seen.includes('-p') && !seen.includes('--patch'), 'never asks for a diff');
});

test('gitCommits bounds itself and honours the session window', async () => {
  let seen = null;
  await gitCommits('/repo', {
    sinceIso: '2026-08-18T00:00:00Z',
    untilIso: '2026-08-18T12:00:00Z',
    max: 999,
    run: (args) => {
      if (args[0] === 'log') seen = args;
      return Promise.resolve('');
    },
  });
  assert.ok(seen.includes('--max-count=50'), 'an absurd max is clamped');
  assert.ok(seen.includes('--since=2026-08-18T00:00:00Z'));
  assert.ok(seen.includes('--until=2026-08-18T12:00:00Z'));
});

test('gitCommits degrades to nothing when git is unavailable or the dir is not a repo', async () => {
  assert.deepEqual(await gitCommits('/repo', { sinceIso: 'x', run: () => Promise.resolve(null) }), []);
  assert.deepEqual(await gitCommits('', { sinceIso: 'x' }), []);
  assert.deepEqual(await gitCommits('/repo', {}), [], 'no window means nothing to ask for');
});

test('gitCommits refuses anything that is not a real sha', async () => {
  const run = fakeGit({
    log: 'notasha 2026-08-18T09:00:00Z\nHEAD~1 2026-08-18T08:00:00Z\n' + SHA_A + ' 2026-08-18T07:00:00Z',
    'rev-parse': 'main',
    config: '',
  });
  const commits = await gitCommits('/repo', { sinceIso: 'x', run });
  assert.deepEqual(commits.map((c) => c.sha), [SHA_A]);
});

// ── the local half: git show never leaves the machine ──────────────────────

test('gitShow reads a commit from the local clone', async () => {
  const run = fakeGit({ 'rev-parse': '.git', 'cat-file': '', show: 'diff --git a/x b/x\n+hello' });
  const r = await gitShow('/repo', SHA_A, { run });
  assert.equal(r.ok, true);
  assert.match(r.text, /diff --git/);
});

test('gitShow: a commit this clone does not have is guidance, not an error', async () => {
  const run = (args) => Promise.resolve(args[0] === 'cat-file' ? null : '.git');
  const r = await gitShow('/repo', SHA_A, { run });
  assert.deepEqual(r, { ok: false, reason: 'unknown-sha' });
});

test('gitShow refuses a bad sha before touching git', async () => {
  let called = false;
  const run = () => { called = true; return Promise.resolve(''); };
  for (const bad of ['HEAD', 'main', '../../etc', 'zz'.repeat(20), '', null]) {
    const r = await gitShow('/repo', bad, { run });
    assert.equal(r.reason, 'bad-sha', `${bad} must be refused`);
  }
  assert.equal(called, false, 'a bad sha never reaches git');
});

test('gitShow reports a missing repository and a failed read distinctly', async () => {
  assert.deepEqual(await gitShow('', SHA_A), { ok: false, reason: 'no-repo' });
  const run = (args) => Promise.resolve(args[0] === 'show' ? null : '.git');
  assert.deepEqual(await gitShow('/repo', SHA_A, { run }), { ok: false, reason: 'show-failed' });
});

test('gitShow truncates a huge diff rather than returning it whole', async () => {
  const run = fakeGit({ 'rev-parse': '.git', 'cat-file': '', show: 'x'.repeat(200000) });
  const r = await gitShow('/repo', SHA_A, { run, maxChars: 1000 });
  assert.equal(r.text.length, 1000);
  assert.equal(r.truncated, true);
});

test('gitShow tells "not a repository" apart from "commit not here"', async () => {
  // Requirement 10: these need different words. Telling someone to pull from a
  // directory that was never a clone is unactionable advice.
  const notARepo = (args) => Promise.resolve(args[0] === 'rev-parse' ? null : '');
  assert.deepEqual(await gitShow('/not/a/repo', SHA_A, { run: notARepo }), {
    ok: false,
    reason: 'no-repo',
  });

  const behind = (args) => Promise.resolve(args[0] === 'cat-file' ? null : '.git');
  assert.deepEqual(await gitShow('/repo', SHA_A, { run: behind }), {
    ok: false,
    reason: 'unknown-sha',
  });
});
