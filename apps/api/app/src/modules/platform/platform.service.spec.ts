import { NotFoundException } from '@nestjs/common';
import { InvitesRepository } from '../orgs/invites.repository.js';
import { MembershipsRepository } from '../orgs/memberships.repository.js';
import { OrgsRepository } from '../orgs/orgs.repository.js';
import type { Org, OrgMembership } from '../orgs/orgs.types.js';
import { PlatformService } from './platform.service.js';

const ORG_A = '11111111-1111-4111-8111-111111111111';
const ORG_B = '22222222-2222-4222-8222-222222222222';

const org = (id: string, name: string, slug: string, seatLimit: number): Org => ({
  id,
  name,
  slug,
  seatLimit,
  autoJoinDomains: [],
  timezone: 'Asia/Kolkata',
  plan: 'standard',
  createdBy: 'founder',
  createdAt: '2026-01-01T00:00:00.000Z',
});

const member = (orgId: string, email: string, status: OrgMembership['status']): OrgMembership => ({
  id: `${orgId}:${email}`,
  orgId,
  userId: email,
  email,
  role: 'member',
  status,
  joinedAt: '2026-01-01T00:00:00.000Z',
  tokenVersion: 1,
});

describe('PlatformService', () => {
  let orgs: OrgsRepository;
  let memberships: MembershipsRepository;
  let invites: InvitesRepository;
  let service: PlatformService;

  beforeEach(async () => {
    orgs = new OrgsRepository();
    memberships = new MembershipsRepository();
    invites = new InvitesRepository();
    service = new PlatformService(orgs, memberships, invites);

    await orgs.create(org(ORG_A, 'Napster', 'napster', 25));
    await orgs.create(org(ORG_B, 'Acme', 'acme', 5));
    await memberships.create(member(ORG_A, 'a@example.com', 'active'));
    await memberships.create(member(ORG_A, 'b@example.com', 'invited'));
  });

  it('reports every org with its seat usage', async () => {
    const rows = await service.listOrgs();
    expect(rows.map((r) => r.slug).sort()).toEqual(['acme', 'napster']);
    const napster = rows.find((r) => r.slug === 'napster');
    expect(napster?.seats).toMatchObject({ active: 1, invited: 1, used: 2, limit: 25 });
  });

  it('changes the limit and returns the usage measured against it', async () => {
    const row = await service.setSeatLimit(ORG_A, 60, 'abhi@bmuse.com');
    expect(row.seats).toMatchObject({ used: 2, limit: 60, free: 58 });
    expect((await orgs.findById(ORG_A))?.seatLimit).toBe(60);
  });

  it('touches only the org named', async () => {
    await service.setSeatLimit(ORG_A, 60, 'abhi@bmuse.com');
    expect((await orgs.findById(ORG_B))?.seatLimit).toBe(5);
  });

  it('allows a limit below current usage without evicting anyone', async () => {
    // An operator winding a limit down after a downgrade is legitimate. Nobody
    // loses access; the org is simply full until usage drops.
    const row = await service.setSeatLimit(ORG_A, 1, 'abhi@bmuse.com');
    expect(row.seats).toMatchObject({ used: 2, limit: 1, free: 0 });
    expect((await memberships.listForOrg(ORG_A)).length).toBe(2);
  });

  it('rejects an org that does not exist', async () => {
    await expect(service.setSeatLimit('nope', 10, 'abhi@bmuse.com')).rejects.toThrow(
      NotFoundException,
    );
  });
});
