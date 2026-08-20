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
 * What "Revoke" means — pinned end to end.
 *
 * ── THE BUG THIS FILE EXISTS FOR ───────────────────────────────────────────
 * `RopeProject.members` is a DERIVED roster: ProjectRegistry.setMemberActivity()
 * adds anyone whose synced sessions name the project. It records TOUCH. Every
 * authorization door read it as though it recorded PERMISSION, so a
 * collaborator who was granted access, did work, and was then revoked kept
 * everything — reads, writes, and the authority to administer other people's
 * access. The revoke landed on the grant and the roster quietly carried them.
 *
 * ── THE RULE ───────────────────────────────────────────────────────────────
 * `invite()` refuses anyone already on the roster, so a grant row can only
 * exist for someone who was not a member when it was written. If they are on
 * the roster now, that entry is a CONSEQUENCE of the grant and cannot be
 * independent evidence for it. Therefore: once a grant row exists it is the
 * authority, and `active` is the only status that opens anything.
 *
 * Three axes, kept distinct, and the tests below are grouped by them:
 *   · native project membership — on the roster, no grant row
 *   · Collab-granted access     — an active grant row
 *   · revoked Collab access     — a grant row that is not active
 *
 * The roster entry itself is never deleted: the work happened, and re-granting
 * must restore access with no repair step.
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

const project = (key: string, memberIds: string[]): RopeProject => ({
  id: key,
  key,
  name: key,
  aliases: [],
  members: memberIds.map((memberId) => ({
    memberId,
    lastActiveAt: '2026-07-29T10:00:00.000Z',
  })),
  createdBy: memberIds[0],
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

describe('Collab revoke semantics', () => {
  let repo: RopeteamRepository;
  let service: DocService;
  let access: ProjectAccessService;
  // Hoisted so the org-chart tests below can put real people on a real team.
  // Every test before them left this repository empty, which is precisely why
  // the third axis of assertReadable went unexercised for so long.
  let teamsRepo: TeamsRepository;
  let usersRepo: UsersRepository;

  beforeEach(async () => {
    usersRepo = new UsersRepository();
    const users = new UsersService(usersRepo, {} as AppConfigService);
    teamsRepo = new TeamsRepository();
    const teams = new TeamsService(teamsRepo, users, activeMembershipsStub);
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

    // `owner` works on alpha natively. `guest` works on nothing. `admin` is org
    // staff. `beta` is the unrelated project nobody's grant names.
    await usersRepo.create(user('owner'));
    await usersRepo.create(user('guest'));
    await usersRepo.create(user('admin', { role: 'admin' }));
    await inOrg('owner', 'member', async () => {
      await repo.saveProject(project('alpha', ['owner']));
      await repo.saveProject(project('beta', ['owner']));
    });
  });

  /** Put `memberId` on `projectKey`'s roster the way a real sync does. */
  const contributeTo = async (memberId: string, projectKey: string): Promise<void> => {
    const registry = new ProjectRegistry(await repo.listProjects());
    registry.setMemberActivity(memberId, [session('s1', projectKey)]);
    for (const p of registry.changed()) await repo.saveProject(p);
  };

  const rosterOf = async (key: string): Promise<string[]> => {
    const projects = await repo.listProjects();
    return (projects.find((p) => p.key === key)?.members ?? []).map((m) => m.memberId);
  };

  const grant = async (): Promise<void> => {
    await access.invite('owner', 'alpha', 'guest');
    await access.respond('guest', 'alpha', true);
  };

  // ── axis 1: native project membership ─────────────────────────────────────
  it('native project member → allowed', async () => {
    await inOrg('owner', 'member', async () => {
      expect(await service.canRead('owner', 'alpha')).toBe(true);
    });
  });

  it('native project member keeps write access — no grant row, nothing to override', async () => {
    await inOrg('owner', 'member', async () => {
      await expect(
        service.prepareDoc('owner', { projectKey: 'alpha', kind: 'prd' }),
      ).resolves.toBeDefined();
    });
  });

  // ── axis 2: Collab-granted access ─────────────────────────────────────────
  it('active collaborator → allowed', async () => {
    await inOrg('owner', 'member', async () => {
      await grant();
      expect(await service.canRead('guest', 'alpha')).toBe(true);
    });
  });

  it('pending collaborator → denied', async () => {
    await inOrg('owner', 'member', async () => {
      await access.invite('owner', 'alpha', 'guest');
      expect(await service.canRead('guest', 'alpha')).toBe(false);
    });
  });

  it('active collaborator on an unrelated project → denied', async () => {
    await inOrg('owner', 'member', async () => {
      await grant();
      expect(await service.canRead('guest', 'beta')).toBe(false);
    });
  });

  // ── axis 3: revoked Collab access ─────────────────────────────────────────
  it('revoked collaborator → denied', async () => {
    await inOrg('owner', 'member', async () => {
      await grant();
      await access.revoke('owner', 'alpha', 'guest');
      expect(await service.canRead('guest', 'alpha')).toBe(false);
    });
  });

  /**
   * THE REGRESSION. The roster entry is created by the real mechanism —
   * ProjectRegistry.setMemberActivity, the same call the sync path makes — so
   * this fails if the fix is reverted rather than merely restating it.
   */
  it('collaborator contributes → still denied after revoke', async () => {
    await inOrg('owner', 'member', async () => {
      await grant();
      await contributeTo('guest', 'alpha');

      // The setup is genuine: they really are on the derived roster now, and
      // that is exactly what used to carry them past the revoke.
      expect(await rosterOf('alpha')).toContain('guest');
      expect(await service.canRead('guest', 'alpha')).toBe(true);

      await access.revoke('owner', 'alpha', 'guest');

      expect(await service.canRead('guest', 'alpha')).toBe(false);
      // History is not rewritten to achieve it — the work happened.
      expect(await rosterOf('alpha')).toContain('guest');
    });
  });

  it('a revoked contributor cannot write to the project either', async () => {
    await inOrg('owner', 'member', async () => {
      await grant();
      await contributeTo('guest', 'alpha');
      await access.revoke('owner', 'alpha', 'guest');

      await expect(
        service.prepareDoc('guest', { projectKey: 'alpha', kind: 'prd' }),
      ).rejects.toThrow(/not your project/i);
      await expect(service.setReviewed('guest', 'alpha', 'prd', true)).rejects.toThrow();
    });
  });

  it('a revoked contributor cannot administer access — no re-opening the door', async () => {
    await inOrg('owner', 'member', async () => {
      await grant();
      await contributeTo('guest', 'alpha');
      await access.revoke('owner', 'alpha', 'guest');

      // The escalation the roster used to allow: invite an accomplice, or
      // revoke the people who could have noticed.
      await expect(access.invite('guest', 'alpha', 'admin')).rejects.toThrow(/manage its access/i);
      await expect(access.revoke('guest', 'alpha', 'owner')).rejects.toThrow(/manage its access/i);
    });
  });

  it('re-granting restores access with no repair step', async () => {
    await inOrg('owner', 'member', async () => {
      await grant();
      await contributeTo('guest', 'alpha');
      await access.revoke('owner', 'alpha', 'guest');
      expect(await service.canRead('guest', 'alpha')).toBe(false);

      await access.invite('owner', 'alpha', 'guest');
      await access.respond('guest', 'alpha', true);
      expect(await service.canRead('guest', 'alpha')).toBe(true);
    });
  });

  // ── unchanged surfaces ────────────────────────────────────────────────────
  it('org staff behaviour is unchanged by any grant state', async () => {
    await inOrg('admin', 'admin', async () => {
      expect(await service.canRead('admin', 'alpha', 'admin')).toBe(true);
      await grant();
      await contributeTo('guest', 'alpha');
      await access.revoke('owner', 'alpha', 'guest');
      expect(await service.canRead('admin', 'alpha', 'admin')).toBe(true);
      expect(await service.canRead('admin', 'beta', 'admin')).toBe(true);
    });
  });

  it("the owner's own access survives granting and revoking someone else", async () => {
    await inOrg('owner', 'member', async () => {
      await grant();
      await contributeTo('guest', 'alpha');
      await access.revoke('owner', 'alpha', 'guest');
      expect(await service.canRead('owner', 'alpha')).toBe(true);
      await expect(
        service.prepareDoc('owner', { projectKey: 'alpha', kind: 'prd' }),
      ).resolves.toBeDefined();
    });
  });

  it('a stranger with no grant and no roster entry → denied', async () => {
    await inOrg('guest', 'member', async () => {
      expect(await service.canRead('guest', 'alpha')).toBe(false);
    });
  });

  // ── axis 3: the org chart, and what a revoke does to it ───────────────────
  //
  // THIS BLOCK EXISTS BECAUSE THE SUITE WAS BLIND HERE. Every test above
  // constructs a TeamsService over an EMPTY TeamsRepository, so
  // `listTeammateIds` only ever returned the caller and the third axis of
  // `assertReadable` — "someone else on the roster is a teammate of yours" —
  // could never fire. A revoked collaborator who shared a team with any project
  // member kept reading the docs, and nothing in CI could see it.
  //
  // The rule being pinned: a revoke is a statement about THIS PROJECT and ends
  // access to it. It does not dissolve the team, and it does not touch what the
  // org chart shows about anything else.
  /** Put real people on a real team, so `listTeammateIds` has something to say. */
  const putOnTeam = async (...userIds: string[]): Promise<void> => {
    await teamsRepo.create({
      id: 'team-platform',
      name: 'Platform',
      members: userIds.map((userId) => ({
        userId,
        role: 'member',
        addedAt: '2026-07-01T00:00:00.000Z',
      })),
      createdBy: 'admin',
      createdAt: '2026-07-01T00:00:00.000Z',
    });
  };

  it('teammate of a project member, with no grant at all → allowed (org chart stands)', async () => {
    await usersRepo.create(user('mate'));
    await putOnTeam('owner', 'mate');
    await inOrg('mate', 'member', async () => {
      expect(await service.canRead('mate', 'alpha')).toBe(true);
    });
  });

  it('REVOKED collaborator who shares a team with a project member → DENIED', async () => {
    // The exact hole the audit found. Before the axis-0 deny, the grant was
    // revoked, the roster entry was ignored — and then axis 3 let them
    // straight back in through the side door, because `owner` is on the
    // roster and is their teammate.
    await putOnTeam('owner', 'guest');
    await inOrg('owner', 'member', async () => {
      await grant();
      await contributeTo('guest', 'alpha');
      await access.revoke('owner', 'alpha', 'guest');
    });
    await inOrg('guest', 'member', async () => {
      expect(await service.canRead('guest', 'alpha')).toBe(false);
      await expect(service.getDocs('guest', 'alpha')).rejects.toThrow(/revoked/i);
    });
  });

  it('revoking one project does not touch the same person on another project', async () => {
    // Org-level visibility is a separate channel and must survive. `beta` is
    // owned by the same teammate and was never part of the revoke.
    await putOnTeam('owner', 'guest');
    await inOrg('owner', 'member', async () => {
      await grant();
      await access.revoke('owner', 'alpha', 'guest');
    });
    await inOrg('guest', 'member', async () => {
      expect(await service.canRead('guest', 'alpha')).toBe(false);
      expect(await service.canRead('guest', 'beta')).toBe(true);
    });
  });

  it('a PENDING invitation never removes access the person already had', async () => {
    // `grantWithdrawn` is true for pending, so keying the denial on it would
    // mean that merely inviting a teammate locked them out until they replied.
    // `grantRevoked` is narrower for exactly this reason.
    await putOnTeam('owner', 'guest');
    await inOrg('owner', 'member', async () => {
      await access.invite('owner', 'alpha', 'guest');
    });
    await inOrg('guest', 'member', async () => {
      expect(await service.canRead('guest', 'alpha')).toBe(true);
    });
  });

  it('a DECLINED invitation likewise leaves org-chart access intact', async () => {
    await putOnTeam('owner', 'guest');
    await inOrg('owner', 'member', async () => {
      await access.invite('owner', 'alpha', 'guest');
    });
    await inOrg('guest', 'member', async () => {
      await access.respond('guest', 'alpha', false);
      expect(await service.canRead('guest', 'alpha')).toBe(true);
    });
  });

  it('org staff keep access to a project they were revoked from', async () => {
    // Revoking a project grant is not a way to strip an admin of admin.
    await putOnTeam('owner', 'admin');
    await inOrg('owner', 'member', async () => {
      await access.invite('owner', 'alpha', 'admin');
      await access.respond('admin', 'alpha', true);
      await access.revoke('owner', 'alpha', 'admin');
    });
    await inOrg('admin', 'admin', async () => {
      expect(await service.canRead('admin', 'alpha', 'admin')).toBe(true);
    });
  });

  it('re-granting after a revoke restores access with no repair step', async () => {
    await putOnTeam('owner', 'guest');
    await inOrg('owner', 'member', async () => {
      await grant();
      await contributeTo('guest', 'alpha');
      await access.revoke('owner', 'alpha', 'guest');
    });
    await inOrg('guest', 'member', async () => {
      expect(await service.canRead('guest', 'alpha')).toBe(false);
    });
    await inOrg('owner', 'member', async () => {
      await access.invite('owner', 'alpha', 'guest');
      await access.respond('guest', 'alpha', true);
    });
    await inOrg('guest', 'member', async () => {
      expect(await service.canRead('guest', 'alpha')).toBe(true);
    });
  });
});
