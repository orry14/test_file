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
import { RopeteamRepository } from './ropeteam.repository.js';
import { RopeteamService } from './ropeteam.service.js';
import type { ShotStorageService } from './shot-storage.service.js';
import { ToolSessionStore } from './tool-session.store.js';
import type { RopeProject } from './ropeteam.types.js';

/**
 * OWNER/ADMIN founder & discoverability management.
 *
 * `createdBy` (native access) and `discoverable` (requestability) both gate
 * authorization, so both are org-staff-only, audited, and never taken from
 * client-supplied session metadata. This is the sanctioned way to set a founder
 * on a legacy multi-member project the server refused to guess.
 */

const ORG = 'org-test';
const inOrg = <T>(actorId: string, role: OrgRole, fn: () => Promise<T>): Promise<T> =>
  runInOrg({ orgId: ORG, userId: actorId, role }, fn);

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
const orgsStub = { findById: async () => null } as unknown as OrgsRepository;
const activeMembershipsStub = {
  listForUser: async () => [],
} as unknown as MembershipsRepository;

const user = (id: string, over: Partial<User> = {}): User =>
  ({
    id,
    email: `${id}@example.com`,
    name: id.toUpperCase(),
    role: 'member',
    status: 'active',
    createdAt: '2026-01-01T00:00:00.000Z',
    ...over,
  }) as User;

/** A LEGACY multi-member project — no founder yet (the case this surface fixes). */
const legacyProject = (key: string, memberIds: string[], discoverable = false): RopeProject => ({
  id: key,
  key,
  name: key,
  aliases: [],
  members: memberIds.map((memberId) => ({ memberId, lastActiveAt: '2026-07-29T10:00:00.000Z' })),
  discoverable,
  // createdBy deliberately absent — a pre-fix legacy project.
  createdAt: '2026-07-01T00:00:00.000Z',
  updatedAt: '2026-07-29T10:00:00.000Z',
});

describe('ProjectAdminService — founder & discoverability', () => {
  let repo: RopeteamRepository;
  let admin: ProjectAdminService;
  let doc: DocService;
  let access: ProjectAccessService;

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
    doc = new DocService(
      repo,
      ropeteam,
      teams,
      access,
      new DocLlmClient(cfg, new ReportLlmClient(cfg)),
      cfg,
      events,
    );
    admin = new ProjectAdminService(repo, users);

    await usersRepo.create(user('alice')); // worked on the project
    await usersRepo.create(user('bob')); // worked on the project
    await usersRepo.create(user('carol')); // an org member who never touched it
    await usersRepo.create(user('newbie')); // an outsider
    await inOrg('alice', 'member', () =>
      repo.saveProject(legacyProject('platform', ['alice', 'bob'])),
    );
  });

  // ── inspect ──────────────────────────────────────────────────────────────

  it('inspect shows the (absent) founder, discoverability and eligible members — staff only', async () => {
    const view = await admin.inspect('platform', 'admin');
    expect(view.founder).toBeNull();
    expect(view.discoverable).toBe(false);
    expect(view.members.map((m) => m.memberId).sort()).toEqual(['alice', 'bob']);
    expect(view.members.every((m) => m.isFounder === false)).toBe(true);
  });

  // ── authorization: staff only, server-side ─────────────────────────────────

  it('an OWNER may set the founder', async () => {
    const view = await admin.setFounder('owner-user', 'platform', 'alice', {}, 'owner');
    expect(view.founder).toEqual({ memberId: 'alice', name: 'ALICE' });
  });

  it('an ADMIN may set the founder', async () => {
    const view = await admin.setFounder('some-admin', 'platform', 'bob', {}, 'admin');
    expect(view.founder?.memberId).toBe('bob');
  });

  it('an ORDINARY MEMBER may not — not even a member of the project', async () => {
    await expect(admin.setFounder('alice', 'platform', 'alice', {}, 'member')).rejects.toThrow(
      /owner or admin/,
    );
    await expect(admin.setDiscoverable('alice', 'platform', true, 'member')).rejects.toThrow(
      /owner or admin/,
    );
    await expect(admin.inspect('platform', 'member')).rejects.toThrow(/owner or admin/);
  });

  it('a WRONG-ORG staff role does not apply — staffness is per-org', async () => {
    // An admin of another org, acting here, carries their role IN THIS org,
    // which is not staff. The service reads that role, so cross-org admin is
    // refused at the service; the org-scoped repository refuses it again by
    // never resolving another org's project.
    await expect(admin.setFounder('foreign-admin', 'platform', 'alice', {}, 'member')).rejects.toThrow(
      /owner or admin/,
    );
  });

  it('a CROSS-PROJECT / unknown project is refused, learning nothing about what exists', async () => {
    await expect(admin.setFounder('some-admin', 'ghost', 'alice', {}, 'admin')).rejects.toThrow(
      /Unknown project/,
    );
    await expect(admin.inspect('ghost', 'admin')).rejects.toThrow(/Unknown project/);
  });

  // ── founder integrity ──────────────────────────────────────────────────────

  it('the founder must be a member who has worked on the project', async () => {
    // carol is a real active org member but not on this project's roster.
    await expect(admin.setFounder('some-admin', 'platform', 'carol', {}, 'admin')).rejects.toThrow(
      /worked on this project/,
    );
    await expect(admin.setFounder('some-admin', 'platform', 'ghost-id', {}, 'admin')).rejects.toThrow(
      /not on the roster/,
    );
  });

  it('setting a founder grants THAT member native read, and nobody else', async () => {
    await admin.setFounder('some-admin', 'platform', 'alice', {}, 'admin');
    await inOrg('alice', 'member', async () => {
      expect(await doc.canRead('alice', 'platform')).toBe(true); // founder reads natively
    });
    await inOrg('bob', 'member', async () => {
      expect(await doc.canRead('bob', 'platform')).toBe(false); // a co-worker still needs a grant
    });
  });

  it('an EXISTING correct founder is never disturbed, and re-setting it writes nothing', async () => {
    await inOrg('alice', 'member', () =>
      repo.saveProject({ ...legacyProject('secure', ['alice', 'bob']), createdBy: 'alice' }),
    );
    const before = (await repo.listProjects()).find((p) => p.key === 'secure')!.updatedAt;
    const view = await admin.setFounder('some-admin', 'secure', 'alice', {}, 'admin'); // no-op
    expect(view.founder?.memberId).toBe('alice');
    const after = (await repo.listProjects()).find((p) => p.key === 'secure')!.updatedAt;
    expect(after).toBe(before); // untouched
  });

  it('the confirmation token guards against a blind overwrite', async () => {
    await admin.setFounder('some-admin', 'platform', 'alice', {}, 'admin');
    // Another admin still thinks the founder is unset → refused.
    await expect(
      admin.setFounder('other-admin', 'platform', 'bob', { expectedCurrentFounder: null }, 'admin'),
    ).rejects.toThrow(/changed since you loaded it/);
    // Correct confirmation → allowed.
    const view = await admin.setFounder(
      'other-admin',
      'platform',
      'bob',
      { expectedCurrentFounder: 'alice' },
      'admin',
    );
    expect(view.founder?.memberId).toBe('bob');
  });

  // ── discoverable ────────────────────────────────────────────────────────────

  it('enabling discovery makes an undiscoverable project requestable by a non-member', async () => {
    // Baseline: undiscoverable → invisible + not requestable.
    await inOrg('newbie', 'member', async () => {
      const { discoverable } = await doc.listProjectsFor('newbie');
      expect(discoverable.map((p) => p.key)).not.toContain('platform');
      await expect(access.request('newbie', 'platform')).rejects.toThrow(/Unknown project/);
    });
    await admin.setDiscoverable('some-admin', 'platform', true, 'admin');
    await inOrg('newbie', 'member', async () => {
      const { discoverable } = await doc.listProjectsFor('newbie');
      expect(discoverable.map((p) => p.key)).toContain('platform');
      const req = await access.request('newbie', 'platform');
      expect(req.status).toBe('requested');
    });
  });

  it('DISABLING discovery really prevents unauthorized discovery and requests', async () => {
    await admin.setDiscoverable('some-admin', 'platform', true, 'admin');
    await admin.setDiscoverable('some-admin', 'platform', false, 'admin');
    await inOrg('newbie', 'member', async () => {
      const all = await doc.listProjectsFor('newbie');
      expect([...all.mine, ...all.discoverable].map((p) => p.key)).not.toContain('platform');
      // And the project stays unreadable — discovery never conferred access.
      await expect(doc.getDocs('newbie', 'platform')).rejects.toThrow(/not visible/);
      await expect(access.request('newbie', 'platform')).rejects.toThrow(/Unknown project/);
    });
  });

  it('setDiscoverable is idempotent — a no-op writes nothing', async () => {
    const before = (await repo.listProjects()).find((p) => p.key === 'platform')!.updatedAt;
    await admin.setDiscoverable('some-admin', 'platform', false, 'admin'); // already false
    const after = (await repo.listProjects()).find((p) => p.key === 'platform')!.updatedAt;
    expect(after).toBe(before);
  });
});
