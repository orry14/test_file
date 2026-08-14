import { beforeEach, describe, expect, it } from '@jest/globals';
import { BadRequestException } from '@nestjs/common';
import { InvitesRepository } from './invites.repository.js';
import { MembershipsRepository } from './memberships.repository.js';
import { OrgsRepository } from './orgs.repository.js';
import { OrgsService } from './orgs.service.js';
import { deriveMembershipId, MAX_MEMBER_PROJECT_SYNC } from './orgs.types.js';
import type { TokenService } from '../auth/token.service.js';
import type { Org, OrgMembership } from './orgs.types.js';

const ORG = 'aaaaaaaa-0000-0000-0000-000000000001';
const USER = 'bbbbbbbb-0000-0000-0000-000000000002';

const org = (id: string): Org => ({
  id,
  slug: 'acme',
  name: 'Acme',
  autoJoinDomains: [],
  timezone: 'UTC',
  plan: 'free',
  seatLimit: 25,
  createdBy: 'creator',
  createdAt: new Date().toISOString(),
});

const membership = (orgId: string, userId: string): OrgMembership => ({
  id: deriveMembershipId(orgId, userId),
  orgId,
  userId,
  email: 'member@acme.com',
  role: 'member',
  status: 'active',
  joinedAt: new Date().toISOString(),
  tokenVersion: 1,
});

/**
 * memberProjectSync is the member's own project→org routing, expressed from one
 * org. It only ever stores 'sync'/'off' — a route to a DIFFERENT org can never
 * be recorded here, which is what keeps one client's project name out of
 * another client's membership.
 */
describe('member project sync', () => {
  let memberships: MembershipsRepository;
  let service: OrgsService;

  beforeEach(async () => {
    const repo = new OrgsRepository();
    memberships = new MembershipsRepository();
    service = new OrgsService(repo, memberships, {} as TokenService, new InvitesRepository());
    await repo.create(org(ORG));
    await memberships.create(membership(ORG, USER));
  });

  it('records a sync rule under the lowercased project name', async () => {
    const updated = await service.updateMemberProjectSync(ORG, USER, 'Ropeteam-API', 'sync');
    expect(updated.memberProjectSync).toEqual({ 'ropeteam-api': 'sync' });
  });

  it("'off' and 'sync' are the only values it can hold", async () => {
    await service.updateMemberProjectSync(ORG, USER, 'a', 'sync');
    const updated = await service.updateMemberProjectSync(ORG, USER, 'b', 'off');
    expect(updated.memberProjectSync).toEqual({ a: 'sync', b: 'off' });
  });

  it("'follow' clears the row so the project follows the default", async () => {
    await service.updateMemberProjectSync(ORG, USER, 'a', 'sync');
    const updated = await service.updateMemberProjectSync(ORG, USER, 'a', 'follow');
    expect(updated.memberProjectSync).toEqual({});
  });

  it('follow on an absent row is a no-op that reads the row back', async () => {
    const updated = await service.updateMemberProjectSync(ORG, USER, 'never-set', 'follow');
    expect(updated.memberProjectSync ?? {}).toEqual({});
  });

  it('a blank project name changes nothing', async () => {
    await service.updateMemberProjectSync(ORG, USER, 'a', 'sync');
    const updated = await service.updateMemberProjectSync(ORG, USER, '   ', 'off');
    expect(updated.memberProjectSync).toEqual({ a: 'sync' });
  });

  it('caps the map so a hostile client cannot grow it without bound', async () => {
    const full: Record<string, 'sync' | 'off'> = {};
    for (let i = 0; i < MAX_MEMBER_PROJECT_SYNC; i++) full[`p${i}`] = 'sync';
    await memberships.update(deriveMembershipId(ORG, USER), { memberProjectSync: full });

    await expect(
      service.updateMemberProjectSync(ORG, USER, 'one-too-many', 'sync'),
    ).rejects.toBeInstanceOf(BadRequestException);

    // Overwriting an existing key at the cap is still allowed — it grows nothing.
    const updated = await service.updateMemberProjectSync(ORG, USER, 'p0', 'off');
    expect(updated.memberProjectSync?.p0).toBe('off');
  });

  it('refuses a member who is not in the org', async () => {
    await expect(
      service.updateMemberProjectSync(ORG, 'not-a-member', 'a', 'sync'),
    ).rejects.toThrow();
  });

  // The roster is served to every plain member, and the map's 'off' rows carry
  // the project names of the member's OTHER clients — teammates never see it.
  it('the roster never carries anyone`s routing map', async () => {
    await service.updateMemberProjectSync(ORG, USER, 'other-client-api', 'off');
    const rows = await service.listMembers(ORG);
    expect(rows).toHaveLength(1);
    expect(rows[0]).not.toHaveProperty('memberProjectSync');
    // The stored row still holds it — only the roster read strips.
    const stored = await memberships.findByOrgAndUser(ORG, USER);
    expect(stored?.memberProjectSync).toEqual({ 'other-client-api': 'off' });
  });
});
