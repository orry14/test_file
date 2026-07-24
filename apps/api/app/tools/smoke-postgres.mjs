// Ad-hoc end-to-end smoke test of the Postgres repositories against a real DB.
// Not part of the suite — run manually with DATABASE_URL set. Exercises the
// non-trivial SQL translations: JSONB field queries, the TTL live view, `@>`
// containment, the upsert type-collision guard, and the soft-delete filter.
import assert from 'node:assert';
import { PostgresService } from '../build/modules/postgres/postgres.service.js';
import { PostgresBaseRepository } from '../build/modules/postgres/postgres-base.repository.js';
import { PostgresUsersRepository } from '../build/modules/users/users.repository.postgres.js';
import { PostgresTeamsRepository } from '../build/modules/teams/teams.repository.postgres.js';
import { PostgresTasksRepository } from '../build/modules/tasks/tasks.repository.postgres.js';
import { PostgresOtpStore } from '../build/modules/auth/otp.store.postgres.js';

const cfg = {
  isPostgresConfigured: () => true,
  postgresUrl: process.env.DATABASE_URL,
  dataTable: 'documents',
  database: { ssl: false },
};

const pg = new PostgresService(cfg);
const base = new PostgresBaseRepository(pg);
const users = new PostgresUsersRepository(base);
const teams = new PostgresTeamsRepository(base);
const tasks = new PostgresTasksRepository(base);
const otp = new PostgresOtpStore(base);

let failures = 0;
const check = async (name, fn) => {
  try {
    await fn();
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failures++;
    console.error(`  ✗ ${name}: ${err.message}`);
  }
};

try {
  await pg.ensureSchema();
  // Clean slate for repeatable runs.
  await pg.query('DELETE FROM documents');

  console.log('users:');
  await check('create + findById (point read)', async () => {
    await users.create({ id: 'u1', email: 'Alice@Napster.com', status: 'active', managerId: 'm1' });
    const u = await users.findById('u1');
    assert.equal(u.email, 'alice@napster.com', 'email lowercased');
  });
  await check('findByEmail (jsonb field, case-normalised)', async () => {
    const u = await users.findByEmail('alice@napster.com');
    assert.equal(u.id, 'u1');
  });
  await check('update (merge + version bump)', async () => {
    const u = await users.update('u1', { status: 'invited' });
    assert.equal(u.status, 'invited');
  });
  await check('listAssignable / listForAdmin / listDirectReports', async () => {
    await users.create({ id: 'u2', email: 'bob@napster.com', status: 'pending', managerId: 'm1' });
    const assignable = await users.listAssignable();
    assert.ok(assignable.some((u) => u.id === 'u1') && !assignable.some((u) => u.id === 'u2'));
    const admin = await users.listForAdmin();
    assert.ok(!admin.some((u) => u.id === 'u2'), 'pending excluded from admin list');
    const reports = await users.listDirectReports('m1');
    assert.equal(reports.length, 2);
  });

  console.log('teams:');
  await check('create + listForUser (@> containment) + findByName', async () => {
    await teams.create({
      id: 't1',
      name: 'Platform',
      members: [
        { userId: 'u1', role: 'lead' },
        { userId: 'u2', role: 'member' },
      ],
    });
    const forU1 = await teams.listForUser('u1');
    assert.equal(forU1.length, 1, 'u1 is a member');
    const none = await teams.listForUser('nobody');
    assert.equal(none.length, 0);
    const byName = await teams.findByName('  platform ');
    assert.equal(byName.id, 't1', 'case/space-insensitive name lookup');
  });

  console.log('tasks:');
  await check('create + list filters + soft delete (live view hides deleted)', async () => {
    await tasks.create({
      id: 'k1',
      ownerId: 'u1',
      teamId: 't1',
      status: 'open',
      source: 'manual',
      lastUpdate: '2026-07-01',
    });
    await tasks.create({
      id: 'k2',
      ownerId: 'u1',
      teamId: 't1',
      status: 'done',
      source: 'jira',
      lastUpdate: '2026-07-02',
    });
    const open = await tasks.list({ ownerId: 'u1', status: 'open' });
    assert.equal(open.length, 1);
    assert.equal((await tasks.list({ teamId: 't1' })).length, 2);
    await tasks.softDelete('k2', '2026-07-03');
    assert.equal(await tasks.findById('k2'), null, 'soft-deleted task not found');
    assert.equal((await tasks.list({ teamId: 't1' })).length, 1, 'soft-deleted excluded from list');
  });
  await check('reassignment moves partition', async () => {
    await tasks.update('k1', { ownerId: 'u2' });
    assert.equal((await tasks.list({ ownerId: 'u1' })).length, 0);
    assert.equal((await tasks.list({ ownerId: 'u2' })).length, 1);
  });

  console.log('otp (TTL / live view):');
  await check('set + get, then expired is hidden', async () => {
    await otp.set('alice@napster.com', 'hash123', 600);
    const rec = await otp.get('alice@napster.com');
    assert.equal(rec.hash, 'hash123');
    assert.equal((await otp.get('alice@napster.com')).attempts, 0);
    assert.equal(await otp.incrementAttempts('alice@napster.com'), 1);
    // Force-expire via a 0s TTL and confirm the live view hides it immediately.
    await otp.set('temp@napster.com', 'h', 1);
    await pg.query(
      `UPDATE documents SET expires_at = now() - interval '1 min' WHERE id = 'temp@napster.com'`,
    );
    assert.equal(await otp.get('temp@napster.com'), null, 'expired OTP hidden by live view');
  });

  console.log('upsert type-collision guard:');
  await check('refuses different type at same (pk,id)', async () => {
    let threw = false;
    try {
      await base.upsert('team', 'u1', { id: 'u1', name: 'collision' });
    } catch {
      threw = true;
    }
    assert.ok(threw, 'expected collision guard to throw (user already at (u1,u1))');
  });

  console.log(failures === 0 ? '\nALL SMOKE CHECKS PASSED' : `\n${failures} CHECK(S) FAILED`);
} catch (err) {
  console.error('FATAL:', err);
  failures++;
} finally {
  await pg.onModuleDestroy();
}
process.exit(failures === 0 ? 0 : 1);
