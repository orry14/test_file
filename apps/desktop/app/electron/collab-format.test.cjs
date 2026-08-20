const test = require('node:test');
const assert = require('node:assert');
// The renderer imports these same helpers (Vite resolves the .cjs); the tests
// require them directly. One source of truth for the three presentational fixes.
const CF = require('../src/lib/collab-format.cjs');

// ── Fix 1: the accept/decline banner's data ───────────────────────────────────
test('pendingInvitations keeps only pending grants that carry a projectKey', () => {
  const mine = [
    { projectKey: 'a', status: 'pending', projectName: 'A' },
    { projectKey: 'b', status: 'active', projectName: 'B' }, // active -> not an invite to answer
    { projectKey: '', status: 'pending', projectName: 'C' }, // no key -> unusable, skip
    { status: 'pending', projectName: 'D' }, // no key -> skip
  ];
  const pending = CF.pendingInvitations(mine);
  assert.strictEqual(pending.length, 1);
  assert.strictEqual(pending[0].projectKey, 'a');
  assert.deepStrictEqual(CF.pendingInvitations(undefined), []);
  assert.deepStrictEqual(CF.pendingInvitations(null), []);
});

// ── Fix 4: in-flight work never wears the collaborator "asked to join" label ───
test('workBadgeLabel is "in progress", not the collaborator "asked to join"', () => {
  assert.strictEqual(CF.workBadgeLabel(), 'in progress');
  assert.notStrictEqual(CF.workBadgeLabel(), 'asked to join');
});

// ── Fix 5: the Project-settings card is owner/admin only (no flash) ────────────
test('projectSettingsVisible is true ONLY for staff', () => {
  assert.strictEqual(CF.projectSettingsVisible(true), true);
  assert.strictEqual(CF.projectSettingsVisible(false), false);
  assert.strictEqual(CF.projectSettingsVisible(undefined), false);
  assert.strictEqual(CF.projectSettingsVisible(null), false);
  // Only a real boolean true opens it — a truthy non-boolean must not.
  assert.strictEqual(CF.projectSettingsVisible('owner'), false);
});

// ── Request-to-collaborate: the discovery access state drives the control ──────
test('accessState maps a grant status to the discovery UI state', () => {
  assert.strictEqual(CF.accessState(undefined), 'available');
  assert.strictEqual(CF.accessState(null), 'available');
  assert.strictEqual(CF.accessState('requested'), 'pending');
  assert.strictEqual(CF.accessState('declined'), 'declined');
  assert.strictEqual(CF.accessState('revoked'), 'revoked');
  assert.strictEqual(CF.accessState('active'), 'approved');
});

test('canRequestAccess offers a first ask or a retry — never pending/revoked/approved', () => {
  assert.strictEqual(CF.canRequestAccess('available'), true);
  assert.strictEqual(CF.canRequestAccess('declined'), true);
  // The policy the server enforces: no re-ask while pending, after a revoke, or
  // once approved. The UI must not offer a button the API would refuse.
  assert.strictEqual(CF.canRequestAccess('pending'), false);
  assert.strictEqual(CF.canRequestAccess('revoked'), false);
  assert.strictEqual(CF.canRequestAccess('approved'), false);
});
