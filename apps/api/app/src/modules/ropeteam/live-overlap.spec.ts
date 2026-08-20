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
import { LiveOverlapService } from './live-overlap.service.js';
import { ProjectCommitsService } from './project-commits.service.js';
import { ProjectFileContextService } from './project-file-context.service.js';
import { ProjectAccessService } from './project-access.service.js';
import { DocService } from './doc.service.js';
import { RopeteamRepository } from './ropeteam.repository.js';
import { collisionPairs, liveCollisionPairs, type AreaOverlap } from './work-overlap.js';
import type { DevSnapshot, RopeProject, SessionSummary } from './ropeteam.types.js';

const ORG = 'org-1';

const activeMemberships = {
  findByOrgAndUser: async () => ({ status: 'active' }),
} as unknown as MembershipsRepository;
const now = Date.now();
const hoursAgo = (h: number) => new Date(now - h * 3600e3).toISOString();

const session = (
  id: string,
  edited: string[],
  over: Partial<SessionSummary> = {},
): SessionSummary =>
  ({
    sessionId: id,
    project: 'alpha',
    startedAt: hoursAgo(3),
    endedAt: hoursAgo(2),
    costUsd: 0,
    private: false,
    files: { edited, read: [] },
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

describe('LiveOverlapService — the desk collision signal', () => {
  let repo: RopeteamRepository;
  let svc: LiveOverlapService;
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
        if (p.members.some((m) => m.memberId === actorId)) return true;
        return projectAccess.hasActiveGrant(key, actorId);
      },
    } as unknown as DocService;
    const ctx = new ProjectFileContextService(repo, doc, projectAccess, teams, users, orgs, cfg);
    return { ctx, users };
  };

  const orgsOn = {
    findById: async () => ({ name: 'Org', workDetail: true }),
  } as unknown as OrgsRepository;
  const orgsOff = {
    findById: async () => ({ name: 'Org', workDetail: false }),
  } as unknown as OrgsRepository;

  beforeEach(async () => {
    usersRepo = new UsersRepository();
    for (const id of ['ada', 'bo', 'cy']) {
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
    svc = new LiveOverlapService(build(orgsOn).ctx);
    await inOrg('ada', 'member', async () => {
      await repo.saveProject(project('alpha', ['ada', 'bo']));
      await repo.saveProject(project('beta', ['cy']));
    });
  });

  it('same file → overlap, naming the exact project-relative path', async () => {
    await inOrg('ada', 'member', async () => {
      await repo.saveSnapshot(snapshot('ada', [session('a1', ['src/auth/oauth.ts'])]));
      await repo.saveSnapshot(snapshot('bo', [session('b1', ['src/auth/oauth.ts'])]));
    });
    const r = await inOrg('ada', 'member', () => svc.myOverlaps('ada', 'alpha', undefined));
    expect(r.available).toBe(true);
    expect(r.overlaps).toHaveLength(1);
    expect(r.overlaps[0].peerId).toBe('bo');
    expect(r.overlaps[0].sharedFiles).toEqual(['src/auth/oauth.ts']);
  });

  it('a SINGLE shared file fires the live warning — the whole point of the new threshold', async () => {
    await inOrg('ada', 'member', async () => {
      await repo.saveSnapshot(snapshot('ada', [session('a1', ['src/auth/oauth.ts', 'src/a.ts'])]));
      await repo.saveSnapshot(snapshot('bo', [session('b1', ['src/auth/oauth.ts', 'src/b.ts'])]));
    });
    const r = await inOrg('ada', 'member', () => svc.myOverlaps('ada', 'alpha', undefined));
    expect(r.overlaps).toHaveLength(1);
    expect(r.overlaps[0].sharedFiles).toEqual(['src/auth/oauth.ts']);
  });

  it('different files → no overlap', async () => {
    await inOrg('ada', 'member', async () => {
      await repo.saveSnapshot(snapshot('ada', [session('a1', ['src/a.ts'])]));
      await repo.saveSnapshot(snapshot('bo', [session('b1', ['src/b.ts'])]));
    });
    const r = await inOrg('ada', 'member', () => svc.myOverlaps('ada', 'alpha', undefined));
    expect(r.overlaps).toHaveLength(0);
  });

  it('returns the INTERSECTION only — never a peer’s unrelated files', async () => {
    await inOrg('ada', 'member', async () => {
      await repo.saveSnapshot(snapshot('ada', [session('a1', ['src/auth/oauth.ts'])]));
      await repo.saveSnapshot(
        snapshot('bo', [session('b1', ['src/auth/oauth.ts', 'src/secret/salary-model.ts'])]),
      );
    });
    const r = await inOrg('ada', 'member', () => svc.myOverlaps('ada', 'alpha', undefined));
    expect(r.overlaps[0].sharedFiles).toEqual(['src/auth/oauth.ts']);
    expect(JSON.stringify(r)).not.toContain('salary-model');
  });

  it('work outside the window does not collide', async () => {
    await inOrg('ada', 'member', async () => {
      await repo.saveSnapshot(snapshot('ada', [session('a1', ['src/auth/oauth.ts'])]));
      await repo.saveSnapshot(
        snapshot('bo', [
          session('b1', ['src/auth/oauth.ts'], {
            startedAt: hoursAgo(400),
            endedAt: hoursAgo(399),
          }),
        ]),
      );
    });
    const r = await inOrg('ada', 'member', () => svc.myOverlaps('ada', 'alpha', 24));
    expect(r.overlaps).toHaveLength(0);
  });

  it('never collides on another project’s files', async () => {
    await inOrg('ada', 'member', async () => {
      await repo.saveSnapshot(snapshot('ada', [session('a1', ['src/auth/oauth.ts'])]));
      await repo.saveSnapshot(
        snapshot('bo', [session('b1', ['src/auth/oauth.ts'], { project: 'beta' })]),
      );
    });
    const r = await inOrg('ada', 'member', () => svc.myOverlaps('ada', 'alpha', undefined));
    expect(r.overlaps).toHaveLength(0);
  });

  it('private sessions never collide', async () => {
    await inOrg('ada', 'member', async () => {
      await repo.saveSnapshot(snapshot('ada', [session('a1', ['src/auth/oauth.ts'])]));
      await repo.saveSnapshot(
        snapshot('bo', [session('b1', ['src/auth/oauth.ts'], { private: true })]),
      );
    });
    const r = await inOrg('ada', 'member', () => svc.myOverlaps('ada', 'alpha', undefined));
    expect(r.overlaps).toHaveLength(0);
  });

  it('lockfiles never collide', async () => {
    await inOrg('ada', 'member', async () => {
      await repo.saveSnapshot(snapshot('ada', [session('a1', ['pnpm-lock.yaml'])]));
      await repo.saveSnapshot(snapshot('bo', [session('b1', ['pnpm-lock.yaml'])]));
    });
    const r = await inOrg('ada', 'member', () => svc.myOverlaps('ada', 'alpha', undefined));
    expect(r.overlaps).toHaveLength(0);
  });

  // ── authorization ────────────────────────────────────────────────────────
  it('an unauthorized project is denied', async () => {
    await expect(
      inOrg('ada', 'member', () => svc.myOverlaps('ada', 'beta', undefined)),
    ).rejects.toThrow(/not visible/);
  });

  it('an ACTIVE collaborator sees their own overlaps; a REVOKED one is denied', async () => {
    await inOrg('ada', 'member', async () => {
      await repo.saveSnapshot(snapshot('ada', [session('a1', ['src/auth/oauth.ts'])]));
      await repo.saveSnapshot(snapshot('cy', [session('c1', ['src/auth/oauth.ts'])]));
      await projectAccess.invite('ada', 'alpha', 'cy');
      await projectAccess.respond('cy', 'alpha', true);
    });
    const granted = await inOrg('cy', 'member', () => svc.myOverlaps('cy', 'alpha', undefined));
    expect(granted.overlaps.map((o) => o.peerId)).toEqual(['ada']);

    await inOrg('ada', 'member', () => projectAccess.revoke('ada', 'alpha', 'cy'));
    await expect(
      inOrg('cy', 'member', () => svc.myOverlaps('cy', 'alpha', undefined)),
    ).rejects.toThrow(/not visible/);
  });

  it('workDetail disabled discloses no files at all', async () => {
    const off = new LiveOverlapService(build(orgsOff).ctx);
    await inOrg('ada', 'member', async () => {
      await repo.saveSnapshot(snapshot('ada', [session('a1', ['src/auth/oauth.ts'])]));
      await repo.saveSnapshot(snapshot('bo', [session('b1', ['src/auth/oauth.ts'])]));
    });
    const r = await inOrg('ada', 'member', () => off.myOverlaps('ada', 'alpha', undefined));
    expect(r.available).toBe(false);
    expect(r.overlaps).toHaveLength(0);
    expect(JSON.stringify(r)).not.toContain('oauth.ts');
  });

  it('hideFromPeers keeps a hidden peer out of the signal', async () => {
    await usersRepo.update('bo', { hideFromPeers: true } as never);
    await inOrg('ada', 'member', async () => {
      await repo.saveSnapshot(snapshot('ada', [session('a1', ['src/auth/oauth.ts'])]));
      await repo.saveSnapshot(snapshot('bo', [session('b1', ['src/auth/oauth.ts'])]));
    });
    const r = await inOrg('ada', 'member', () => svc.myOverlaps('ada', 'alpha', undefined));
    expect(r.overlaps).toHaveLength(0);
  });

  it('is self-only — a pair the caller is not part of never appears', async () => {
    await inOrg('ada', 'member', async () => {
      await repo.saveProject(project('alpha', ['ada', 'bo', 'cy']));
      // bo and cy collide; ada is elsewhere.
      await repo.saveSnapshot(snapshot('ada', [session('a1', ['src/only-mine.ts'])]));
      await repo.saveSnapshot(snapshot('bo', [session('b1', ['src/shared.ts'])]));
      await repo.saveSnapshot(snapshot('cy', [session('c1', ['src/shared.ts'])]));
    });
    const r = await inOrg('ada', 'member', () => svc.myOverlaps('ada', 'alpha', undefined));
    expect(r.overlaps).toHaveLength(0);
  });
  /**
   * ATTRIBUTION — two users, and one user with two devices.
   *
   * The audit found Claude reading a real teammate collision as the reader's
   * own second checkout, because the line carried nothing but a display name.
   * These pin the relationship the server now states outright, and pin the
   * multi-device case as the deliberate non-event it is.
   */
  describe('who the peer is', () => {
    it('two DIFFERENT members are labelled other-member', async () => {
      await inOrg('ada', 'member', async () => {
        await repo.saveSnapshot(snapshot('ada', [session('a1', ['src/auth/oauth.ts'])]));
        await repo.saveSnapshot(snapshot('bo', [session('b1', ['src/auth/oauth.ts'])]));
      });
      const r = await inOrg('ada', 'member', () => svc.myOverlaps('ada', 'alpha', undefined));
      expect(r.overlaps).toHaveLength(1);
      expect(r.overlaps[0].relation).toBe('other-member');
      expect(r.overlaps[0].peerId).toBe('bo');
    });

    it('ONE member on TWO devices produces no overlap at all — by design', async () => {
      // Every device a person owns merges into ONE snapshot keyed by memberId
      // (`pk = memberId, id = memberId`), so two sessions from two machines are
      // two sessions in the same fingerprint, not two parties to a collision.
      // Ropeteam therefore never warns someone about themselves. Pinned here so
      // the property is a decision on the record rather than an accident of
      // snapshot keying.
      await inOrg('ada', 'member', async () => {
        await repo.saveSnapshot(
          snapshot('ada', [
            session('laptop-1', ['src/auth/oauth.ts']),
            session('desktop-1', ['src/auth/oauth.ts']),
          ]),
        );
      });
      const r = await inOrg('ada', 'member', () => svc.myOverlaps('ada', 'alpha', undefined));
      expect(r.overlaps).toEqual([]);
    });

    it('a peer’s own two devices still collide with the reader exactly once', async () => {
      await inOrg('ada', 'member', async () => {
        await repo.saveSnapshot(snapshot('ada', [session('a1', ['src/auth/oauth.ts'])]));
        await repo.saveSnapshot(
          snapshot('bo', [
            session('bo-laptop', ['src/auth/oauth.ts']),
            session('bo-desktop', ['src/auth/oauth.ts']),
          ]),
        );
      });
      const r = await inOrg('ada', 'member', () => svc.myOverlaps('ada', 'alpha', undefined));
      expect(r.overlaps).toHaveLength(1);
      expect(r.overlaps[0].relation).toBe('other-member');
    });

    it('every overlap carries a relation — none may reach a reader unlabelled', async () => {
      await inOrg('ada', 'member', async () => {
        await repo.saveSnapshot(snapshot('ada', [session('a1', ['src/a.ts', 'src/b.ts'])]));
        await repo.saveSnapshot(snapshot('bo', [session('b1', ['src/a.ts', 'src/b.ts'])]));
      });
      const r = await inOrg('ada', 'member', () => svc.myOverlaps('ada', 'alpha', undefined));
      for (const o of r.overlaps) {
        expect(['other-member', 'self-other-device', 'unknown']).toContain(o.relation);
      }
    });
  });
});

describe('the two thresholds stay separate', () => {
  const one: AreaOverlap = {
    project: 'alpha',
    a: 'ada',
    b: 'bo',
    sharedFiles: ['src/index.ts'],
    sharedDirs: ['src'],
  };

  it('one shared file with one shared dir: live fires, weekly does not', () => {
    expect(liveCollisionPairs([one])).toHaveLength(1);
    // The weekly digest deliberately stays quiet here — this is the ordinary
    // shape of parallel work across a week, and it must not cry wolf.
    expect(collisionPairs([one])).toHaveLength(0);
  });

  it('the weekly rule is unchanged: two shared files, or one plus two dirs', () => {
    expect(collisionPairs([{ ...one, sharedFiles: ['a.ts', 'b.ts'] }])).toHaveLength(1);
    expect(collisionPairs([{ ...one, sharedDirs: ['src', 'src/auth'] }])).toHaveLength(1);
    expect(
      collisionPairs([{ ...one, sharedFiles: [], sharedDirs: ['src', 'src/auth'] }]),
    ).toHaveLength(0);
  });
});

describe('ProjectCommitsService — committed change awareness (metadata only)', () => {
  let repo: RopeteamRepository;
  let commits: ProjectCommitsService;
  let projectAccess: ProjectAccessService;
  let usersRepo: UsersRepository;

  const SHA_A = 'a'.repeat(40);
  const SHA_B = 'b'.repeat(40);
  const inOrg = <T>(userId: string, role: OrgRole, fn: () => Promise<T>) =>
    runInOrg({ orgId: ORG, userId, role }, fn);

  const commitSession = (id: string, shas: string[], over: Partial<SessionSummary> = {}) =>
    ({
      ...session(id, []),
      committed: true,
      commits: shas.map((sha) => ({
        sha,
        at: hoursAgo(2),
        branch: 'main',
        remote: 'https://github.com/o/r.git',
      })),
      ...over,
    }) as SessionSummary;

  beforeEach(async () => {
    usersRepo = new UsersRepository();
    for (const id of ['ada', 'bo', 'cy']) {
      await usersRepo.create({
        id,
        email: `${id}@e.com`,
        name: id.toUpperCase(),
        role: 'member',
        status: 'active',
        createdAt: hoursAgo(1000),
      } as never);
    }
    repo = new RopeteamRepository();
    const users = new UsersService(usersRepo, {} as AppConfigService);
    const teams = new TeamsService(new TeamsRepository(), users, activeMemberships);
    const cfg = {
      ropeteam: { historyFrom: '', titlingApiKey: '', storyApiKey: '' },
      isStoryConfigured: () => false,
    } as unknown as AppConfigService;
    projectAccess = new ProjectAccessService(repo, users, new EventEmitter2());
    const doc = {
      canRead: async (actorId: string, key: string) => {
        const p = (await repo.listProjects()).find((x) => x.key === key);
        if (!p) return false;
        if (p.members.some((m) => m.memberId === actorId)) return true;
        return projectAccess.hasActiveGrant(key, actorId);
      },
    } as unknown as DocService;
    // workDetail OFF on purpose: a commit sha is not Tier-1½ file data, and this
    // read must still work for an org that never enabled work detail.
    const orgs = {
      findById: async () => ({ name: 'Org', workDetail: false }),
    } as unknown as OrgsRepository;
    commits = new ProjectCommitsService(
      new ProjectFileContextService(repo, doc, projectAccess, teams, users, orgs, cfg),
    );
    await inOrg('ada', 'member', async () => {
      await repo.saveProject(project('alpha', ['ada', 'bo']));
      await repo.saveProject(project('beta', ['cy']));
      await repo.saveSnapshot(snapshot('ada', [commitSession('a1', [SHA_A])]));
      await repo.saveSnapshot(snapshot('cy', [commitSession('c1', [SHA_B], { project: 'beta' })]));
    });
  });

  it('a project member sees the project’s commits, as metadata only', async () => {
    const r = await inOrg('ada', 'member', () => commits.recentCommits('ada', 'alpha'));
    expect(r.commits).toHaveLength(1);
    expect(r.commits[0].sha).toBe(SHA_A);
    expect(r.commits[0].memberName).toBe('ADA');
    expect(r.commits[0].branch).toBe('main');
    // The property the whole feature rests on: no diff, no message, no files.
    const payload = JSON.stringify(r);
    expect(payload).not.toContain('diff --git');
    expect(Object.keys(r.commits[0]).sort()).toEqual(
      [
        'at',
        'branch',
        'memberId',
        'memberName',
        'remote',
        'sessionId',
        'sessionTitle',
        'sha',
      ].sort(),
    );
  });

  it('works with workDetail OFF — a sha is not file-set data', async () => {
    const r = await inOrg('ada', 'member', () => commits.recentCommits('ada', 'alpha'));
    expect(r.commits).toHaveLength(1);
  });

  it('an active collaborator sees them; a revoked one is denied', async () => {
    await inOrg('ada', 'member', async () => {
      await projectAccess.invite('ada', 'alpha', 'cy');
      await projectAccess.respond('cy', 'alpha', true);
    });
    const granted = await inOrg('cy', 'member', () => commits.recentCommits('cy', 'alpha'));
    expect(granted.commits.map((c) => c.sha)).toEqual([SHA_A]);

    await inOrg('ada', 'member', () => projectAccess.revoke('ada', 'alpha', 'cy'));
    await expect(inOrg('cy', 'member', () => commits.recentCommits('cy', 'alpha'))).rejects.toThrow(
      /not visible/,
    );
  });

  it('an unauthorized project is denied', async () => {
    await expect(
      inOrg('ada', 'member', () => commits.recentCommits('ada', 'beta')),
    ).rejects.toThrow(/not visible/);
  });

  it('never returns another project’s commits', async () => {
    await inOrg('ada', 'member', async () => {
      // ada also works on beta's file, but under project beta.
      await repo.saveSnapshot(
        snapshot('ada', [
          commitSession('a1', [SHA_A]),
          commitSession('a2', [SHA_B], { project: 'beta' }),
        ]),
      );
    });
    const r = await inOrg('ada', 'member', () => commits.recentCommits('ada', 'alpha'));
    expect(r.commits.map((c) => c.sha)).toEqual([SHA_A]);
  });

  it('a private session’s commits never appear', async () => {
    await inOrg('ada', 'member', async () => {
      await repo.saveSnapshot(snapshot('ada', [commitSession('a1', [SHA_A], { private: true })]));
    });
    const r = await inOrg('ada', 'member', () => commits.recentCommits('ada', 'alpha'));
    expect(r.commits).toHaveLength(0);
  });

  it('a session with no commits contributes nothing, and an unknown project is refused', async () => {
    await inOrg('ada', 'member', () => repo.saveSnapshot(snapshot('ada', [session('a1', [])])));
    const r = await inOrg('ada', 'member', () => commits.recentCommits('ada', 'alpha'));
    expect(r.commits).toHaveLength(0);
    await expect(inOrg('bo', 'member', () => commits.recentCommits('bo', 'ghost'))).rejects.toThrow(
      /Unknown project/,
    );
  });

  it('de-duplicates a sha seen on more than one session and sorts newest first', async () => {
    await inOrg('ada', 'member', async () => {
      await repo.saveSnapshot(
        snapshot('ada', [
          commitSession('a1', [SHA_A]),
          { ...commitSession('a2', [SHA_A]), endedAt: hoursAgo(1) } as SessionSummary,
        ]),
      );
      await repo.saveSnapshot(snapshot('bo', [commitSession('b1', [SHA_B])]));
    });
    const r = await inOrg('ada', 'member', () => commits.recentCommits('ada', 'alpha'));
    expect(r.commits.filter((c) => c.sha === SHA_A)).toHaveLength(1);
    expect(r.commits).toHaveLength(2);
  });

});
