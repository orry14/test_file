const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const sync = require('./sync.cjs');

const SETTINGS = { sync: { enabled: true, endpoint: 'https://example.invalid/api/ropeteam' } };

function enrolled() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'merge-'));
  sync.init(dir);
  sync.ensureKeypair();
  sync.setIdentity({ memberId: 'm1', deviceId: 'd1', orgId: 'org1', name: 'T', email: 't@e.com' });
  return dir;
}

// ── Fix 2: readable projects (accepted invites) join the desktop list ─────────
test('mergeReadableProjects appends readable server-only projects', () => {
  const local = [{ name: 'alpha', sessions: 3, lastTs: '2026-08-10' }];
  const mine = [
    { key: 'alpha', name: 'alpha', lastActiveAt: '2026-08-11' }, // already local (by name)
    { key: 'beta', name: 'beta', lastActiveAt: '2026-08-09', via: 'collaborator' }, // new
  ];
  const rows = sync.mergeReadableProjects(local, mine);
  const beta = rows.find((r) => r.name === 'beta');
  assert.ok(beta, 'the readable-only project is appended');
  assert.strictEqual(beta.readable, true);
  assert.strictEqual(beta.sessions, 0);
  assert.strictEqual(beta.canonicalKey, 'beta');
  assert.strictEqual(beta.lastTs, '2026-08-09');
  // alpha is not duplicated, and the LOCAL row (with its real session count) wins.
  const alphas = rows.filter((r) => r.name.toLowerCase() === 'alpha');
  assert.strictEqual(alphas.length, 1);
  assert.strictEqual(alphas[0].sessions, 3);
});

test('mergeReadableProjects dedupes a local project against mine.key (case-insensitive)', () => {
  const local = [{ name: 'Ropeteam', sessions: 1, lastTs: '' }];
  const mine = [{ key: 'ropeteam', name: 'ropeteam' }];
  const rows = sync.mergeReadableProjects(local, mine);
  assert.strictEqual(rows.length, 1, 'no duplicate for a project already listed locally');
  assert.strictEqual(rows[0].sessions, 1);
  assert.ok(!rows[0].readable, 'the local row is left untouched (not flagged readable)');
});

test('mergeReadableProjects tolerates empty/missing inputs', () => {
  assert.deepStrictEqual(sync.mergeReadableProjects(undefined, undefined), []);
  assert.deepStrictEqual(sync.mergeReadableProjects([], null), []);
  const rows = sync.mergeReadableProjects([], [{ key: '', name: '' }]);
  assert.strictEqual(rows.length, 0, 'a nameless/keyless listing is skipped');
});

// ── Fix 3: the invite picker uses the assignable device route ─────────────────
test('fetchAssignableMembers posts to /members-assignable-device and returns members', async () => {
  const dir = enrolled();
  let hitUrl = '';
  sync.setTransportForTests(async (url) => {
    hitUrl = url;
    return {
      ok: true,
      status: 200,
      json: async () => ({
        success: true,
        data: {
          members: [
            { id: 'a', name: 'A', email: 'a@e.com', status: 'active' },
            { id: 'b', name: 'B', email: 'b@e.com', status: 'invited' },
          ],
        },
      }),
    };
  });
  const res = await sync.fetchAssignableMembers({ settings: SETTINGS });
  assert.ok(hitUrl.endsWith('/members-assignable-device'), `posted to ${hitUrl}`);
  assert.strictEqual(res.members.length, 2);
  assert.strictEqual(res.members[0].id, 'a');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('fetchAssignableMembers returns empty when sync is disabled/not enrolled', async () => {
  const res = await sync.fetchAssignableMembers({ settings: { sync: { enabled: false } } });
  assert.deepStrictEqual(res.members, []);
});

// ── Request-to-collaborate reuses the existing device request route ───────────
test('requestProjectAccess posts to /project-access-request-device', async () => {
  const dir = enrolled();
  let hit = '';
  sync.setTransportForTests(async (url) => {
    hit = url;
    return { ok: true, status: 200, json: async () => ({ success: true, data: { status: 'requested' } }) };
  });
  const res = await sync.requestProjectAccess({ settings: SETTINGS, projectKey: 'proj', note: 'please' });
  assert.ok(hit.endsWith('/project-access-request-device'), `posted to ${hit}`);
  assert.strictEqual(res.status, 'requested');
  fs.rmSync(dir, { recursive: true, force: true });
});
