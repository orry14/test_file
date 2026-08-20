import { beforeEach, describe, expect, it } from '@jest/globals';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { runInOrg } from '../../common/context/org-context.js';
import type { AppConfigService } from '../config/config.service.js';
import { MailService } from '../mail/mail.service.js';
import type { OrgRole } from '../orgs/orgs.types.js';
import { OrgsRepository } from '../orgs/orgs.repository.js';
import type { MembershipsRepository } from '../orgs/memberships.repository.js';
import type { OrgsService } from '../orgs/orgs.service.js';
import { InvitesService } from '../invites/invites.service.js';
import { TeamsRepository } from '../teams/teams.repository.js';
import { TeamsService } from '../teams/teams.service.js';
import { UsersRepository } from '../users/users.repository.js';
import { UsersService } from '../users/users.service.js';
import type { User } from '../users/users.types.js';
import { DocLlmClient } from './doc-llm.client.js';
import { DocService } from './doc.service.js';
import type { NapsterClient } from './napster-client.js';
import type { NapsterKbSyncService } from './napster-kb-sync.service.js';
import { ProjectAccessService } from './project-access.service.js';
import { ProjectAdminService } from './project-admin.service.js';
import { ReportLlmClient } from './report-llm.client.js';
import { RopeteamController } from './ropeteam.controller.js';
import { RopeteamRepository } from './ropeteam.repository.js';
import { RopeteamService } from './ropeteam.service.js';
import type { ShotStorageService } from './shot-storage.service.js';
import { ToolSessionStore } from './tool-session.store.js';
import type { RopeSyncContext } from './device-signature.guard.js';
import type { SyncEnvelopeDto } from './dto/sync-envelope.dto.js';
import type { RopeProject } from './ropeteam.types.js';

/**
 * DEVICE TWINS of the collaboration-management routes — invite, revoke, and the
 * three project-admin settings — carry the same authorization as their JWT
 * siblings, because they call the SAME services. What must be proven at this
 * boundary is the wiring the web routes get from @CurrentUser for free: the
 * ACTOR is the enrolled device's member (`ctx.device.memberId`) and the role is
 * the device's org role (`ctx.role`) — both from the SERVER-verified envelope,
 * never from the request body. If a twin ever read the actor from the body, an
 * ordinary member could invite themselves or revoke anyone by sending an id.
 *
 * So every test drives the controller method directly with a synthetic context
 * and asserts: identical body, different signing device ⇒ different verdict.
 */

const ORG = 'org-test';
const inOrg = <T>(actorId: string, role: OrgRole, fn: () => Promise<T>): Promise<T> =>
  runInOrg({ orgId: ORG, userId: actorId, role }, fn);

/** The signed-envelope context a verified device request arrives with. */
const ctxOf = (memberId: string, role: OrgRole): RopeSyncContext =>
  ({ device: { memberId } as RopeSyncContext['device'], orgId: ORG, role }) as RopeSyncContext;
const env = (body: Record<string, unknown>): SyncEnvelopeDto => ({ body }) as unknown as SyncEnvelopeDto;

const user = (id: string, over: Partial<User> = {}): User =>
  ({
    id,
    email: `${id}@example.com`,
    role: 'member',
    status: 'active',
    createdAt: '2026-01-01T00:00:00.000Z',
    ...over,
  }) as User;

const project = (key: string, founderId: string): RopeProject => ({
  id: key,
  key,
  name: key,
  aliases: [],
  members: [{ memberId: founderId, lastActiveAt: '2026-07-29T10:00:00.000Z' }],
  createdBy: founderId,
  createdAt: '2026-07-01T00:00:00.000Z',
  updatedAt: '2026-07-29T10:00:00.000Z',
});

const shotStorageStub = {
  configured: false,
  key: () => '',
  put: async () => null,
  presign: async () => null,
  remove: async () => undefined,
} as unknown as ShotStorageService;
const invitesStub = {
  createInvites: async () => ({ invited: [], skipped: [], failed: [] }),
} as unknown as InvitesService;
const orgsStub = {
  findById: async () => ({ name: 'Test Org' }),
  findBranding: async () => null,
} as unknown as OrgsRepository;
const activeMembershipsStub = {
  findByOrgAndUser: async () => ({ status: 'active' }),
} as unknown as MembershipsRepository;

describe('Collab management — device twins (invite / revoke / project-admin)', () => {
  let repo: RopeteamRepository;
  let access: ProjectAccessService;
  let controller: RopeteamController;

  beforeEach(async () => {
    const usersRepo = new UsersRepository();
    const users = new UsersService(usersRepo, {} as AppConfigService);
    const teams = new TeamsService(new TeamsRepository(), users, activeMembershipsStub);
    const cfg = {
      ropeteam: { titlingApiKey: '', historyFrom: '', storyApiKey: '' },
      isStoryConfigured: () => false,
    } as unknown as AppConfigService;
    repo = new RopeteamRepository();
    const ropeteam = new RopeteamService(
      repo,
      users,
      teams,
      new MailService({} as AppConfigService),
      { scheduleMemberSync: () => undefined } as unknown as NapsterKbSyncService,
      {
        env: () => ({ apiKey: '', companionId: '', voiceId: '', provider: '', functionIds: [] }),
      } as unknown as NapsterClient,
      cfg,
      new ToolSessionStore(),
      shotStorageStub,
      invitesStub,
      orgsStub,
      {} as unknown as OrgsService,
      {} as unknown as MembershipsRepository,
    );
    const events = new EventEmitter2();
    access = new ProjectAccessService(repo, users, events);
    const doc = new DocService(
      repo,
      ropeteam,
      teams,
      access,
      new DocLlmClient(cfg, new ReportLlmClient(cfg)),
      cfg,
      events,
    );
    const projectAdmin = new ProjectAdminService(repo, users);

    // Only the four services these device twins touch are real; the rest of the
    // controller's collaborators are never reached by the methods under test.
    controller = new RopeteamController(
      ropeteam,
      undefined as never,
      undefined as never,
      undefined as never,
      undefined as never,
      doc,
      access,
      undefined as never,
      undefined as never,
      projectAdmin,
      undefined as never,
      undefined as never,
      undefined as never,
      undefined as never,
      undefined as never,
      undefined as never,
    );

    // `founder` established `proj`. `collab` and `mallory` are ordinary members
    // with no relationship to it. `boss` is org staff (role admin).
    await usersRepo.create(user('founder'));
    await usersRepo.create(user('collab'));
    await usersRepo.create(user('mallory'));
    await usersRepo.create(user('boss', { role: 'admin' }));
    await inOrg('founder', 'member', async () => {
      await repo.saveProject(project('proj', 'founder'));
    });
  });

  // ── invite ────────────────────────────────────────────────────────────────
  describe('project-access-invite-device', () => {
    const body = { projectKey: 'proj', memberId: 'collab' };

    it('lets the FOUNDER invite (actor from the envelope, not the body)', async () => {
      const grant = await inOrg('founder', 'member', () =>
        controller.inviteCollaboratorForDevice(ctxOf('founder', 'member'), env(body)),
      );
      expect(grant.status).toBe('pending');
      expect(grant.memberId).toBe('collab');
      expect(grant.invitedBy).toBe('founder');
    });

    it('lets org STAFF invite', async () => {
      const grant = await inOrg('boss', 'admin', () =>
        controller.inviteCollaboratorForDevice(ctxOf('boss', 'admin'), env(body)),
      );
      expect(grant.status).toBe('pending');
      expect(grant.invitedBy).toBe('boss');
    });

    it('REFUSES an ordinary member — identical body, non-founder signing device', async () => {
      await expect(
        inOrg('mallory', 'member', () =>
          controller.inviteCollaboratorForDevice(ctxOf('mallory', 'member'), env(body)),
        ),
      ).rejects.toThrow(/manage its access/i);
      // And nothing was written.
      const written = await inOrg('founder', 'member', () =>
        repo.getProjectAccess('proj', 'collab'),
      );
      expect(written).toBeNull();
    });
  });

  // ── revoke ────────────────────────────────────────────────────────────────
  describe('project-access-revoke-device', () => {
    beforeEach(async () => {
      // Give `collab` an active grant to revoke.
      await inOrg('founder', 'member', () =>
        controller.inviteCollaboratorForDevice(ctxOf('founder', 'member'), env({ projectKey: 'proj', memberId: 'collab' })),
      );
      await inOrg('collab', 'member', () =>
        controller.respondCollaboratorForDevice(ctxOf('collab', 'member'), env({ projectKey: 'proj', accept: true })),
      );
    });

    it('lets the FOUNDER revoke a collaborator', async () => {
      const g = await inOrg('founder', 'member', () =>
        controller.revokeCollaboratorForDevice(ctxOf('founder', 'member'), env({ projectKey: 'proj', memberId: 'collab' })),
      );
      expect(g.status).toBe('revoked');
    });

    it('lets a collaborator revoke THEIR OWN grant (leave)', async () => {
      const g = await inOrg('collab', 'member', () =>
        controller.revokeCollaboratorForDevice(ctxOf('collab', 'member'), env({ projectKey: 'proj', memberId: 'collab' })),
      );
      expect(g.status).toBe('revoked');
    });

    it("REFUSES an ordinary member revoking SOMEONE ELSE's grant", async () => {
      await expect(
        inOrg('mallory', 'member', () =>
          controller.revokeCollaboratorForDevice(ctxOf('mallory', 'member'), env({ projectKey: 'proj', memberId: 'collab' })),
        ),
      ).rejects.toThrow(/manage its access/i);
      const still = await inOrg('founder', 'member', () => repo.getProjectAccess('proj', 'collab'));
      expect(still?.status).toBe('active');
    });
  });

  // ── project-admin (founder / discoverability) ───────────────────────────────
  describe('project-admin device twins are owner/admin only', () => {
    it('lets STAFF inspect; REFUSES a member', async () => {
      const view = await inOrg('boss', 'admin', () =>
        controller.projectAdminInspectForDevice(ctxOf('boss', 'admin'), env({ projectKey: 'proj' })),
      );
      expect(view.founder?.memberId).toBe('founder');

      await expect(
        inOrg('mallory', 'member', () =>
          controller.projectAdminInspectForDevice(ctxOf('mallory', 'member'), env({ projectKey: 'proj' })),
        ),
      ).rejects.toThrow(/owner or admin/i);
    });

    it('lets STAFF toggle discoverability; REFUSES a member', async () => {
      const view = await inOrg('boss', 'admin', () =>
        controller.projectAdminSetDiscoverableForDevice(ctxOf('boss', 'admin'), env({ projectKey: 'proj', discoverable: true })),
      );
      expect(view.discoverable).toBe(true);

      await expect(
        inOrg('mallory', 'member', () =>
          controller.projectAdminSetDiscoverableForDevice(ctxOf('mallory', 'member'), env({ projectKey: 'proj', discoverable: true })),
        ),
      ).rejects.toThrow(/owner or admin/i);
    });

    it('REFUSES a member setting the founder', async () => {
      await expect(
        inOrg('mallory', 'member', () =>
          controller.projectAdminSetFounderForDevice(
            ctxOf('mallory', 'member'),
            env({ projectKey: 'proj', memberId: 'mallory' }),
          ),
        ),
      ).rejects.toThrow(/owner or admin/i);
      // The founder is unchanged.
      const view = await inOrg('boss', 'admin', () =>
        controller.projectAdminInspectForDevice(ctxOf('boss', 'admin'), env({ projectKey: 'proj' })),
      );
      expect(view.founder?.memberId).toBe('founder');
    });
  });

  // ── canManage on the collaborators panel ────────────────────────────────────
  describe('listCollaboratorsForDevice reports canManage by the same authz', () => {
    it('is true for the founder, false for a plain collaborator', async () => {
      // Grant collab active so they can READ the panel at all.
      await inOrg('founder', 'member', () =>
        controller.inviteCollaboratorForDevice(ctxOf('founder', 'member'), env({ projectKey: 'proj', memberId: 'collab' })),
      );
      await inOrg('collab', 'member', () =>
        controller.respondCollaboratorForDevice(ctxOf('collab', 'member'), env({ projectKey: 'proj', accept: true })),
      );

      const asFounder = await inOrg('founder', 'member', () =>
        controller.listCollaboratorsForDevice(ctxOf('founder', 'member'), env({ projectKey: 'proj' })),
      );
      expect(asFounder.canManage).toBe(true);

      const asCollab = await inOrg('collab', 'member', () =>
        controller.listCollaboratorsForDevice(ctxOf('collab', 'member'), env({ projectKey: 'proj' })),
      );
      expect(asCollab.canManage).toBe(false);
      // …but they can still SEE the panel (they can read the project).
      expect(Array.isArray(asCollab.collaborators)).toBe(true);
    });
  });
});
