import { beforeEach, describe, expect, it } from '@jest/globals';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { runInOrg } from '../../common/context/org-context.js';
import { TeamsRepository } from '../teams/teams.repository.js';
import { TeamsService } from '../teams/teams.service.js';
import { UsersRepository } from '../users/users.repository.js';
import { UsersService } from '../users/users.service.js';
import type { AppConfigService } from '../config/config.service.js';
import type { OrgsRepository } from '../orgs/orgs.repository.js';
import type { MembershipsRepository } from '../orgs/memberships.repository.js';
import type { OrgRole } from '../orgs/orgs.types.js';
import type { DocService } from './doc.service.js';
import { ProjectAccessService } from './project-access.service.js';
import { ProjectFileContextService } from './project-file-context.service.js';
import { ProjectCommitsService } from './project-commits.service.js';
import { WorkAttributionService } from './work-attribution.service.js';
import { RopeteamRepository } from './ropeteam.repository.js';
import type { DevSnapshot, ProjectDoc, RopeProject, SessionSummary } from './ropeteam.types.js';

/**
 * FEATURE-LEVEL ATTRIBUTION — "who did what", graded, never invented.
 *
 * The rule under test everywhere here: a name may only be CONFIRMED by a
 * witness the member's own git or the validated decision log produced. Prose —
 * session titles, summaries — supports INFERRED at most, and silence is
 * answered as "no recorded evidence", not with the most plausible roster name.
 */

const ORG = 'org-1';
const now = Date.now();
const hoursAgo = (h: number) => new Date(now - h * 3600e3).toISOString();

const session = (id: string, over: Partial<SessionSummary> = {}): SessionSummary =>
  ({
    sessionId: id,
    title: `work in ${id}`,
    project: 'alpha',
    startedAt: hoursAgo(30),
    endedAt: hoursAgo(20),
    costUsd: 0,
    private: false,
    ...over,
  }) as SessionSummary;

const snapshot = (id: string, sessions: SessionSummary[]): DevSnapshot =>
  ({ id, name: id, sessions, windows: {}, trail: [], checkins: [] }) as unknown as DevSnapshot;

const project = (key: string, memberIds: string[]): RopeProject => ({
  id: key,
  key,
  name: key,
  aliases: [],
  members: memberIds.map((memberId) => ({ memberId, lastActiveAt: hoursAgo(1) })),
  createdBy: memberIds[0],
  createdAt: hoursAgo(500),
  updatedAt: hoursAgo(1),
});

const sha = (n: number) => String(n).repeat(40).slice(0, 40);

const activeMemberships = {
  findByOrgAndUser: async () => ({ status: 'active' }),
} as unknown as MembershipsRepository;

describe('WorkAttributionService — who did what, graded', () => {
  let repo: RopeteamRepository;
  let svc: WorkAttributionService;
  let projectAccess: ProjectAccessService;
  let usersRepo: UsersRepository;

  const inOrg = <T>(userId: string, role: OrgRole, fn: () => Promise<T>) =>
    runInOrg({ orgId: ORG, userId, role }, fn);

  const build = (orgs: OrgsRepository) => {
    const users = new UsersService(usersRepo, {} as AppConfigService);
    const teams = new TeamsService(new TeamsRepository(), users, activeMemberships);
    const cfg = {
      ropeteam: { historyFrom: '', titlingApiKey: '', storyApiKey: '' },
      isStoryConfigured: () => false,
    } as unknown as AppConfigService;
    projectAccess = new ProjectAccessService(repo, users, new EventEmitter2());
    const doc = {
      canRead: async (actorId: string, key: string) => {
        const projects = await repo.listProjects();
        const p = projects.find((x) => x.key === key);
        if (!p) return false;
        const grant = await projectAccess.grantStatus(key, actorId);
        if (grant === 'revoked') return false;
        if (grant === 'active') return true;
        return p.members.some((m) => m.memberId === actorId);
      },
    } as unknown as DocService;
    const ctx = new ProjectFileContextService(repo, doc, projectAccess, teams, users, orgs, cfg);
    return ctx;
  };

  const orgsOn = {
    findById: async () => ({ name: 'Org', workDetail: true }),
  } as unknown as OrgsRepository;
  const orgsOff = {
    findById: async () => ({ name: 'Org', workDetail: false }),
  } as unknown as OrgsRepository;

  beforeEach(async () => {
    usersRepo = new UsersRepository();
    for (const [id, name] of [
      ['ada', 'Ada Lovelace'],
      ['bo', 'Bo Chen'],
      ['cy', 'Cy Doe'],
    ]) {
      await usersRepo.create({
        id,
        email: `${id}@example.com`,
        name,
        role: 'member',
        status: 'active',
        createdAt: hoursAgo(1000),
      } as never);
    }
    repo = new RopeteamRepository();
    const ctx = build(orgsOn);
    svc = new WorkAttributionService(ctx, repo);
    await inOrg('ada', 'member', async () => {
      await repo.saveProject(project('alpha', ['ada', 'bo']));
      await repo.saveProject(project('beta', ['cy']));
    });
  });

  const seed = async () => {
    await inOrg('ada', 'member', async () => {
      await repo.saveSnapshot(
        snapshot('ada', [
          session('a1', {
            title: 'Implement OAuth authentication flow',
            committed: true,
            commits: [{ sha: sha(1), at: hoursAgo(22) }],
            files: { edited: ['src/auth/oauth.ts', 'src/auth/session.ts'], read: [] },
          }),
          session('a2', { title: 'Unrelated dashboard polish' }),
        ]),
      );
      await repo.saveSnapshot(
        snapshot('bo', [
          session('b1', {
            title: 'Sketch authentication error copy',
            uncommitted: {
              files: [{ path: 'src/auth/errors.ts', added: 40, removed: 2 }],
              added: 40,
              removed: 2,
              untracked: 0,
              at: hoursAgo(2),
            },
          }),
        ]),
      );
    });
  };

  // ── grading ────────────────────────────────────────────────────────────────

  it('a committed matched session → CONFIRMED, with the basis stated', async () => {
    await seed();
    const r = await inOrg('ada', 'member', () =>
      svc.attribute('ada', 'alpha', { feature: 'authentication' }),
    );
    const ada = r.feature!.members.find((m) => m.memberId === 'ada')!;
    expect(ada.confidence).toBe('confirmed');
    expect(ada.basis.committedSessions).toBe(1);
    expect(ada.commits).toBe(1);
    expect(ada.memberName).toBe('Ada Lovelace');
  });

  it('a matched session with nothing committed → INFERRED, never confirmed', async () => {
    await seed();
    const r = await inOrg('ada', 'member', () =>
      svc.attribute('ada', 'alpha', { feature: 'authentication' }),
    );
    const bo = r.feature!.members.find((m) => m.memberId === 'bo')!;
    expect(bo.confidence).toBe('inferred');
    expect(bo.basis.committedSessions).toBe(0);
    expect(bo.inProgress).toMatchObject({ files: 1, added: 40, removed: 2 });
  });

  it('a validated decision citation CONFIRMS even without a commit', async () => {
    await seed();
    await inOrg('ada', 'member', () =>
      repo.saveProjectDoc({
        id: 'alpha:decisions',
        projectKey: 'alpha',
        projectName: 'alpha',
        kind: 'decisions',
        rev: 1,
        entries: [
          {
            date: '2026-08-19',
            title: 'Authentication error copy uses plain language',
            detail: 'Chosen over error codes.',
            sessionIds: ['b1'],
          },
        ],
        changeNotes: [],
        model: 'test',
        source: 'server',
        status: 'draft',
        createdAt: hoursAgo(5),
        updatedAt: hoursAgo(5),
      } as ProjectDoc),
    );
    const r = await inOrg('ada', 'member', () =>
      svc.attribute('ada', 'alpha', { feature: 'authentication' }),
    );
    const bo = r.feature!.members.find((m) => m.memberId === 'bo')!;
    expect(bo.confidence).toBe('confirmed');
    expect(bo.basis.decisionCitations).toBe(1);
    expect(r.feature!.decisions).toHaveLength(1);
  });

  it('no recorded evidence → matched:false, and NOBODY is named', async () => {
    await seed();
    const r = await inOrg('ada', 'member', () =>
      svc.attribute('ada', 'alpha', { feature: 'kubernetes migration' }),
    );
    expect(r.feature!.matched).toBe(false);
    expect(r.feature!.members).toEqual([]);
  });

  it('confirmed members rank above inferred ones', async () => {
    await seed();
    const r = await inOrg('ada', 'member', () =>
      svc.attribute('ada', 'alpha', { feature: 'authentication' }),
    );
    expect(r.feature!.members.map((m) => m.confidence)).toEqual(['confirmed', 'inferred']);
  });

  // ── the member view ────────────────────────────────────────────────────────

  it('"what did Ada do" resolves a partial name and lists her recorded work', async () => {
    await seed();
    const r = await inOrg('ada', 'member', () => svc.attribute('ada', 'alpha', { member: 'ada' }));
    expect(r.member!.resolution).toBe('ok');
    expect(r.member!.memberName).toBe('Ada Lovelace');
    expect(r.member!.work!.totals).toEqual({ sessions: 2, commits: 1 });
  });

  it('"what is Bo working on" surfaces the in-flight counts', async () => {
    await seed();
    const r = await inOrg('ada', 'member', () => svc.attribute('ada', 'alpha', { member: 'Bo' }));
    expect(r.member!.work!.inProgress).toMatchObject({ files: 1, added: 40, removed: 2 });
  });

  it('an unknown name is NOT resolved to the closest person', async () => {
    await seed();
    const r = await inOrg('ada', 'member', () =>
      svc.attribute('ada', 'alpha', { member: 'Priya' }),
    );
    expect(r.member!.resolution).toBe('not-found');
    expect(r.member!.work).toBeUndefined();
  });

  it('an ambiguous name is answered with the candidates, never a coin flip', async () => {
    await usersRepo.create({
      id: 'ada2',
      email: 'ada2@example.com',
      name: 'Ada Byron',
      role: 'member',
      status: 'active',
      createdAt: hoursAgo(1000),
    } as never);
    await inOrg('ada', 'member', async () => {
      await repo.saveProject(project('alpha', ['ada', 'bo', 'ada2']));
      await repo.saveSnapshot(snapshot('ada2', [session('x1')]));
    });
    await seed();
    const r = await inOrg('ada', 'member', () => svc.attribute('ada', 'alpha', { member: 'ada' }));
    expect(r.member!.resolution).toBe('ambiguous');
    expect(r.member!.candidates!.sort()).toEqual(['Ada Byron', 'Ada Lovelace']);
  });

  // ── authorization and isolation ────────────────────────────────────────────

  it('a stranger is refused — the same project door as every other read', async () => {
    await seed();
    await expect(
      inOrg('cy', 'member', () => svc.attribute('cy', 'alpha', { feature: 'auth' })),
    ).rejects.toThrow(/not visible/);
  });

  it('a REVOKED collaborator is refused on the next call', async () => {
    await seed();
    await inOrg('ada', 'member', async () => {
      await projectAccess.invite('ada', 'alpha', 'cy');
      await projectAccess.respond('cy', 'alpha', true);
    });
    await inOrg('cy', 'member', async () => {
      const ok = await svc.attribute('cy', 'alpha', { feature: 'authentication' });
      expect(ok.feature!.matched).toBe(true);
    });
    await inOrg('ada', 'member', () => projectAccess.revoke('ada', 'alpha', 'cy'));
    await expect(
      inOrg('cy', 'member', () => svc.attribute('cy', 'alpha', { feature: 'authentication' })),
    ).rejects.toThrow(/not visible/);
  });

  it('another project’s sessions never leak into the answer', async () => {
    await seed();
    await inOrg('cy', 'member', () =>
      repo.saveSnapshot(
        snapshot('cy', [
          session('c1', { project: 'beta', title: 'authentication rewrite', committed: true }),
        ]),
      ),
    );
    const r = await inOrg('ada', 'member', () =>
      svc.attribute('ada', 'alpha', { feature: 'authentication' }),
    );
    expect(r.feature!.members.map((m) => m.memberId)).not.toContain('cy');
  });

  it('private sessions contribute nothing', async () => {
    await inOrg('ada', 'member', () =>
      repo.saveSnapshot(
        snapshot('ada', [
          session('p1', { title: 'authentication spike', private: true, committed: true }),
        ]),
      ),
    );
    const r = await inOrg('ada', 'member', () =>
      svc.attribute('ada', 'alpha', { feature: 'authentication' }),
    );
    expect(r.feature!.matched).toBe(false);
  });

  it('asking for neither a feature nor a member is a 400, not a dump', async () => {
    await expect(inOrg('ada', 'member', () => svc.attribute('ada', 'alpha', {}))).rejects.toThrow(
      /feature, a person/,
    );
  });

  // ── workDetail gating ──────────────────────────────────────────────────────

  it('workDetail ON: matched file lists ride along, stoplisted and capped', async () => {
    await seed();
    const r = await inOrg('ada', 'member', () =>
      svc.attribute('ada', 'alpha', { feature: 'authentication' }),
    );
    const ada = r.feature!.members.find((m) => m.memberId === 'ada')!;
    expect(ada.files).toEqual(['src/auth/oauth.ts', 'src/auth/session.ts']);
  });

  it('workDetail OFF: attribution still works, but no file list appears', async () => {
    const ctx = build(orgsOff);
    const svcOff = new WorkAttributionService(ctx, repo);
    await seed();
    const r = await inOrg('ada', 'member', () =>
      svcOff.attribute('ada', 'alpha', { feature: 'authentication' }),
    );
    expect(r.workDetail).toBe(false);
    const ada = r.feature!.members.find((m) => m.memberId === 'ada')!;
    expect(ada.confidence).toBe('confirmed');
    expect(ada.files).toBeUndefined();
  });
});

describe('ProjectCommitsService.recentChanges — the change picture', () => {
  let repo: RopeteamRepository;
  let usersRepo: UsersRepository;
  let projectAccess: ProjectAccessService;

  const inOrg = <T>(userId: string, role: OrgRole, fn: () => Promise<T>) =>
    runInOrg({ orgId: ORG, userId, role }, fn);

  const build = (orgs: OrgsRepository) => {
    const users = new UsersService(usersRepo, {} as AppConfigService);
    const teams = new TeamsService(new TeamsRepository(), users, activeMemberships);
    const cfg = {
      ropeteam: { historyFrom: '', titlingApiKey: '', storyApiKey: '' },
      isStoryConfigured: () => false,
    } as unknown as AppConfigService;
    projectAccess = new ProjectAccessService(repo, users, new EventEmitter2());
    const doc = {
      canRead: async (actorId: string, key: string) => {
        const projects = await repo.listProjects();
        const p = projects.find((x) => x.key === key);
        return !!p && p.members.some((m) => m.memberId === actorId);
      },
    } as unknown as DocService;
    return new ProjectCommitsService(
      new ProjectFileContextService(repo, doc, projectAccess, teams, users, orgs, cfg),
    );
  };

  beforeEach(async () => {
    usersRepo = new UsersRepository();
    for (const id of ['ada', 'bo']) {
      await usersRepo.create({
        id,
        email: `${id}@example.com`,
        name: id.toUpperCase(),
        role: 'member',
        status: 'active',
        createdAt: hoursAgo(1000),
      } as never);
    }
    repo = new RopeteamRepository();
    await inOrg('ada', 'member', async () => {
      await repo.saveProject(project('alpha', ['ada', 'bo']));
      await repo.saveSnapshot(
        snapshot('ada', [
          session('a1', { committed: true, commits: [{ sha: sha(3), at: hoursAgo(30) }] }),
        ]),
      );
      await repo.saveSnapshot(
        snapshot('bo', [
          session('b1', {
            uncommitted: {
              files: [{ path: 'x.ts', added: 120, removed: 6 }],
              added: 120,
              removed: 6,
              untracked: 1,
              at: hoursAgo(1),
            },
          }),
        ]),
      );
    });
  });

  it('committed and in-flight work are reported side by side, counts only', async () => {
    const svc = build({
      findById: async () => ({ name: 'Org', workDetail: true }),
    } as unknown as OrgsRepository);
    const r = await inOrg('ada', 'member', () => svc.recentChanges('ada', 'alpha'));
    expect(r.commits).toHaveLength(1);
    expect(r.commits[0]).toMatchObject({ memberId: 'ada', sha: sha(3) });
    expect(r.inProgress).toHaveLength(1);
    expect(r.inProgress[0]).toMatchObject({ memberId: 'bo', files: 1, added: 120, removed: 6 });
    // Counts only — the row must never carry a path.
    expect(JSON.stringify(r.inProgress)).not.toContain('x.ts');
  });

  it('workDetail OFF: commits still flow, in-flight is empty and says why', async () => {
    const svc = build({
      findById: async () => ({ name: 'Org', workDetail: false }),
    } as unknown as OrgsRepository);
    const r = await inOrg('ada', 'member', () => svc.recentChanges('ada', 'alpha'));
    expect(r.workDetail).toBe(false);
    expect(r.commits).toHaveLength(1);
    expect(r.inProgress).toEqual([]);
  });

  it('stale uncommitted measurements age out of "in progress"', async () => {
    await inOrg('ada', 'member', () =>
      repo.saveSnapshot(
        snapshot('bo', [
          session('b1', {
            uncommitted: {
              files: [{ path: 'x.ts', added: 120, removed: 6 }],
              added: 120,
              removed: 6,
              untracked: 0,
              at: hoursAgo(100), // beyond the 72h window
            },
          }),
        ]),
      ),
    );
    const svc = build({
      findById: async () => ({ name: 'Org', workDetail: true }),
    } as unknown as OrgsRepository);
    const r = await inOrg('ada', 'member', () => svc.recentChanges('ada', 'alpha'));
    expect(r.inProgress).toEqual([]);
  });
});
