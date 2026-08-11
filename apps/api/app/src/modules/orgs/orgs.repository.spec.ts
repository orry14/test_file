import { beforeEach, describe, expect, it } from '@jest/globals';
import { InvitesRepository } from './invites.repository.js';
import { MembershipsRepository } from './memberships.repository.js';
import { OrgsRepository } from './orgs.repository.js';
import {
  deriveMembershipId,
  isReservedSlug,
  isValidSlug,
  normalizeSlug,
  parseMembershipId,
  type Invite,
  type Org,
  type OrgMembership,
} from './orgs.types.js';

const ACME = 'aaaaaaaa-0000-0000-0000-000000000001';
const GLOBEX = 'bbbbbbbb-0000-0000-0000-000000000002';
const ALICE = 'cccccccc-0000-0000-0000-000000000003';
const BOB = 'dddddddd-0000-0000-0000-000000000004';

function org(id: string, slug: string, name = slug): Org {
  return {
    id,
    slug,
    name,
    autoJoinDomains: [],
    timezone: 'Asia/Kolkata',
    plan: 'free',
    seatLimit: 25,
    createdBy: ALICE,
    createdAt: '2026-01-01T00:00:00.000Z',
  };
}

function membership(orgId: string, userId: string, over: Partial<OrgMembership> = {}) {
  const base: OrgMembership = {
    id: deriveMembershipId(orgId, userId),
    orgId,
    userId,
    email: `${userId}@acme.com`,
    role: 'member',
    status: 'active',
    joinedAt: '2026-01-02T00:00:00.000Z',
    tokenVersion: 1,
  };
  return { ...base, ...over };
}

function invite(orgId: string, email: string, over: Partial<Invite> = {}): Invite {
  const base: Invite = {
    id: `invite-${email}-${orgId}`,
    orgId,
    email,
    role: 'member',
    tokenHash: `hash-of-${email}`,
    invitedBy: ALICE,
    createdAt: '2026-01-03T00:00:00.000Z',
    expiresAt: '2026-02-01T00:00:00.000Z',
  };
  return { ...base, ...over };
}

describe('membership ids', () => {
  it('is deterministic — the same pair always derives the same id', () => {
    expect(deriveMembershipId(ACME, ALICE)).toBe(deriveMembershipId(ACME, ALICE));
    expect(deriveMembershipId(ACME, ALICE)).toBe(`${ACME}:${ALICE}`);
  });

  it('differs per org for the same user — one human, many memberships', () => {
    expect(deriveMembershipId(ACME, ALICE)).not.toBe(deriveMembershipId(GLOBEX, ALICE));
  });

  it('round-trips back to its parts, so the id carries its own partition key', () => {
    expect(parseMembershipId(deriveMembershipId(ACME, ALICE))).toEqual({
      orgId: ACME,
      userId: ALICE,
    });
  });

  it('rejects anything that is not a membership id', () => {
    expect(parseMembershipId('no-separator')).toBeNull();
    expect(parseMembershipId(':leading')).toBeNull();
    expect(parseMembershipId('trailing:')).toBeNull();
  });
});

describe('slugs', () => {
  it('accepts lowercase alphanumerics and inner hyphens, 2–40 chars', () => {
    expect(isValidSlug('ac')).toBe(true);
    expect(isValidSlug('acme-corp')).toBe(true);
    expect(isValidSlug('a1-2b3')).toBe(true);
    expect(isValidSlug('a'.repeat(40))).toBe(true);
  });

  it('rejects the wrong shape', () => {
    expect(isValidSlug('a')).toBe(false); // too short
    expect(isValidSlug('a'.repeat(41))).toBe(false); // too long
    expect(isValidSlug('Acme')).toBe(false); // uppercase
    expect(isValidSlug('acme corp')).toBe(false); // space
    expect(isValidSlug('acme_corp')).toBe(false); // underscore
    expect(isValidSlug('acme.corp')).toBe(false); // dot
    expect(isValidSlug('-acme')).toBe(false); // leading hyphen
    expect(isValidSlug('acme-')).toBe(false); // trailing hyphen
    expect(isValidSlug('')).toBe(false);
  });

  it('rejects reserved slugs — they collide with platform hosts and routes', () => {
    for (const reserved of [
      'api',
      'app',
      'www',
      'admin',
      'help',
      'mail',
      'auth',
      'status',
      'docs',
      'blog',
      'static',
    ]) {
      expect(isReservedSlug(reserved)).toBe(true);
      expect(isValidSlug(reserved)).toBe(false);
    }
    expect(isReservedSlug('acme')).toBe(false);
  });

  it('normalises human input into a candidate slug', () => {
    expect(normalizeSlug('  Acme Corp  ')).toBe('acme-corp');
    expect(normalizeSlug('Acme_Corp.Inc')).toBe('acme-corp-inc');
    expect(normalizeSlug('Acme   ///   Corp')).toBe('acme-corp');
    expect(normalizeSlug('café ☕ corp')).toBe('caf-corp');
    expect(normalizeSlug('--acme--')).toBe('acme');
  });

  it('truncates to 40 chars without leaving a trailing hyphen', () => {
    // 39 chars then a hyphen then more: the cut lands on the hyphen.
    const normalized = normalizeSlug(`${'a'.repeat(39)}-bbbb`);
    expect(normalized).toBe('a'.repeat(39));
    expect(isValidSlug(normalized)).toBe(true);
  });

  it('can normalise to something still invalid — callers must re-validate', () => {
    // The documented contract: normalisation is best-effort, not a guarantee.
    expect(normalizeSlug('!!!')).toBe('');
    expect(isValidSlug(normalizeSlug('!!!'))).toBe(false);
    expect(isValidSlug(normalizeSlug('Admin'))).toBe(false);
  });
});

describe('OrgsRepository (in-memory contract)', () => {
  let repo: OrgsRepository;
  beforeEach(() => {
    repo = new OrgsRepository();
  });

  it('creates and reads back by id and by slug', async () => {
    await repo.create(org(ACME, 'acme', 'Acme'));
    expect((await repo.findById(ACME))?.name).toBe('Acme');
    expect((await repo.findBySlug('acme'))?.id).toBe(ACME);
  });

  it('lowercases the slug on write so lookups match', async () => {
    await repo.create({ ...org(ACME, 'ACME'), slug: 'ACME' });
    expect((await repo.findBySlug('acme'))?.id).toBe(ACME);
    expect((await repo.findBySlug('ACME'))?.id).toBe(ACME);
  });

  it('reports slug availability', async () => {
    expect(await repo.slugExists('acme')).toBe(false);
    await repo.create(org(ACME, 'acme'));
    expect(await repo.slugExists('acme')).toBe(true);
  });

  it('patches without letting the id move', async () => {
    await repo.create(org(ACME, 'acme', 'Acme'));
    const updated = await repo.update(ACME, { name: 'Acme Inc', id: GLOBEX } as Partial<Org>);
    expect(updated).toMatchObject({ id: ACME, name: 'Acme Inc', slug: 'acme' });
  });

  it('returns null when patching an org that does not exist', async () => {
    expect(await repo.update('nope', { name: 'x' })).toBeNull();
  });

  it('lists every org name-ordered', async () => {
    await repo.create(org(GLOBEX, 'globex', 'Globex'));
    await repo.create(org(ACME, 'acme', 'Acme'));
    expect((await repo.listAll()).map((o) => o.name)).toEqual(['Acme', 'Globex']);
  });
});

describe('MembershipsRepository (in-memory contract)', () => {
  let repo: MembershipsRepository;
  beforeEach(() => {
    repo = new MembershipsRepository();
  });

  it('creates a membership under the derived id, ignoring a caller-supplied one', async () => {
    const created = await repo.create(membership(ACME, ALICE, { id: 'bogus' }));
    expect(created.id).toBe(deriveMembershipId(ACME, ALICE));
    expect(await repo.findById(created.id)).toEqual(created);
  });

  it('lowercases the email so roster lookups and sorting are stable', async () => {
    const created = await repo.create(membership(ACME, ALICE, { email: 'Alice@Acme.com' }));
    expect(created.email).toBe('alice@acme.com');
  });

  it('resolves the per-request "who is this caller, here?" lookup', async () => {
    await repo.create(membership(ACME, ALICE, { role: 'owner' }));
    expect(await repo.findByOrgAndUser(ACME, ALICE)).toMatchObject({ role: 'owner' });
    expect(await repo.findByOrgAndUser(GLOBEX, ALICE)).toBeNull();
    expect(await repo.findByOrgAndUser(ACME, BOB)).toBeNull();
  });

  it('re-creating the same pair updates the row instead of duplicating it', async () => {
    await repo.create(membership(ACME, ALICE, { role: 'member' }));
    await repo.create(membership(ACME, ALICE, { role: 'admin' }));
    expect(await repo.listForOrg(ACME)).toHaveLength(1);
    expect((await repo.findByOrgAndUser(ACME, ALICE))?.role).toBe('admin');
  });

  it('lists an org roster, optionally filtered by status, email-ordered', async () => {
    await repo.create(membership(ACME, BOB, { email: 'bob@acme.com' }));
    await repo.create(membership(ACME, ALICE, { email: 'alice@acme.com', status: 'invited' }));
    await repo.create(membership(GLOBEX, ALICE, { email: 'alice@globex.com' }));

    expect((await repo.listForOrg(ACME)).map((m) => m.email)).toEqual([
      'alice@acme.com',
      'bob@acme.com',
    ]);
    expect((await repo.listForOrg(ACME, 'active')).map((m) => m.email)).toEqual(['bob@acme.com']);
    expect((await repo.listForOrg(ACME, 'invited')).map((m) => m.email)).toEqual([
      'alice@acme.com',
    ]);
    expect(await repo.listForOrg(ACME, 'deactivated')).toEqual([]);
  });

  it('lists every org one person belongs to — the cross-org read', async () => {
    await repo.create(membership(ACME, ALICE, { role: 'owner' }));
    await repo.create(membership(GLOBEX, ALICE, { role: 'member' }));
    await repo.create(membership(ACME, BOB));

    const alices = await repo.listForUser(ALICE);
    expect(alices.map((m) => m.orgId)).toEqual([ACME, GLOBEX]);
    // Same human, different role per org — the reason role cannot live on User.
    expect(alices.map((m) => m.role)).toEqual(['owner', 'member']);
    expect(await repo.listForUser('nobody')).toEqual([]);
  });

  it('patches per-org profile fields', async () => {
    const created = await repo.create(membership(ACME, ALICE));
    const updated = await repo.update(created.id, {
      displayName: 'Alice A.',
      managerId: BOB,
      onboardingCompletedAt: '2026-01-05T00:00:00.000Z',
      role: 'admin',
      tokenVersion: 2,
    });
    expect(updated).toMatchObject({
      displayName: 'Alice A.',
      managerId: BOB,
      role: 'admin',
      tokenVersion: 2,
    });
  });

  it('refuses to let a patch move a membership to another org or person', async () => {
    const created = await repo.create(membership(ACME, ALICE));
    const updated = await repo.update(created.id, {
      orgId: GLOBEX,
      userId: BOB,
    } as Partial<OrgMembership>);
    expect(updated).toMatchObject({ id: created.id, orgId: ACME, userId: ALICE });
  });

  it('returns null when patching a membership that does not exist', async () => {
    expect(await repo.update(deriveMembershipId(ACME, 'ghost'), { role: 'admin' })).toBeNull();
  });

  it('deactivating keeps the row but frees the seat', async () => {
    const created = await repo.create(membership(ACME, ALICE));
    await repo.create(membership(ACME, BOB));
    expect(await repo.countActiveForOrg(ACME)).toBe(2);

    await repo.update(created.id, { status: 'deactivated', deactivatedAt: '2026-02-01T00:00:00Z' });
    expect(await repo.countActiveForOrg(ACME)).toBe(1);
    expect(await repo.findByOrgAndUser(ACME, ALICE)).not.toBeNull();
  });

  it('counts seats per org, not globally', async () => {
    await repo.create(membership(ACME, ALICE));
    await repo.create(membership(GLOBEX, ALICE));
    await repo.create(membership(GLOBEX, BOB));
    expect(await repo.countActiveForOrg(ACME)).toBe(1);
    expect(await repo.countActiveForOrg(GLOBEX)).toBe(2);
  });
});

describe('InvitesRepository (in-memory contract)', () => {
  let repo: InvitesRepository;
  const now = '2026-01-10T00:00:00.000Z';
  beforeEach(() => {
    repo = new InvitesRepository();
  });

  it('resolves an invite by its token hash — the pre-auth redemption lookup', async () => {
    await repo.create(invite(ACME, 'new@acme.com'));
    expect((await repo.findByTokenHash('hash-of-new@acme.com'))?.orgId).toBe(ACME);
    expect(await repo.findByTokenHash('hash-of-nothing')).toBeNull();
  });

  it('returns spent invites from the token lookup so the caller can explain why', async () => {
    const created = await repo.create(invite(ACME, 'new@acme.com'));
    await repo.update(created.id, { acceptedAt: now });
    expect(await repo.findByTokenHash('hash-of-new@acme.com')).toMatchObject({ acceptedAt: now });
  });

  it('lists only pending invites for the org, newest first', async () => {
    await repo.create(invite(ACME, 'a@acme.com', { createdAt: '2026-01-01T00:00:00.000Z' }));
    await repo.create(invite(ACME, 'b@acme.com', { createdAt: '2026-01-02T00:00:00.000Z' }));
    await repo.create(invite(ACME, 'gone@acme.com', { revokedAt: now }));
    await repo.create(invite(ACME, 'in@acme.com', { acceptedAt: now }));
    await repo.create(invite(ACME, 'old@acme.com', { expiresAt: '2026-01-05T00:00:00.000Z' }));
    await repo.create(invite(GLOBEX, 'other@globex.com'));

    expect((await repo.listPendingForOrg(ACME, now)).map((i) => i.email)).toEqual([
      'b@acme.com',
      'a@acme.com',
    ]);
  });

  it('finds a pending invite by email within one org only', async () => {
    await repo.create(invite(ACME, 'Dup@acme.com'));
    await repo.create(invite(GLOBEX, 'dup@acme.com'));

    expect((await repo.findPendingByEmail(ACME, 'dup@acme.com', now))?.orgId).toBe(ACME);
    // The same person invited to two orgs at once is normal, not a conflict.
    expect((await repo.findPendingByEmail(GLOBEX, 'DUP@acme.com', now))?.orgId).toBe(GLOBEX);
    expect(await repo.findPendingByEmail(ACME, 'someone@else.com', now)).toBeNull();
  });

  it('stops matching once an invite is revoked', async () => {
    const created = await repo.create(invite(ACME, 'x@acme.com'));
    expect(await repo.findPendingByEmail(ACME, 'x@acme.com', now)).not.toBeNull();
    await repo.update(created.id, { revokedAt: now });
    expect(await repo.findPendingByEmail(ACME, 'x@acme.com', now)).toBeNull();
  });

  it('refuses to let a patch move an invite to another org', async () => {
    const created = await repo.create(invite(ACME, 'x@acme.com'));
    expect(await repo.update(created.id, { orgId: GLOBEX } as Partial<Invite>)).toMatchObject({
      orgId: ACME,
    });
  });

  it('returns null when patching an invite that does not exist', async () => {
    expect(await repo.update('nope', { revokedAt: now })).toBeNull();
  });
});
