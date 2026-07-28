const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { projectNameFromContent, projectLabelFromPath } = require('./dataReader.cjs');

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
