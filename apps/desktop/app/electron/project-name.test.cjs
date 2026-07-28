const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { projectNameFromContent, projectLabelFromPath, collapseWorktree, repoRootOf } = require('./dataReader.cjs');

const line = (cwd) => JSON.stringify({ type: 'user', cwd, message: {} });

test('reads the project from the transcript\'s own cwd', () => {
  assert.strictEqual(
    projectNameFromContent(line('/Users/a/works/www/ropeteam-api'), 'api'),
    'ropeteam-api',
  );
});

test('keeps every hyphen in a repo name', () => {
  // The whole bug: these all used to collapse to their last word.
  assert.strictEqual(projectNameFromContent(line('/x/learn-admin-ui'), 'ui'), 'learn-admin-ui');
  assert.strictEqual(projectNameFromContent(line('/x/ropeteam-app'), 'app'), 'ropeteam-app');
});

test('does not merge two different repos that share a last word', () => {
  const a = projectNameFromContent(line('/x/ropeteam-app'), 'app');
  const b = projectNameFromContent(line('/x/ropeteam-api-app'), 'app');
  assert.notStrictEqual(a, b);
});

test('falls back to the encoded label when a transcript carries no cwd', () => {
  assert.strictEqual(projectNameFromContent('{"type":"summary"}', 'whatever'), 'whatever');
});

test('ignores a trailing slash on the working directory', () => {
  assert.strictEqual(projectNameFromContent(line('/x/ropeteam-api/'), 'api'), 'ropeteam-api');
});

test('the path label alone still truncates — which is why cwd wins', () => {
  // Pinned so nobody "fixes" the fallback by guessing at the encoding: it
  // genuinely cannot be decoded, because / and - are both written as -.
  const file = path.join(
    require('os').homedir(),
    '.claude',
    'projects',
    '-Users-a-works-www-ropeteam-api',
    'sess.jsonl',
  );
  assert.strictEqual(projectLabelFromPath(file).label, 'api');
});

// ── repo root, not the folder you happen to be standing in ──────────────────

test('two subdirectories of different repos do not both become "app"', () => {
  // The 11-repo, 434-transcript false merge. Both cwds have basename "app";
  // only walking up to the repo root tells them apart.
  const root = path.join(require('node:os').tmpdir(), `rt-proj-${process.pid}`);
  const fs = require('node:fs');
  for (const repo of ['ropeteam-api', 'ropeteam-ui']) {
    fs.mkdirSync(path.join(root, repo, '.git'), { recursive: true });
    fs.mkdirSync(path.join(root, repo, 'app'), { recursive: true });
  }
  const a = projectNameFromContent(line(path.join(root, 'ropeteam-api', 'app')), 'x');
  const b = projectNameFromContent(line(path.join(root, 'ropeteam-ui', 'app')), 'x');
  assert.strictEqual(a, 'ropeteam-api');
  assert.strictEqual(b, 'ropeteam-ui');
  assert.notStrictEqual(a, b);
  fs.rmSync(root, { recursive: true, force: true });
});

test('a worktree cwd resolves to its parent repo', () => {
  assert.strictEqual(
    collapseWorktree('/x/comex-repo/.claude/worktrees/objective-payne-74661b'),
    '/x/comex-repo',
  );
  assert.strictEqual(collapseWorktree('/x/comex-repo'), '/x/comex-repo');
});

test('a cwd outside any repo keeps its own basename', () => {
  // HR notes, content, a one-off script — the folder name is the best answer
  // available, and must not walk up into an unrelated parent repo.
  const dir = path.join(require('node:os').tmpdir(), `rt-nogit-${process.pid}`, 'hiring-2026');
  require('node:fs').mkdirSync(dir, { recursive: true });
  assert.strictEqual(projectNameFromContent(line(dir), 'fallback'), 'hiring-2026');
  require('node:fs').rmSync(path.dirname(dir), { recursive: true, force: true });
});

test('repo-root resolution is memoized and spawns no subprocess', () => {
  // Thousands of transcripts share tens of cwds; resolving per transcript would
  // be the expensive mistake. Also guards against anyone reaching for `git`.
  const src = require('node:fs').readFileSync(__dirname + '/dataReader.cjs', 'utf8');
  assert.ok(!/child_process|execSync|spawnSync/.test(src), 'must not shell out');
  const dir = path.join(require('node:os').tmpdir(), `rt-memo-${process.pid}`);
  require('node:fs').mkdirSync(path.join(dir, '.git'), { recursive: true });
  assert.strictEqual(repoRootOf(dir), repoRootOf(dir));
  require('node:fs').rmSync(dir, { recursive: true, force: true });
  // Still answers from cache after the directory is gone.
  assert.strictEqual(repoRootOf(dir), dir);
});
