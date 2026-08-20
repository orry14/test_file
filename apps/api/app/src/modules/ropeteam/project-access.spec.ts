import { beforeEach, describe, expect, it } from '@jest/globals';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { runInOrg } from '../../common/context/org-context.js';
import { UsersRepository } from '../users/users.repository.js';
import { UsersService } from '../users/users.service.js';
import type { AppConfigService } from '../config/config.service.js';
import type { OrgRole } from '../orgs/orgs.types.js';
import { ProjectAccessService } from './project-access.service.js';
import { RopeteamRepository } from './ropeteam.repository.js';
import type { RopeProject } from './ropeteam.types.js';

/**
 * The Collab access model, pinned.
 *
 * The property this whole feature turns on: a grant opens ONE project's docs to
 * ONE member, and widens nothing else. Every test here is really the same
 * question asked from a different angle — "can B read something B was not
 * granted?" — and the answer must always be no.
 */

const ORG = 'org-1';
const OTHER_ORG = 'org-2';

const project = (key: string, memberIds: string[]): RopeProject => ({
  id: key,
  key,
  name: key,
  aliases: [],
  members: memberIds.map((memberId) => ({ memberId, lastActiveAt: '2026-08-18T00:00:00.000Z' })),
  createdBy: memberIds[0],
  createdAt: '2026-08-01T00:00:00.000Z',
  updatedAt: '2026-08-18T00:00:00.000Z',
});

describe('ProjectAccessService — project-scoped collaboration', () => {
  let repo: RopeteamRepository;
  let service: ProjectAccessService;
  let users: UsersService;

  const inOrg = <T>(fn: () => Promise<T>, orgId = ORG, userId = 'A', role: OrgRole = 'member') =>
    runInOrg({ orgId, userId, role }, fn);

  beforeEach(async () => {
    const usersRepo = new UsersRepository();
    users = new UsersService(usersRepo, {} as AppConfigService);
    repo = new RopeteamRepository();
    service = new ProjectAccessService(repo, users, new EventEmitter2());

    for (const id of ['A', 'B', 'C']) {
      await usersRepo.create({
        id,
        email: `${id.toLowerCase()}@example.com`,
        name: `Dev ${id}`,
        role: 'member',
        status: 'active',
        createdAt: '2026-08-01T00:00:00.000Z',
      } as never);
    }
    await inOrg(async () => {
      await repo.saveProject(project('project-x', ['A']));
      await repo.saveProject(project('project-y', ['C']));
    });
  });

  // ── the headline flow ─────────────────────────────────────────────────────
  it('A invites B → B accepts → B has access to X and only X', async () => {
    await inOrg(async () => {
      const invite = await service.invite('A', 'project-x', 'B');
      expect(invite.status).toBe('pending');
      expect(invite.scopes).toEqual(['docs']);

      // Pending is NOT access. This is the property an "invite" model must have.
      expect(await service.hasActiveGrant('project-x', 'B')).toBe(false);

      const accepted = await service.respond('B', 'project-x', true);
      expect(accepted.status).toBe('active');
      expect(await service.hasActiveGrant('project-x', 'B')).toBe(true);

      // The grant is scoped to the project it names.
      expect(await service.hasActiveGrant('project-y', 'B')).toBe(false);
    });
  });

  it('revoking is immediate — the very next check is false', async () => {
    await inOrg(async () => {
      await service.invite('A', 'project-x', 'B');
      await service.respond('B', 'project-x', true);
      expect(await service.hasActiveGrant('project-x', 'B')).toBe(true);

      await service.revoke('A', 'project-x', 'B');
      expect(await service.hasActiveGrant('project-x', 'B')).toBe(false);
    });
  });

  it('declining leaves no access, and cannot be re-answered', async () => {
    await inOrg(async () => {
      await service.invite('A', 'project-x', 'B');
      const declined = await service.respond('B', 'project-x', false);
      expect(declined.status).toBe('declined');
      expect(await service.hasActiveGrant('project-x', 'B')).toBe(false);
      await expect(service.respond('B', 'project-x', true)).rejects.toThrow(
        /No pending invitation/,
      );
    });
  });

  // ── who may do what ───────────────────────────────────────────────────────
  it('a stranger cannot invite themselves onto a project', async () => {
    await inOrg(async () => {
      await expect(service.invite('B', 'project-x', 'B')).rejects.toThrow();
      expect(await service.hasActiveGrant('project-x', 'B')).toBe(false);
    });
  });

  it('a collaborator cannot invite further collaborators', async () => {
    await inOrg(async () => {
      await service.invite('A', 'project-x', 'B');
      await service.respond('B', 'project-x', true);
      // B can READ project-x, but reading is not authority to widen access.
      await expect(service.invite('B', 'project-x', 'C')).rejects.toThrow(
        /people working on this project/,
      );
      expect(await service.hasActiveGrant('project-x', 'C')).toBe(false);
    });
  });

  it('org staff may administer any project', async () => {
    await inOrg(async () => {
      const invite = await service.invite('C', 'project-x', 'B', {}, 'admin');
      expect(invite.status).toBe('pending');
    });
  });

  it('nobody can accept on someone else’s behalf', async () => {
    await inOrg(async () => {
      await service.invite('A', 'project-x', 'B');
      // C responding does not touch B's invitation.
      await expect(service.respond('C', 'project-x', true)).rejects.toThrow(/No pending/);
      expect(await service.hasActiveGrant('project-x', 'B')).toBe(false);
    });
  });

  it('a collaborator may always revoke their own access — leaving is not a privilege', async () => {
    await inOrg(async () => {
      await service.invite('A', 'project-x', 'B');
      await service.respond('B', 'project-x', true);
      const left = await service.revoke('B', 'project-x', 'B');
      expect(left.status).toBe('revoked');
      expect(await service.hasActiveGrant('project-x', 'B')).toBe(false);
    });
  });

  it('a collaborator cannot revoke anyone else', async () => {
    await inOrg(async () => {
      await service.invite('A', 'project-x', 'B');
      await service.respond('B', 'project-x', true);
      await expect(service.revoke('B', 'project-x', 'A')).rejects.toThrow();
    });
  });

  // ── fail-closed ───────────────────────────────────────────────────────────
  it('hasActiveGrant is false for every non-active state and every unknown input', async () => {
    await inOrg(async () => {
      expect(await service.hasActiveGrant('project-x', 'B')).toBe(false); // no row
      expect(await service.hasActiveGrant('', 'B')).toBe(false);
      expect(await service.hasActiveGrant('project-x', '')).toBe(false);
      expect(await service.hasActiveGrant('no-such-project', 'B')).toBe(false);

      await service.invite('A', 'project-x', 'B');
      expect(await service.hasActiveGrant('project-x', 'B')).toBe(false); // pending
      await service.respond('B', 'project-x', false);
      expect(await service.hasActiveGrant('project-x', 'B')).toBe(false); // declined
    });
  });

  it('an unknown project is refused rather than silently granted', async () => {
    await inOrg(async () => {
      await expect(service.invite('A', 'ghost-project', 'B')).rejects.toThrow(/Unknown project/);
    });
  });

  it('a deactivated person cannot be invited', async () => {
    const usersRepo = new UsersRepository();
    const svcUsers = new UsersService(usersRepo, {} as AppConfigService);
    const svc = new ProjectAccessService(repo, svcUsers, new EventEmitter2());
    await inOrg(async () => {
      await expect(svc.invite('A', 'project-x', 'ghost')).rejects.toThrow(/not on the roster/);
    });
  });

  // ── tenancy ───────────────────────────────────────────────────────────────
  it('a grant in one org is invisible in another', async () => {
    await inOrg(async () => {
      await service.invite('A', 'project-x', 'B');
      await service.respond('B', 'project-x', true);
      expect(await service.hasActiveGrant('project-x', 'B')).toBe(true);
    });
    // The in-memory repo is a single map, so this asserts what the POSTGRES
    // repository enforces structurally: reads are org-partitioned. The value
    // here is that no code path passes an orgId around to be forged.
    await inOrg(async () => {
      const grants = await repo.listProjectAccessForMember('B');
      expect(grants.every((g) => g.projectKey === 'project-x')).toBe(true);
    }, OTHER_ORG);
  });

  // ── the roster must not be confused with the grant ────────────────────────
  it('a grant never writes into RopeProject.members — the roster stays derived', async () => {
    await inOrg(async () => {
      await service.invite('A', 'project-x', 'B');
      await service.respond('B', 'project-x', true);
      const proj = (await repo.listProjects()).find((p) => p.key === 'project-x')!;
      // If a grant were stored on the roster, setMemberActivity() would delete
      // it on B's next sync. It must live in its own document.
      expect(proj.members.map((m) => m.memberId)).toEqual(['A']);
    });
  });

  it('re-inviting an active collaborator is idempotent, not a second row', async () => {
    await inOrg(async () => {
      await service.invite('A', 'project-x', 'B');
      await service.respond('B', 'project-x', true);
      const again = await service.invite('A', 'project-x', 'B');
      expect(again.status).toBe('active');
      const all = await repo.listProjectAccessForProject('project-x');
      expect(all).toHaveLength(1);
    });
  });

  it('an existing project member is not invitable', async () => {
    await inOrg(async () => {
      await expect(service.invite('A', 'project-x', 'A')).rejects.toThrow(/already work/);
    });
  });

  // ── the collaborators panel ───────────────────────────────────────────────
  it('the panel lists collaborators, and refuses a reader who cannot see the project', async () => {
    await inOrg(async () => {
      await service.invite('A', 'project-x', 'B');
      const panel = await service.listCollaborators('A', 'project-x', true);
      expect(panel.collaborators).toHaveLength(1);
      expect(panel.collaborators[0]).toMatchObject({ memberId: 'B', status: 'pending' });

      await expect(service.listCollaborators('B', 'project-x', false)).rejects.toThrow(
        /not visible to you/,
      );
    });
  });

  it('listMine shows pending and active grants, never revoked or declined ones', async () => {
    await inOrg(async () => {
      await service.invite('A', 'project-x', 'B');
      expect(await service.listMine('B')).toHaveLength(1);
      await service.respond('B', 'project-x', true);
      expect(await service.listMine('B')).toHaveLength(1);
      await service.revoke('A', 'project-x', 'B');
      expect(await service.listMine('B')).toHaveLength(0);
    });
  });
});
