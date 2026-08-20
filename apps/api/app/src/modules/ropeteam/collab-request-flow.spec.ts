import { beforeEach, describe, expect, it } from '@jest/globals';
import { BadRequestException, ForbiddenException } from '@nestjs/common';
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
import { ReportLlmClient } from './report-llm.client.js';
import { RopeteamRepository } from './ropeteam.repository.js';
import { RopeteamService } from './ropeteam.service.js';
import type { ShotStorageService } from './shot-storage.service.js';
import { ToolSessionStore } from './tool-session.store.js';
import type { RopeProject } from './ropeteam.types.js';

/**
 * Employee-to-employee collaboration: a member DISCOVERS a project and REQUESTS
 * access; a founder or org-staff APPROVER decides; approval grants read and the
 * project becomes readable. This exercises the existing services end to end and
 * pins the authorization POLICY the desktop surface relies on:
 *
 *   · requesting writes a `requested` grant and grants NOTHING (no read);
 *   · discovery exposes name + head-count only — never contents;
 *   · ONLY the founder or org staff may approve — an active collaborator may not;
 *   · a requester may never approve their own request;
 *   · a `declined` requester may ask again; a `revoked` one may not;
 *   · revoke still takes effect on the next read.
 */

const ORG = 'org-test';
const inOrg = <T>(actorId: string, role: OrgRole, fn: () => Promise<T>): Promise<T> =>
  runInOrg({ orgId: ORG, userId: actorId, role }, fn);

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

/** A DISCOVERABLE project with an explicit founder. */
const discoverable = (key: string, founderId: string): RopeProject => ({
  id: key,
  key,
  name: key,
  aliases: [],
  members: [{ memberId: founderId, lastActiveAt: '2026-07-29T10:00:00.000Z' }],
  createdBy: founderId,
  discoverable: true,
  createdAt: '2026-07-01T00:00:00.000Z',
  updatedAt: '2026-07-29T10:00:00.000Z',
});

const shotStorageStub = { configured: false } as unknown as ShotStorageService;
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

describe('Request → approve collaboration flow and its authorization policy', () => {
  let repo: RopeteamRepository;
  let access: ProjectAccessService;
  let doc: DocService;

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
      {} as unknown as NapsterClient,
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
    doc = new DocService(
      repo,
      ropeteam,
      teams,
      access,
      new DocLlmClient(cfg, new ReportLlmClient(cfg)),
      cfg,
      events,
    );

    // founder owns discoverable `proj`. alice/erin want in. carol becomes an
    // ACTIVE collaborator (to prove collaborators cannot approve). boss is staff.
    for (const id of ['founder', 'alice', 'erin', 'carol']) await usersRepo.create(user(id));
    await usersRepo.create(user('boss', { role: 'admin' }));
    await inOrg('founder', 'member', () => repo.saveProject(discoverable('proj', 'founder')));
  });

  // ── requesting is safe: writes a request, opens nothing, hides contents ──────
  it('a request writes `requested` and grants NO read; discovery shows only name/size', async () => {
    await inOrg('alice', 'member', () => access.request('alice', 'proj', {}));

    const grant = await inOrg('alice', 'member', () => repo.getProjectAccess('proj', 'alice'));
    expect(grant?.status).toBe('requested');

    // The request opened nothing.
    const canRead = await inOrg('alice', 'member', () => doc.canRead('alice', 'proj', 'member'));
    expect(canRead).toBe(false);

    const view = await inOrg('alice', 'member', () => doc.listProjectsFor('alice', 'member'));
    expect(view.mine.some((p) => p.key === 'proj')).toBe(false);
    const d = view.discoverable.find((p) => p.key === 'proj');
    expect(d).toBeDefined();
    expect(d?.requestable).toBe(true);
    expect(d?.accessStatus).toBe('requested');
    expect(typeof d?.memberCount).toBe('number');
    // Contents-safe: the discoverable tier carries NO activity/among-contents fields.
    expect(d).not.toHaveProperty('lastActiveAt');
    expect(d).not.toHaveProperty('sessions');
    expect(d).not.toHaveProperty('docs');
  });

  it('an UNDISCOVERABLE project answers a request as if it does not exist', async () => {
    await inOrg('founder', 'member', () =>
      repo.saveProject({ ...discoverable('secret', 'founder'), discoverable: false }),
    );
    await expect(
      inOrg('alice', 'member', () => access.request('alice', 'secret', {})),
    ).rejects.toThrow(/Unknown project/i);
  });

  // ── who may approve — the documented policy ──────────────────────────────────
  it('an ACTIVE COLLABORATOR cannot approve a request (only founder/staff can)', async () => {
    // carol becomes an active collaborator of proj.
    await inOrg('founder', 'member', () => access.invite('founder', 'proj', 'carol', {}, 'member'));
    await inOrg('carol', 'member', () => access.respond('carol', 'proj', true));
    expect(await inOrg('carol', 'member', () => doc.canRead('carol', 'proj', 'member'))).toBe(true);

    await inOrg('alice', 'member', () => access.request('alice', 'proj', {}));

    // carol can READ proj, but reading is not authority to admit others.
    await expect(
      inOrg('carol', 'member', () => access.decide('carol', 'proj', 'alice', true, 'member')),
    ).rejects.toBeInstanceOf(ForbiddenException);
    // alice is still only requested.
    expect((await inOrg('carol', 'member', () => repo.getProjectAccess('proj', 'alice')))?.status).toBe(
      'requested',
    );
  });

  it('a requester can NEVER approve their own request — at BOTH enforcement layers', async () => {
    // Layer 1: a plain requester is not an approver at all — blocked before the
    // self-decide check even matters.
    await inOrg('alice', 'member', () => access.request('alice', 'proj', {}));
    await expect(
      inOrg('alice', 'member', () => access.decide('alice', 'proj', 'alice', true, 'member')),
    ).rejects.toBeInstanceOf(ForbiddenException);

    // Layer 2: even someone who IS an approver (org staff here) cannot decide
    // their OWN request — the self-decide guard fires after authorization.
    await inOrg('boss', 'admin', () => access.request('boss', 'proj', {}));
    await expect(
      inOrg('boss', 'admin', () => access.decide('boss', 'proj', 'boss', true, 'admin')),
    ).rejects.toBeInstanceOf(BadRequestException);
    // boss's own request is untouched by the failed self-approval.
    expect((await inOrg('boss', 'admin', () => repo.getProjectAccess('proj', 'boss')))?.status).toBe(
      'requested',
    );
  });

  // ── approval grants access; the project becomes readable ─────────────────────
  it('the FOUNDER approves → active grant → readable → appears in the readable list', async () => {
    await inOrg('alice', 'member', () => access.request('alice', 'proj', {}));
    const g = await inOrg('founder', 'member', () =>
      access.decide('founder', 'proj', 'alice', true, 'member'),
    );
    expect(g.status).toBe('active');
    expect(await inOrg('alice', 'member', () => doc.canRead('alice', 'proj', 'member'))).toBe(true);
    const view = await inOrg('alice', 'member', () => doc.listProjectsFor('alice', 'member'));
    expect(view.mine.find((p) => p.key === 'proj')?.via).toBe('collaborator');
  });

  it('ORG STAFF (owner/admin) may also approve', async () => {
    await inOrg('erin', 'member', () => access.request('erin', 'proj', {}));
    const g = await inOrg('boss', 'admin', () => access.decide('boss', 'proj', 'erin', true, 'admin'));
    expect(g.status).toBe('active');
  });

  // ── decline / re-request / revoke ────────────────────────────────────────────
  it('a DECLINED requester may ask again', async () => {
    await inOrg('erin', 'member', () => access.request('erin', 'proj', {}));
    await inOrg('founder', 'member', () => access.decide('founder', 'proj', 'erin', false, 'member'));
    expect((await inOrg('erin', 'member', () => repo.getProjectAccess('proj', 'erin')))?.status).toBe(
      'declined',
    );
    const again = await inOrg('erin', 'member', () => access.request('erin', 'proj', {}));
    expect(again.status).toBe('requested');
  });

  it('a REVOKED member cannot re-request, and revoke takes effect on the next read', async () => {
    await inOrg('alice', 'member', () => access.request('alice', 'proj', {}));
    await inOrg('founder', 'member', () => access.decide('founder', 'proj', 'alice', true, 'member'));
    // Revoke still works exactly as before.
    const revoked = await inOrg('founder', 'member', () =>
      access.revoke('founder', 'proj', 'alice', 'member'),
    );
    expect(revoked.status).toBe('revoked');
    expect(await inOrg('alice', 'member', () => doc.canRead('alice', 'proj', 'member'))).toBe(false);
    // …and the revoked person may not simply re-request their way back in.
    await expect(
      inOrg('alice', 'member', () => access.request('alice', 'proj', {})),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});
