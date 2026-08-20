import { beforeEach, describe, expect, it } from '@jest/globals';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { runInOrg } from '../../common/context/org-context.js';
import type { AppConfigService } from '../config/config.service.js';
import { MailService } from '../mail/mail.service.js';
import type { OrgRole } from '../orgs/orgs.types.js';
import type { OrgMembership } from '../orgs/orgs.types.js';
import { MembershipsRepository } from '../orgs/memberships.repository.js';
import { OrgsRepository } from '../orgs/orgs.repository.js';
import type { OrgsService } from '../orgs/orgs.service.js';
import type { InvitesService } from '../invites/invites.service.js';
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
import { ReportLlmClient } from './report-llm.client.js';
import type { RopeSyncContext } from './device-signature.guard.js';
import { RopeteamRepository } from './ropeteam.repository.js';
import { RopeteamService } from './ropeteam.service.js';
import type { ShotStorageService } from './shot-storage.service.js';
import { ToolSessionStore } from './tool-session.store.js';
import type { RopeProject } from './ropeteam.types.js';

/**
 * The desktop-accessibility gaps closed here, at the layer that owns them:
 *  · the INVITE picker must offer the same org roster the web does (listAssignable),
 *    not the teammate-scoped members-list — so a plain-member founder can invite anyone;
 *  · ACCEPTING an invitation must make the project READABLE, so the desktop can then
 *    surface it in the Projects list (the renderer merges doc.listProjectsFor's `mine`).
 * Both reuse the existing services and authorization — no second path.
 */

const ORG = 'org-test';
const inOrg = <T>(actorId: string, role: OrgRole, fn: () => Promise<T>): Promise<T> =>
  runInOrg({ orgId: ORG, userId: actorId, role }, fn);

const ctxOf = (memberId: string, role: OrgRole): RopeSyncContext =>
  ({ device: { memberId } as RopeSyncContext['device'], orgId: ORG, role }) as RopeSyncContext;

const user = (id: string, over: Partial<User> = {}): User =>
  ({
    id,
    email: `${id}@example.com`,
    name: id,
    role: 'member',
    status: 'active',
    createdAt: '2026-01-01T00:00:00.000Z',
    ...over,
  }) as User;

const membership = (userId: string, role: OrgRole = 'member'): OrgMembership =>
  ({
    id: '',
    orgId: ORG,
    userId,
    email: `${userId}@example.com`,
    role,
    status: 'active',
    joinedAt: '2026-01-02T00:00:00.000Z',
  }) as OrgMembership;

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

const activeMembershipsStub = {
  findByOrgAndUser: async () => ({ status: 'active' }),
} as unknown as MembershipsRepository;
const invitesStub = {
  createInvites: async () => ({ invited: [], skipped: [], failed: [] }),
} as unknown as InvitesService;
const orgsStub = {
  findById: async () => ({ name: 'Test Org' }),
  findBranding: async () => null,
} as unknown as OrgsRepository;

describe('Desktop collab gaps — assignable roster + accept-makes-readable', () => {
  let repo: RopeteamRepository;
  let ropeteam: RopeteamService;
  let access: ProjectAccessService;
  let doc: DocService;

  beforeEach(async () => {
    const usersRepo = new UsersRepository();
    // The REAL memberships repo — listAssignable fails closed without it, which
    // is exactly why the device twin must run inside the org scope.
    const memberships = new MembershipsRepository();
    const users = new UsersService(usersRepo, {} as AppConfigService, memberships);
    const teams = new TeamsService(new TeamsRepository(), users, activeMembershipsStub);
    const cfg = {
      ropeteam: { titlingApiKey: '', historyFrom: '', storyApiKey: '' },
      isStoryConfigured: () => false,
    } as unknown as AppConfigService;
    repo = new RopeteamRepository();
    ropeteam = new RopeteamService(
      repo,
      users,
      teams,
      new MailService({} as AppConfigService),
      { scheduleMemberSync: () => undefined } as unknown as NapsterKbSyncService,
      {} as unknown as NapsterClient,
      cfg,
      new ToolSessionStore(),
      { configured: false } as unknown as ShotStorageService,
      invitesStub,
      orgsStub,
      {} as unknown as OrgsService,
      {} as unknown as MembershipsRepository,
    );
    const events = new EventEmitter2();
    access = new ProjectAccessService(repo, users, events);
    doc = new DocService(
      repo,
      ropeteam,
      teams,
      access,
      new DocLlmClient(cfg, new ReportLlmClient(cfg)),
      cfg,
      events,
    );

    // Three org members, NONE sharing a team. `founder` owns `proj`.
    await usersRepo.create(user('founder'));
    await usersRepo.create(user('bob'));
    await usersRepo.create(user('carol'));
    await memberships.create(membership('founder'));
    await memberships.create(membership('bob'));
    await memberships.create(membership('carol'));
    await inOrg('founder', 'member', async () => {
      await repo.saveProject(project('proj', 'founder'));
    });
  });

  // ── Fix 3: the invite picker's roster ──────────────────────────────────────
  describe('getAssignableMembersForDevice (invite picker)', () => {
    it('returns the FULL org roster to a plain member — not teammate-scoped', async () => {
      const res = await ropeteam.getAssignableMembersForDevice(ctxOf('founder', 'member'));
      const ids = res.members.map((m) => m.id).sort();
      // bob and carol are NOT teammates of founder, yet a non-staff founder can
      // still pick them — the parity the web has via GET /users.
      expect(ids).toEqual(['bob', 'carol', 'founder']);
    });

    it('carries name/email/status so the picker can render and filter', async () => {
      const res = await ropeteam.getAssignableMembersForDevice(ctxOf('carol', 'member'));
      const bob = res.members.find((m) => m.id === 'bob');
      expect(bob).toMatchObject({ id: 'bob', email: 'bob@example.com', status: 'active' });
      expect(typeof bob?.name).toBe('string');
    });
  });

  // ── Fixes 1 + 2: accept → readable → will appear in the desktop list ────────
  describe('accepting an invitation makes the project readable', () => {
    it('a pending invite is NOT yet readable but IS in listMine (the banner)', async () => {
      await inOrg('founder', 'member', () => access.invite('founder', 'proj', 'carol', {}, 'member'));

      const readableBefore = await inOrg('carol', 'member', () =>
        doc.listProjectsFor('carol', 'member'),
      );
      expect(readableBefore.mine.some((p) => p.key === 'proj')).toBe(false);

      // The desktop banner reads this — a pending grant the member can answer.
      const mine = await inOrg('carol', 'member', () => access.listMine('carol'));
      expect(mine.some((g) => g.projectKey === 'proj' && g.status === 'pending')).toBe(true);
    });

    it('after respond(accept) the project appears in listProjectsFor.mine', async () => {
      await inOrg('founder', 'member', () => access.invite('founder', 'proj', 'carol', {}, 'member'));
      await inOrg('carol', 'member', () => access.respond('carol', 'proj', true));

      const readableAfter = await inOrg('carol', 'member', () =>
        doc.listProjectsFor('carol', 'member'),
      );
      const row = readableAfter.mine.find((p) => p.key === 'proj');
      expect(row).toBeDefined();
      expect(row?.via).toBe('collaborator');
      // This `mine` row is exactly what the desktop merges into its Projects list,
      // so the accepted project shows up without a web visit.
    });

    it('declining does NOT make it readable', async () => {
      await inOrg('founder', 'member', () => access.invite('founder', 'proj', 'carol', {}, 'member'));
      await inOrg('carol', 'member', () => access.respond('carol', 'proj', false));
      const readable = await inOrg('carol', 'member', () => doc.listProjectsFor('carol', 'member'));
      expect(readable.mine.some((p) => p.key === 'proj')).toBe(false);
    });
  });
});
