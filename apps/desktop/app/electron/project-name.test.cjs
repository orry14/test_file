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

// ── the manifest names the project, the folder is just a clone ──────────────

test('the manifest name wins over the clone folder name', () => {
  // Measured live: mentorsite-api on one machine was mentor-api on another.
  const fs = require('node:fs');
  const root = path.join(require('node:os').tmpdir(), `rt-manifest-${process.pid}`);
  fs.mkdirSync(path.join(root, 'mentor-api', '.git'), { recursive: true });
  fs.writeFileSync(path.join(root, 'mentor-api', 'package.json'), '{"name":"mentorsite-api"}');
  assert.strictEqual(projectNameFromContent(line(path.join(root, 'mentor-api')), 'x'), 'mentorsite-api');
  fs.rmSync(root, { recursive: true, force: true });
});

test('date-stamped copies of one app merge under the manifest name', () => {
  const fs = require('node:fs');
  const root = path.join(require('node:os').tmpdir(), `rt-copies-${process.pid}`);
  for (const clone of ['companion-app-29072026-v1', 'companion-app-30072026-v1-2']) {
    fs.mkdirSync(path.join(root, clone, '.git'), { recursive: true });
    fs.writeFileSync(path.join(root, clone, 'package.json'), '{"name":"companion-app"}');
  }
  const a = projectNameFromContent(line(path.join(root, 'companion-app-29072026-v1')), 'x');
  const b = projectNameFromContent(line(path.join(root, 'companion-app-30072026-v1-2')), 'x');
  assert.strictEqual(a, 'companion-app');
  assert.strictEqual(a, b);
  fs.rmSync(root, { recursive: true, force: true });
});

test('a scoped manifest name keeps only its own segment', () => {
  const fs = require('node:fs');
  const root = path.join(require('node:os').tmpdir(), `rt-scope-${process.pid}`);
  fs.mkdirSync(path.join(root, 'clone', '.git'), { recursive: true });
  fs.writeFileSync(path.join(root, 'clone', 'package.json'), '{"name":"@napster/learn-api"}');
  assert.strictEqual(projectNameFromContent(line(path.join(root, 'clone')), 'x'), 'learn-api');
  fs.rmSync(root, { recursive: true, force: true });
});

test('a template-default manifest name must not merge unrelated repos', () => {
  // Two apps scaffolded as "my-app" are different projects; the folder tells
  // them apart and the generic manifest name is refused.
  const fs = require('node:fs');
  const root = path.join(require('node:os').tmpdir(), `rt-generic-${process.pid}`);
  for (const repo of ['checkout-flow', 'admin-panel']) {
    fs.mkdirSync(path.join(root, repo, '.git'), { recursive: true });
    fs.writeFileSync(path.join(root, repo, 'package.json'), '{"name":"my-app"}');
  }
  const a = projectNameFromContent(line(path.join(root, 'checkout-flow')), 'x');
  const b = projectNameFromContent(line(path.join(root, 'admin-panel')), 'x');
  assert.strictEqual(a, 'checkout-flow');
  assert.strictEqual(b, 'admin-panel');
  fs.rmSync(root, { recursive: true, force: true });
});

test('a repo without a manifest keeps its folder name', () => {
  const fs = require('node:fs');
  const root = path.join(require('node:os').tmpdir(), `rt-nomanifest-${process.pid}`);
  fs.mkdirSync(path.join(root, 'ops-scripts', '.git'), { recursive: true });
  assert.strictEqual(projectNameFromContent(line(path.join(root, 'ops-scripts')), 'x'), 'ops-scripts');
  fs.rmSync(root, { recursive: true, force: true });
});

test('a broken manifest falls back to the folder name', () => {
  const fs = require('node:fs');
  const root = path.join(require('node:os').tmpdir(), `rt-broken-${process.pid}`);
  fs.mkdirSync(path.join(root, 'legacy-tool', '.git'), { recursive: true });
  fs.writeFileSync(path.join(root, 'legacy-tool', 'package.json'), '{not json');
  assert.strictEqual(projectNameFromContent(line(path.join(root, 'legacy-tool')), 'x'), 'legacy-tool');
  fs.rmSync(root, { recursive: true, force: true });
});

test('date-stamped copies with no manifest still merge on the stem', () => {
  // The screenshot case: loose copies with no .git and no manifest fell to the
  // folder basename and split one product across a channel per date.
  const fs = require('node:fs');
  const base = path.join(require('node:os').tmpdir(), `rt-stamp-${process.pid}`);
  const names = ['companion-app-11082026', 'companion-app-10082026', 'companion-app-05-08-2026'];
  for (const n of names) fs.mkdirSync(path.join(base, n), { recursive: true });
  const got = names.map((n) => projectNameFromContent(line(path.join(base, n)), 'x'));
  assert.deepStrictEqual(got, ['companion-app', 'companion-app', 'companion-app']);
  fs.rmSync(base, { recursive: true, force: true });
});

test('a git repo with a generic manifest still collapses its date stamp', () => {
  // manifest "app" is refused, so it falls to the basename — which is stamped.
  const fs = require('node:fs');
  const base = path.join(require('node:os').tmpdir(), `rt-stampgit-${process.pid}`);
  for (const n of ['companion-app-29072026-v1', 'companion-app-30072026-v2']) {
    fs.mkdirSync(path.join(base, n, '.git'), { recursive: true });
    fs.writeFileSync(path.join(base, n, 'package.json'), '{"name":"app"}');
  }
  const a = projectNameFromContent(line(path.join(base, 'companion-app-29072026-v1')), 'x');
  const b = projectNameFromContent(line(path.join(base, 'companion-app-30072026-v2')), 'x');
  assert.strictEqual(a, 'companion-app');
  assert.strictEqual(a, b);
  fs.rmSync(base, { recursive: true, force: true });
});

test('stamp stripping never eats a real name that ends in digits or a year', () => {
  const fs = require('node:fs');
  const base = path.join(require('node:os').tmpdir(), `rt-nostamp-${process.pid}`);
  for (const n of ['hiring-2026', 's3-mover', 'learn-admin-ui', 'web3-gateway']) {
    fs.mkdirSync(path.join(base, n), { recursive: true });
  }
  assert.strictEqual(projectNameFromContent(line(path.join(base, 'hiring-2026')), 'x'), 'hiring-2026');
  assert.strictEqual(projectNameFromContent(line(path.join(base, 's3-mover')), 'x'), 's3-mover');
  assert.strictEqual(projectNameFromContent(line(path.join(base, 'learn-admin-ui')), 'x'), 'learn-admin-ui');
  assert.strictEqual(projectNameFromContent(line(path.join(base, 'web3-gateway')), 'x'), 'web3-gateway');
  fs.rmSync(base, { recursive: true, force: true });
});

test('a bare version suffix and a non-date digit run never merge distinct repos', () => {
  // The dangerous direction: a -vN with no date, or an 8-digit run that is not a
  // real date, must keep sibling repos apart — merging has no visible symptom.
  const fs = require('node:fs');
  const base = path.join(require('node:os').tmpdir(), `rt-overmerge-${process.pid}`);
  for (const n of ['service-v1', 'service-v2', 'data-12345678', 'report-99999999']) {
    fs.mkdirSync(path.join(base, n), { recursive: true });
  }
  const v1 = projectNameFromContent(line(path.join(base, 'service-v1')), 'x');
  const v2 = projectNameFromContent(line(path.join(base, 'service-v2')), 'x');
  assert.strictEqual(v1, 'service-v1');
  assert.notStrictEqual(v1, v2);
  assert.strictEqual(projectNameFromContent(line(path.join(base, 'data-12345678')), 'x'), 'data-12345678');
  assert.strictEqual(projectNameFromContent(line(path.join(base, 'report-99999999')), 'x'), 'report-99999999');
  fs.rmSync(base, { recursive: true, force: true });
});

test('PHP, Python and Go repos name themselves too', () => {
  const fs = require('node:fs');
  const root = path.join(require('node:os').tmpdir(), `rt-poly-${process.pid}`);
  fs.mkdirSync(path.join(root, 'php-clone', '.git'), { recursive: true });
  fs.writeFileSync(path.join(root, 'php-clone', 'composer.json'), '{"name":"napster/billing-service"}');
  fs.mkdirSync(path.join(root, 'py-clone', '.git'), { recursive: true });
  fs.writeFileSync(path.join(root, 'py-clone', 'pyproject.toml'), '[project]\nname = "ml-pipeline"\nversion = "0.1"\n');
  fs.mkdirSync(path.join(root, 'go-clone', '.git'), { recursive: true });
  fs.writeFileSync(path.join(root, 'go-clone', 'go.mod'), 'module github.com/napster/ingest-gateway/v2\n\ngo 1.22\n');
  assert.strictEqual(projectNameFromContent(line(path.join(root, 'php-clone')), 'x'), 'billing-service');
  assert.strictEqual(projectNameFromContent(line(path.join(root, 'py-clone')), 'x'), 'ml-pipeline');
  assert.strictEqual(projectNameFromContent(line(path.join(root, 'go-clone')), 'x'), 'ingest-gateway');
  fs.rmSync(root, { recursive: true, force: true });
});
