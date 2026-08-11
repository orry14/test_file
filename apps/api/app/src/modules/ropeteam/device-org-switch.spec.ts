import { ForbiddenException } from '@nestjs/common';
import type { MembershipsRepository } from '../orgs/memberships.repository.js';
import { OrgsRepository } from '../orgs/orgs.repository.js';
import type { OrgsService } from '../orgs/orgs.service.js';
import type { OrgMembership } from '../orgs/orgs.types.js';
import type { AppConfigService } from '../config/config.service.js';
import { MailService } from '../mail/mail.service.js';
import { TeamsService } from '../teams/teams.service.js';
import { TeamsRepository } from '../teams/teams.repository.js';
import { UsersRepository } from '../users/users.repository.js';
import { UsersService } from '../users/users.service.js';
import type { InvitesService } from '../invites/invites.service.js';
import type { NapsterClient } from './napster-client.js';
import type { NapsterKbSyncService } from './napster-kb-sync.service.js';
import type { ShotStorageService } from './shot-storage.service.js';
import type { RopeSyncContext } from './device-signature.guard.js';
import { RopeteamRepository } from './ropeteam.repository.js';
import { RopeteamService } from './ropeteam.service.js';
import { ToolSessionStore } from './tool-session.store.js';

/**
 * The desktop's org switcher rides the device door: my-orgs lists the member's
 * enterable orgs, switch-org re-binds the device into one of them. The switch
 * must mirror AuthService.switchOrg's refusals exactly — same non-oracle
 * message for "not a member" and "removed", and an unredeemed invitation is
 * never quietly activated.
 */
describe('org switching over the device door', () => {
  let repo: RopeteamRepository;
  let usersRepo: UsersRepository;
  let memberships: Record<string, OrgMembership | null>;
  let service: RopeteamService;

  const ctx: RopeSyncContext = {
    device: {
      id: 'd1',
      orgId: 'org-a',
      memberId: 'abhi',
      deviceId: 'd1',
      publicKeyBase64: 'pubkey',
      status: 'active',
      enrolledAt: '2026-01-01T00:00:00.000Z',
    },
    orgId: 'org-a',
    role: 'member',
  };

  const membership = (orgId: string, status: OrgMembership['status']): OrgMembership => ({
    id: `${orgId}:abhi`,
    orgId,
    userId: 'abhi',
    email: 'abhi@b.com',
    role: 'member',
    status,
    joinedAt: '2026-01-01T00:00:00.000Z',
    tokenVersion: 0,
  });

  beforeEach(async () => {
    repo = new RopeteamRepository();
    usersRepo = new UsersRepository();
    memberships = {};
    await usersRepo.create({
      id: 'abhi',
      email: 'abhi@b.com',
      name: 'Abhi',
      status: 'active',
      role: 'member',
      createdAt: '2026-01-01T00:00:00.000Z',
    });
    const users = new UsersService(usersRepo, {} as AppConfigService);
    const membershipsStub = {
      findByOrgAndUser: async (orgId: string) => memberships[orgId] ?? null,
    } as unknown as MembershipsRepository;
    const orgsServiceStub = {
      listMyOrgs: async () => [
        { orgId: 'org-a', slug: 'a', name: 'Org A', timezone: 'UTC', role: 'member' },
        { orgId: 'org-b', slug: 'b', name: 'Org B', timezone: 'UTC', role: 'admin' },
      ],
    } as unknown as OrgsService;

    service = new RopeteamService(
      repo,
      users,
      new TeamsService(new TeamsRepository(), users, membershipsStub),
      new MailService({} as AppConfigService),
      { scheduleMemberSync: () => undefined } as unknown as NapsterKbSyncService,
      {} as unknown as NapsterClient,
      { ropeteam: { titlingApiKey: '', historyFrom: '' } } as unknown as AppConfigService,
      new ToolSessionStore(),
      { configured: false } as unknown as ShotStorageService,
      {} as unknown as InvitesService,
      {
        findById: async () => ({ name: 'Test Org' }),
        findBranding: async () => null,
      } as unknown as OrgsRepository,
      orgsServiceStub,
      membershipsStub,
    );
  });

  it('my-orgs marks the org the device is bound to, not just any membership', async () => {
    const res = await service.getMyOrgsForDevice(ctx);
    expect(res.orgs.map((o) => o.orgId)).toEqual(['org-a', 'org-b']);
    expect(res.orgs.find((o) => o.orgId === 'org-a')?.current).toBe(true);
    expect(res.orgs.find((o) => o.orgId === 'org-b')?.current).toBe(false);
  });

  it('requires an orgId in the signed body', async () => {
    await expect(service.switchOrgForDevice(ctx, undefined, 7)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await expect(service.switchOrgForDevice(ctx, '  ', 7)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('answers "no membership" and "deactivated" identically — no org oracle', async () => {
    const noRow = await service.switchOrgForDevice(ctx, 'org-b', 7).catch((e: Error) => e.message);
    memberships['org-b'] = membership('org-b', 'deactivated');
    const removed = await service
      .switchOrgForDevice(ctx, 'org-b', 8)
      .catch((e: Error) => e.message);
    expect(noRow).toBe(removed);
  });

  it('refuses an unredeemed invitation rather than quietly activating it', async () => {
    memberships['org-b'] = membership('org-b', 'invited');
    await expect(service.switchOrgForDevice(ctx, 'org-b', 7)).rejects.toThrow(/invitation/i);
  });

  it('never overwrites a device row the target org revoked', async () => {
    memberships['org-b'] = membership('org-b', 'active');
    await repo.saveDevice({
      id: 'd1',
      orgId: 'org-b',
      memberId: 'abhi',
      deviceId: 'd1',
      publicKeyBase64: 'pubkey',
      status: 'revoked',
      enrolledAt: '2026-01-01T00:00:00.000Z',
      revokedAt: '2026-02-01T00:00:00.000Z',
    });
    const err = await service.switchOrgForDevice(ctx, 'org-b', 7).catch((e: Error) => e);
    expect(err).toBeInstanceOf(ForbiddenException);
    // Same message as "no membership" — the refusal must not confirm the revocation.
    expect((err as Error).message).toBe('You do not have access to that organization.');
    const device = await repo.findDevice('abhi', 'd1');
    expect(device?.status).toBe('revoked');
  });

  it('consumes the seq and answers a replay without re-writing the device row', async () => {
    memberships['org-b'] = membership('org-b', 'active');
    await service.switchOrgForDevice(ctx, 'org-b', 7);
    expect(await repo.getLastSeq('abhi', 'd1')).toBe(7);

    // A revocation lands after the switch; the replayed envelope (duplicateOf
    // set by the guard) must answer without resurrecting the row.
    await repo.saveDevice({
      id: 'd1',
      orgId: 'org-b',
      memberId: 'abhi',
      deviceId: 'd1',
      publicKeyBase64: 'pubkey',
      status: 'revoked',
      enrolledAt: '2026-01-01T00:00:00.000Z',
      revokedAt: '2026-02-01T00:00:00.000Z',
    });
    const replay = { ...ctx, duplicateOf: { seq: 7 } } as RopeSyncContext;
    await expect(service.switchOrgForDevice(replay, 'org-b', 7)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect((await repo.findDevice('abhi', 'd1'))?.status).toBe('revoked');
  });

  it('re-binds the same device and key into the target org and hands back the identity', async () => {
    memberships['org-b'] = membership('org-b', 'active');
    const res = await service.switchOrgForDevice(ctx, 'org-b', 7);
    expect(res).toEqual({
      memberId: 'abhi',
      orgId: 'org-b',
      deviceId: 'd1',
      name: 'Abhi',
      email: 'abhi@b.com',
    });
    const device = await repo.findDevice('abhi', 'd1');
    expect(device?.orgId).toBe('org-b');
    expect(device?.publicKeyBase64).toBe('pubkey');
    expect(await repo.getSnapshot('abhi')).not.toBeNull();
  });
});
