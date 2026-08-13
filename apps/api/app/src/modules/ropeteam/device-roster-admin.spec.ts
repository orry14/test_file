import { ForbiddenException } from '@nestjs/common';
import type { MembershipsRepository } from '../orgs/memberships.repository.js';
import { OrgsRepository } from '../orgs/orgs.repository.js';
import type { OrgsService } from '../orgs/orgs.service.js';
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

/** Team assignment resolves everyone as an active member — not under test here. */
const activeMembershipsStub = {
  findByOrgAndUser: async () => ({ status: 'active' }),
} as unknown as MembershipsRepository;

/**
 * The desktop's Roles and Teams pages reach these ops over the device door.
 * They must refuse a non-admin the same way the web's @Roles guard does — a
 * device carries no role of its own, so the check lives in the op.
 */
describe('adminOpForDevice — roster admin', () => {
  let service: RopeteamService;
  let inviteCalls: { actor: unknown; input: unknown }[];
  let roleSetCalls: { orgId: string; actor: unknown; userId: string; role: string }[];

  const ctx = (role: 'admin' | 'member'): RopeSyncContext => ({
    device: {
      id: 'd1',
      orgId: 'org-test',
      memberId: 'abhi',
      deviceId: 'd1',
      publicKeyBase64: 'unused',
      status: 'active',
      enrolledAt: '2026-01-01T00:00:00.000Z',
    },
    orgId: 'org-test',
    role,
  });

  beforeEach(() => {
    inviteCalls = [];
    roleSetCalls = [];
    const users = new UsersService(new UsersRepository(), {} as AppConfigService);
    const invites = {
      createInvites: async (actor: unknown, input: unknown) => {
        inviteCalls.push({ actor, input });
        return { invited: [], skipped: [], failed: [] };
      },
    } as unknown as InvitesService;

    /** Org identity is decoration on these paths; branding is never under test. */
    const orgsStub = {
      findById: async () => ({ name: 'Test Org' }),
      findBranding: async () => null,
    } as unknown as OrgsRepository;

    /** role-set delegates here — the same door the JWT controller uses. */
    const orgsServiceStub = {
      setMemberRole: async (orgId: string, actor: unknown, userId: string, role: string) => {
        roleSetCalls.push({ orgId, actor, userId, role });
        return { role };
      },
    } as unknown as OrgsService;

    service = new RopeteamService(
      new RopeteamRepository(),
      users,
      new TeamsService(new TeamsRepository(), users, activeMembershipsStub),
      new MailService({} as AppConfigService),
      { scheduleMemberSync: () => undefined } as unknown as NapsterKbSyncService,
      {} as unknown as NapsterClient,
      { ropeteam: { titlingApiKey: '', historyFrom: '' } } as unknown as AppConfigService,
      new ToolSessionStore(),
      { configured: false } as unknown as ShotStorageService,
      invites,
      orgsStub,
      orgsServiceStub,
      {} as unknown as MembershipsRepository,
    );
  });

  it('serves the CSV template with the columns the importer reads', async () => {
    const res = (await service.adminOpForDevice(ctx('member'), {
      op: 'roster-template',
    })) as { csv: string };
    expect(res.csv).toContain('email');
    expect(res.csv.split('\n').length).toBeGreaterThan(1);
  });

  it('refuses a role change from a non-admin', async () => {
    await expect(
      service.adminOpForDevice(ctx('member'), { op: 'role-set', userId: 'u1', role: 'admin' }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(roleSetCalls).toHaveLength(0);
  });

  it('role-set writes the per-org membership role, not the legacy user role', async () => {
    await service.adminOpForDevice(ctx('admin'), { op: 'role-set', userId: 'u1', role: 'admin' });
    expect(roleSetCalls).toEqual([
      { orgId: 'org-test', actor: { id: 'abhi', role: 'admin' }, userId: 'u1', role: 'admin' },
    ]);
  });

  it('rejects a role the membership model does not know', async () => {
    await expect(
      service.adminOpForDevice(ctx('admin'), { op: 'role-set', userId: 'u1', role: 'superuser' }),
    ).rejects.toThrow(/admin or member/i);
    expect(roleSetCalls).toHaveLength(0);
  });

  it('refuses a roster import from a non-admin', async () => {
    await expect(
      service.adminOpForDevice(ctx('member'), { op: 'roster-import', csv: 'email\na@b.com\n' }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('refuses an invite from a non-admin', async () => {
    await expect(
      service.adminOpForDevice(ctx('member'), { op: 'user-invite', email: 'a@b.com' }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      service.adminOpForDevice(ctx('member'), { op: 'org-invite', emails: ['a@b.com'] }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(inviteCalls).toHaveLength(0);
  });

  it('rejects a CSV with no readable rows rather than importing nothing quietly', async () => {
    await expect(
      service.adminOpForDevice(ctx('admin'), { op: 'roster-import', csv: '' }),
    ).rejects.toThrow();
  });

  it('caps the CSV so it cannot blow the signed envelope past the body limit', async () => {
    const csv = 'email,name\n' + 'a@b.com,x\n'.repeat(200_000);
    await expect(
      service.adminOpForDevice(ctx('admin'), { op: 'roster-import', csv }),
    ).rejects.toThrow(/too large/i);
  });

  it('passes emails, role and team through to the same invite service the web uses', async () => {
    await service.adminOpForDevice(ctx('admin'), {
      op: 'org-invite',
      emails: ['one@b.com', 'two@b.com'],
      role: 'admin',
      teamId: 'team-1',
    });
    expect(inviteCalls).toHaveLength(1);
    expect(inviteCalls[0].input).toEqual({
      emails: ['one@b.com', 'two@b.com'],
      role: 'admin',
      teamId: 'team-1',
    });
  });

  it('defaults an unrecognised role to member rather than trusting the device', async () => {
    await service.adminOpForDevice(ctx('admin'), {
      op: 'org-invite',
      emails: ['one@b.com'],
      role: 'superuser',
    });
    expect((inviteCalls[0].input as { role: string }).role).toBe('member');
  });
});

/**
 * The desktop roster reads memberships, not user rows — so someone removed
 * from the roster (status reset to pending) kept showing in the app while the
 * web's /users list had already dropped them. The list also carries the
 * member's photo, which every People-view avatar draws.
 */
describe('the desktop roster over the device door', () => {
  const ctx: RopeSyncContext = {
    device: {
      id: 'd1',
      orgId: 'org-test',
      memberId: 'abhi',
      deviceId: 'd1',
      publicKeyBase64: 'unused',
      status: 'active',
      enrolledAt: '2026-01-01T00:00:00.000Z',
    },
    orgId: 'org-test',
    role: 'admin',
  };

  it('drops a removed member and carries avatars, like the web roster', async () => {
    const usersRepo = new UsersRepository();
    const membership = (userId: string, email: string) => ({
      id: `m-${userId}`,
      orgId: 'org-test',
      userId,
      email,
      role: 'member' as const,
      status: 'active' as const,
      joinedAt: '2026-01-01T00:00:00.000Z',
    });
    const memberships = {
      listForOrg: async () => [membership('keep', 'keep@b.com'), membership('gone', 'gone@b.com')],
    } as unknown as MembershipsRepository;
    const users = new UsersService(usersRepo, {} as AppConfigService, memberships);
    await usersRepo.create({
      id: 'keep',
      email: 'keep@b.com',
      status: 'active',
      role: 'member',
      createdAt: '2026-01-01T00:00:00.000Z',
      avatarDataUrl: 'data:image/png;base64,keep',
    });
    await usersRepo.create({
      id: 'gone',
      email: 'gone@b.com',
      status: 'pending',
      role: 'member',
      createdAt: '2026-01-01T00:00:00.000Z',
    });

    const service = new RopeteamService(
      new RopeteamRepository(),
      users,
      new TeamsService(new TeamsRepository(), users, activeMembershipsStub),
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
      {} as unknown as OrgsService,
      {} as unknown as MembershipsRepository,
    );

    const res = await service.getMembersListForDevice(ctx);
    expect(res.members.map((m) => m.id)).toEqual(['keep']);
    expect(res.members[0].avatarUrl).toBe('data:image/png;base64,keep');
  });

  it('user-remove unstaffs the member from every team, not just the roster', async () => {
    const usersRepo = new UsersRepository();
    const users = new UsersService(usersRepo, {} as AppConfigService);
    const teamsRepo = new TeamsRepository();
    await usersRepo.create({
      id: 'x',
      email: 'x@b.com',
      status: 'active',
      role: 'member',
      createdAt: '2026-01-01T00:00:00.000Z',
    });
    await teamsRepo.create({
      id: 't1',
      name: 'Rope',
      members: [{ userId: 'x', role: 'member', addedAt: '2026-01-01T00:00:00.000Z' }],
      createdBy: 'abhi',
      createdAt: '2026-01-01T00:00:00.000Z',
    });

    const service = new RopeteamService(
      new RopeteamRepository(),
      users,
      new TeamsService(teamsRepo, users, activeMembershipsStub),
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
      {} as unknown as OrgsService,
      {} as unknown as MembershipsRepository,
    );

    await service.adminOpForDevice(ctx, { op: 'user-remove', userId: 'x' });
    expect((await usersRepo.findById('x'))?.status).toBe('pending');
    expect((await teamsRepo.findById('t1'))?.members).toEqual([]);
  });
});
