'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { assessFreshness, renderFreshness, sameRemote } = require('./freshness.cjs');

/**
 * The freshness signal exists because a measured failure happened: a
 * collaborator's Claude was served context newer than its checkout and had to
 * notice unaided. The tests that matter most are the ones that keep the signal
 * HONEST — a confident wrong verdict is worse than the silence it replaces.
 */

const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);
const REMOTE = 'https://github.com/acme/atlas.git';

const gitWith = (identity, contains) => ({
  localRepoIdentity: async () => identity,
  containsCommit: async () => contains,
});

const commits = (over = {}) => [
  { sha: SHA_A, at: '2026-08-18T10:00:00Z', branch: 'main', remote: REMOTE, ...over },
];

test('behind: the checkout lacks the newest recorded commit', async () => {
  const f = await assessFreshness({
    commits: commits(),
    dir: '/repo',
    git: gitWith({ ok: true, remote: REMOTE, head: SHA_B }, false),
  });
  assert.equal(f.state, 'behind');
  const text = renderFreshness(f, '2026-08-18T10:00:00Z');
  assert.match(text, /DOES NOT CONTAIN THAT COMMIT/);
  assert.match(text, /newer than your working copy/);
  // The exact trap from the real run: concluding "unimplemented" from absence.
  assert.match(text, /do not conclude that something is unimplemented/i);
});

test('current: the checkout already contains it', async () => {
  const f = await assessFreshness({
    commits: commits(),
    dir: '/repo',
    git: gitWith({ ok: true, remote: REMOTE, head: SHA_A }, true),
  });
  assert.equal(f.state, 'current');
  assert.match(renderFreshness(f, '2026-08-18'), /at least as new as this context/);
});

test('a missing origin is reported as unknown-remote, not as a mismatch', async () => {
  // "We cannot tell which repo this is" is a different fact from "this is a
  // different repo", and the second sends the reader hunting for a mismatch
  // that may not exist.
  const noRecorded = await assessFreshness({
    commits: [{ sha: SHA_A, at: '2026-08-18' }], // nothing recorded to compare
    dir: '/repo',
    git: gitWith({ ok: true, remote: REMOTE }, false),
  });
  assert.equal(noRecorded.state, 'unknown');
  assert.equal(noRecorded.reason, 'unknown-remote');
  assert.match(renderFreshness(noRecorded, '2026-08-18'), /origin to compare/);

  const noLocal = await assessFreshness({
    commits: commits(),
    dir: '/repo',
    git: gitWith({ ok: true, remote: undefined }, false),
  });
  assert.equal(noLocal.reason, 'unknown-remote');
});

test('a DIFFERENT repository never produces a verdict', async () => {
  const f = await assessFreshness({
    commits: commits(),
    dir: '/some/other/repo',
    git: gitWith({ ok: true, remote: 'https://github.com/acme/unrelated.git' }, false),
  });
  assert.equal(f.state, 'unknown', 'must not report "behind" against an unrelated checkout');
  assert.equal(f.reason, 'different-repository');
  assert.match(renderFreshness(f, '2026-08-18'), /UNKNOWN/);
});

test('not a repository, and git unable to answer, are both UNKNOWN', async () => {
  const notRepo = await assessFreshness({
    commits: commits(), dir: '/tmp', git: gitWith({ ok: false, reason: 'no-repo' }, null),
  });
  assert.equal(notRepo.state, 'unknown');
  assert.equal(notRepo.reason, 'not-a-repository');

  const noGit = await assessFreshness({
    commits: commits(), dir: '/repo', git: gitWith({ ok: true, remote: REMOTE }, null),
  });
  assert.equal(noGit.state, 'unknown');
  assert.equal(noGit.reason, 'git-unavailable');
});

test('no recorded commits says so, rather than implying the checkout is fine', async () => {
  const f = await assessFreshness({ commits: [], dir: '/repo', git: gitWith({ ok: true }, true) });
  assert.equal(f.state, 'unknown');
  assert.equal(f.reason, 'no-recorded-commits');
  const text = renderFreshness(f, '2026-08-18');
  assert.match(text, /no commit recorded/);
  assert.ok(!/contains that commit/.test(text));
});

test('malformed shas are ignored rather than compared', async () => {
  const f = await assessFreshness({
    commits: [{ sha: 'not-a-sha', at: '2026-08-18', remote: REMOTE }],
    dir: '/repo',
    git: gitWith({ ok: true, remote: REMOTE }, false),
  });
  assert.equal(f.reason, 'no-recorded-commits');
});

test('remote identity survives the shapes the same repo is cloned with', () => {
  assert.ok(sameRemote('https://github.com/acme/atlas.git', 'https://github.com/acme/atlas'));
  assert.ok(sameRemote('git@github.com:acme/atlas.git', 'https://github.com/acme/atlas'));
  assert.ok(sameRemote('https://github.com/Acme/Atlas.git', 'https://github.com/acme/atlas/'));
  assert.ok(!sameRemote('https://github.com/acme/atlas', 'https://github.com/acme/other'));
  assert.ok(!sameRemote(undefined, 'https://github.com/acme/atlas'));
  assert.ok(!sameRemote('https://github.com/acme/atlas', undefined));
});

test('every rendering states that source code is never uploaded', async () => {
  for (const [identity, contains] of [
    [{ ok: true, remote: REMOTE }, false],
    [{ ok: true, remote: REMOTE }, true],
    [{ ok: false, reason: 'no-repo' }, null],
  ]) {
    const f = await assessFreshness({ commits: commits(), dir: '/repo', git: gitWith(identity, contains) });
    assert.match(renderFreshness(f, '2026-08-18'), /never uploads or stores source code/);
  }
});

test('the local HEAD is never rendered — only the verdict', async () => {
  const f = await assessFreshness({
    commits: commits(), dir: '/repo',
    git: gitWith({ ok: true, remote: REMOTE, head: SHA_B, branch: 'secret-branch' }, false),
  });
  const text = renderFreshness(f, '2026-08-18');
  assert.ok(!text.includes(SHA_B), 'the reader’s own HEAD must not be echoed back');
  assert.ok(!text.includes('secret-branch'), 'nor their local branch name');
});
