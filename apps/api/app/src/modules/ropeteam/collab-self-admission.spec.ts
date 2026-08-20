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
import { ProjectRegistry } from './project-registry.js';
import { ReportLlmClient } from './report-llm.client.js';
import { RopeteamRepository } from './ropeteam.repository.js';
import { RopeteamService } from './ropeteam.service.js';
import type { ShotStorageService } from './shot-storage.service.js';
import { ToolSessionStore } from './tool-session.store.js';
import type { RopeProject, SessionSummary } from './ropeteam.types.js';

/**
 * THE SELF-ADMISSION HOLE — reproduced, then closed.
 *
 * ── THE VULNERABILITY ──────────────────────────────────────────────────────
 * `RopeProject.members` is a DERIVED roster: `setMemberActivity()` adds any
 * member whose synced session merely NAMES a project. The read door then read
 * that roster as permission (`grant === null && roster.has(actorId)`), so an
 * authenticated org member could read ANY project's context — decisions,
 * contributors, changes — by fabricating a session that names it, with no
 * grant and regardless of `discoverable`. No commit, no team, no invitation.
 *
 * ── THE INVARIANT ──────────────────────────────────────────────────────────
 * Roster membership (touch) must NEVER by itself grant read access. Native
 * access belongs only to the project's FOUNDER — the member the SERVER
 * recorded, from their authenticated device, as having established the project
 * (`createdBy`). It is server-verified provenance, never a client-supplied
 * session field, so it cannot be forged by sending more metadata. Everyone
 * else reaches the project through an explicit grant, the org chart, or staff.
 *
 * These tests drive the exact vulnerable code — `setMemberActivity` — the same
 * way a real `session_summaries` sync does, and assert the door stays shut.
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
const orgsStub = {
  findById: async () => ({ name: 'Test Org' }),
  findBranding: async () => null,
} as unknown as OrgsRepository;
const activeMembershipsStub = {
  findByOrgAndUser: async () => ({ status: 'active' }),
} as unknown as MembershipsRepository;

const user = (id: string, over: Partial<User> = {}): User =>
  ({
    id,
    email: `${id}@example.com`,
    role: 'member',
    status: 'active',
    createdAt: '2026-01-01T00:00:00.000Z',
    ...over,
  }) as User;

/** A project with an explicit founder — the post-fix model of a native project. */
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

const session = (id: string, projectName: string): SessionSummary =>
  ({
    sessionId: id,
    title: `work in ${id}`,
    description: `summary of ${id}`,
    project: projectName,
    startedAt: '2026-07-28T09:00:00.000Z',
    endedAt: '2026-07-29T09:00:00.000Z',
    costUsd: 1,
    private: false,
  }) as SessionSummary;

describe('Self-admission via fabricated session metadata', () => {
  let repo: RopeteamRepository;
  let service: DocService;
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
    service = new DocService(
      repo,
      ropeteam,
      teams,
      access,
      new DocLlmClient(cfg, new ReportLlmClient(cfg)),
      cfg,
      events,
    );

    // `owner` founded `secret`, an UNDISCOVERABLE project. `mallory` is an
    // ordinary org member with no relationship to it. `admin` is org staff.
    await usersRepo.create(user('owner'));
    await usersRepo.create(user('mallory'));
    await usersRepo.create(user('admin', { role: 'admin' }));
    await inOrg('owner', 'member', async () => {
      await repo.saveProject(project('secret', 'owner'));
    });
  });

  /** Exactly what a `session_summaries` sync does: name a project → onto the roster. */
  const fabricateSessionNaming = async (attackerId: string, projectKey: string): Promise<void> => {
    const registry = new ProjectRegistry(await repo.listProjects());
    registry.setMemberActivity(attackerId, [session('evil-1', projectKey)]);
    for (const p of registry.changed()) await repo.saveProject(p);
  };

  const rosterOf = async (key: string): Promise<string[]> => {
    const projects = await repo.listProjects();
    return (projects.find((p) => p.key === key)?.members ?? []).map((m) => m.memberId);
  };

  // ── the exploit, which must now fail ────────────────────────────────────────

  it('THE FIX: fabricating a session naming a project does NOT grant read access', async () => {
    await inOrg('mallory', 'member', async () => {
      expect(await service.canRead('mallory', 'secret')).toBe(false); // baseline
    });

    await fabricateSessionNaming('mallory', 'secret');

    // The touch DID land Mallory on the derived roster — that part is unchanged,
    // because the roster still drives display and attribution …
    expect(await rosterOf('secret')).toContain('mallory');

    // … but it must NOT open the read door. This is the whole vulnerability.
    await inOrg('mallory', 'member', async () => {
      expect(await service.canRead('mallory', 'secret')).toBe(false);
      await expect(service.getDocs('mallory', 'secret')).rejects.toThrow(/not visible/);
    });
  });

  it('self-admission cannot grant WRITE access either', async () => {
    await fabricateSessionNaming('mallory', 'secret');
    await inOrg('mallory', 'member', async () => {
      await expect(
        service.prepareDoc('mallory', { projectKey: 'secret', kind: 'prd' }),
      ).rejects.toThrow(/Not your project/);
    });
  });

  it('self-admission cannot grant the authority to ADMINISTER access', async () => {
    await fabricateSessionNaming('mallory', 'secret');
    await inOrg('mallory', 'member', async () => {
      // A self-admitted member must not be able to invite others in.
      await expect(access.invite('mallory', 'secret', 'admin')).rejects.toThrow(
        /Only people working on this project/,
      );
    });
  });

  it('an UNDISCOVERABLE project stays out of the self-admitter’s discovery listing', async () => {
    await fabricateSessionNaming('mallory', 'secret');
    await inOrg('mallory', 'member', async () => {
      const { mine, discoverable } = await service.listProjectsFor('mallory');
      const keys = [...mine, ...discoverable].map((p) => p.key);
      expect(keys).not.toContain('secret');
    });
  });

  it('naming project A cannot open project B — one project’s touch never crosses over', async () => {
    await inOrg('owner', 'member', () => repo.saveProject(project('other', 'owner')));
    await fabricateSessionNaming('mallory', 'secret'); // touches ONLY secret
    await inOrg('mallory', 'member', async () => {
      expect(await service.canRead('mallory', 'secret')).toBe(false);
      expect(await service.canRead('mallory', 'other')).toBe(false);
    });
  });

  // ── the legitimate paths, which must all still work ─────────────────────────

  it('the FOUNDER keeps native access with no grant', async () => {
    await inOrg('owner', 'member', async () => {
      expect(await service.canRead('owner', 'secret')).toBe(true);
      await expect(
        service.prepareDoc('owner', { projectKey: 'secret', kind: 'prd' }),
      ).resolves.toBeDefined();
    });
  });

  it('a legitimately GRANTED member gets in — the explicit-grant path is unaffected', async () => {
    await inOrg('owner', 'member', async () => {
      await access.invite('owner', 'secret', 'mallory');
      await access.respond('mallory', 'secret', true);
    });
    await inOrg('mallory', 'member', async () => {
      expect(await service.canRead('mallory', 'secret')).toBe(true);
    });
  });

  it('a granted member who is then REVOKED is denied — revoke still wins', async () => {
    await inOrg('owner', 'member', async () => {
      await access.invite('owner', 'secret', 'mallory');
      await access.respond('mallory', 'secret', true);
      await fabricateSessionNaming('mallory', 'secret'); // work while granted
      await access.revoke('owner', 'secret', 'mallory');
    });
    await inOrg('mallory', 'member', async () => {
      expect(await service.canRead('mallory', 'secret')).toBe(false);
      await expect(service.getDocs('mallory', 'secret')).rejects.toThrow(/revoked/i);
    });
  });

  it('org staff are unaffected — admin still reads by role', async () => {
    await inOrg('admin', 'admin', async () => {
      expect(await service.canRead('admin', 'secret', 'admin')).toBe(true);
    });
  });

  it('a REVOKED founder is denied WRITE too — the write door honors revoke like the read door', async () => {
    // Reachable via sanctioned admin: a granted collaborator (on the roster) is
    // promoted to founder, then revoked. The read door already denies them;
    // the write door must agree, not let a revoked founder generate/save/review.
    await inOrg('owner', 'member', async () => {
      await access.invite('owner', 'secret', 'mallory');
      await access.respond('mallory', 'secret', true);
      await fabricateSessionNaming('mallory', 'secret'); // now on the roster
    });
    // Make mallory the founder (they are a roster member) — the staff-gated
    // ProjectAdminService path, simulated here by the direct write it performs —
    // then org staff revokes their grant.
    const projects = await repo.listProjects();
    const secret = projects.find((p) => p.key === 'secret')!;
    await inOrg('admin', 'admin', () => repo.saveProject({ ...secret, createdBy: 'mallory' }));
    await inOrg('admin', 'admin', () => access.revoke('admin', 'secret', 'mallory', 'admin'));
    await inOrg('mallory', 'member', async () => {
      expect(await service.canRead('mallory', 'secret')).toBe(false); // read denied
      await expect(
        service.prepareDoc('mallory', { projectKey: 'secret', kind: 'prd' }),
      ).rejects.toThrow(/Not your project/); // write ALSO denied
      await expect(service.setReviewed('mallory', 'secret', 'prd', true)).rejects.toThrow(
        /own members/,
      );
    });
  });

  it('re-granting a self-admitter restores access with no repair step', async () => {
    await fabricateSessionNaming('mallory', 'secret');
    await inOrg('mallory', 'member', async () => {
      expect(await service.canRead('mallory', 'secret')).toBe(false);
    });
    await inOrg('owner', 'member', async () => {
      await access.invite('owner', 'secret', 'mallory');
      await access.respond('mallory', 'secret', true);
    });
    await inOrg('mallory', 'member', async () => {
      expect(await service.canRead('mallory', 'secret')).toBe(true);
    });
  });
});
