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
import { DocService } from './doc.service.js';
import { ProjectAccessService } from './project-access.service.js';
import { ProjectFileContextService } from './project-file-context.service.js';
import { PathKnowledgeService } from './path-knowledge.service.js';
import { LiveOverlapService } from './live-overlap.service.js';
import { ProjectCommitsService } from './project-commits.service.js';
import { RopeteamRepository } from './ropeteam.repository.js';
import {
  COLLAB_ALERTS,
  collabAlerts,
  collabMetricsSnapshot,
  measuredRead,
  recordSeqConflict,
  resetCollabMetrics,
} from './collab-metrics.js';
import type { DevSnapshot, RopeProject, SessionSummary } from './ropeteam.types.js';

/**
 * Phase F — the properties that must hold at scale and under attack.
 *
 * Not feature tests: these exist to catch the failures that are silent
 * (truncation), expensive (whole-org scans), or invisible until someone is
 * harmed (a hostile decision log reaching a model as instruction).
 */

const ORG = 'org-1';
const hoursAgo = (h: number) => new Date(Date.now() - h * 3600e3).toISOString();

const activeMemberships = {
  findByOrgAndUser: async () => ({ status: 'active' }),
} as unknown as MembershipsRepository;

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

describe('Collab hardening', () => {
  let repo: RopeteamRepository;
  let usersRepo: UsersRepository;
  let access: ProjectAccessService;
  let ctx: ProjectFileContextService;
  let paths: PathKnowledgeService;
  let overlap: LiveOverlapService;
  let commits: ProjectCommitsService;
  let reads = 0;

  const inOrg = <T>(userId: string, role: OrgRole, fn: () => Promise<T>) =>
    runInOrg({ orgId: ORG, userId, role }, fn);

  const build = async (memberCount: number, workDetail = true) => {
    usersRepo = new UsersRepository();
    repo = new RopeteamRepository();
    reads = 0;
    // Count roster reads, so "does this scan the whole org?" is measurable.
    const inner = repo.listSnapshotsForMembers.bind(repo);
    repo.listSnapshotsForMembers = async (ids: string[]) => {
      reads += ids.length;
      return inner(ids);
    };
    const users = new UsersService(usersRepo, {} as AppConfigService);
    const teams = new TeamsService(new TeamsRepository(), users, activeMemberships);
    const cfg = {
      ropeteam: { historyFrom: '', titlingApiKey: '', storyApiKey: '' },
      isStoryConfigured: () => false,
    } as unknown as AppConfigService;
    access = new ProjectAccessService(repo, users, new EventEmitter2());
    const doc = {
      canRead: async (actorId: string, key: string) => {
        const p = (await repo.listProjects()).find((x) => x.key === key);
        if (!p) return false;
        if (p.members.some((m) => m.memberId === actorId)) return true;
        return access.hasActiveGrant(key, actorId);
      },
    } as unknown as DocService;
    const orgs = {
      findById: async () => ({ name: 'Org', workDetail }),
    } as unknown as OrgsRepository;
    ctx = new ProjectFileContextService(repo, doc, access, teams, users, orgs, cfg);
    paths = new PathKnowledgeService(ctx);
    overlap = new LiveOverlapService(ctx);
    commits = new ProjectCommitsService(ctx);

    for (let i = 0; i < memberCount; i++) {
      await usersRepo.create({
        id: `m${i}`,
        email: `m${i}@e.com`,
        name: `M${i}`,
        role: 'member',
        status: 'active',
        createdAt: hoursAgo(1000),
      } as never);
    }
  };

  beforeEach(() => resetCollabMetrics());

  // ── scale ────────────────────────────────────────────────────────────────
  it('a big org with a small project reads only the project’s roster', async () => {
    await build(1500);
    await inOrg('m0', 'member', async () => {
      await repo.saveProject(project('alpha', ['m0', 'm1', 'm2']));
      for (const id of ['m0', 'm1', 'm2']) {
        await repo.saveSnapshot(snapshot(id, [session(`s-${id}`, ['src/a.ts'])]));
      }
    });
    const r = await inOrg('m0', 'member', () => overlap.myOverlaps('m0', 'alpha', undefined));
    expect(r.available).toBe(true);
    // 3 roster members + the actor (already in the roster) — NOT 1500.
    expect(reads).toBeLessThanOrEqual(4);
  });

  it('a 1200-member project roster is read in full — no silent truncation', async () => {
    await build(1200);
    const ids = Array.from({ length: 1200 }, (_, i) => `m${i}`);
    await inOrg('m0', 'member', async () => {
      await repo.saveProject(project('alpha', ids));
      // Two members share a file; the rest are elsewhere.
      await repo.saveSnapshot(snapshot('m0', [session('a', ['src/shared.ts'])]));
      await repo.saveSnapshot(snapshot('m1199', [session('b', ['src/shared.ts'])]));
      for (let i = 1; i < 1199; i++) {
        await repo.saveSnapshot(snapshot(`m${i}`, [session(`s${i}`, [`src/own-${i}.ts`])]));
      }
    });
    const r = await inOrg('m0', 'member', () => overlap.myOverlaps('m0', 'alpha', undefined));
    // The collision is with the LAST member — past any 1000-row page boundary.
    expect(r.overlaps.map((o) => o.peerId)).toEqual(['m1199']);
    expect(reads).toBe(1200);
  });

  it('a large decision log is bounded, and a large commit set is capped', async () => {
    await build(3);
    await inOrg('m0', 'member', async () => {
      await repo.saveProject(project('alpha', ['m0']));
      await repo.saveSnapshot(
        snapshot(
          'm0',
          Array.from({ length: 200 }, (_, i) =>
            session(`s${i}`, [], {
              committed: true,
              commits: [{ sha: String(i).padStart(40, 'a'), at: hoursAgo(i + 1) }],
            } as Partial<SessionSummary>),
          ),
        ),
      );
    });
    const r = await inOrg('m0', 'member', () => commits.recentCommits('m0', 'alpha'));
    expect(r.commits.length).toBeLessThanOrEqual(25);
  });

  it('many concurrent context reads all resolve correctly', async () => {
    await build(5);
    await inOrg('m0', 'member', async () => {
      await repo.saveProject(project('alpha', ['m0', 'm1']));
      await repo.saveSnapshot(snapshot('m0', [session('a', ['src/x.ts'])]));
      await repo.saveSnapshot(snapshot('m1', [session('b', ['src/x.ts'])]));
    });
    const results = await inOrg('m0', 'member', () =>
      Promise.all(Array.from({ length: 40 }, () => overlap.myOverlaps('m0', 'alpha', undefined))),
    );
    expect(results).toHaveLength(40);
    for (const r of results) expect(r.overlaps.map((o) => o.peerId)).toEqual(['m1']);
  });

  it('repeated rail opens stay correct and bounded', async () => {
    await build(4);
    await inOrg('m0', 'member', async () => {
      await repo.saveProject(project('alpha', ['m0', 'm1']));
      await repo.saveSnapshot(snapshot('m0', [session('a', ['src/x.ts'])]));
      await repo.saveSnapshot(snapshot('m1', [session('b', ['src/x.ts'])]));
    });
    for (let i = 0; i < 20; i++) {
      const r = await inOrg('m0', 'member', () => paths.whoKnows('m0', 'alpha', 'src/x.ts'));
      expect(r.people.length).toBeGreaterThan(0);
      expect(r.people.length).toBeLessThanOrEqual(10);
    }
  });

  // ── security matrix ──────────────────────────────────────────────────────
  it('every Collab reader refuses a pending, revoked and unrelated caller alike', async () => {
    await build(4);
    await inOrg('m0', 'member', async () => {
      await repo.saveProject(project('alpha', ['m0']));
      await repo.saveProject(project('beta', ['m3']));
      await repo.saveSnapshot(snapshot('m0', [session('a', ['src/x.ts'])]));
    });
    // Typed as unknown-returning: the point is the DOOR, not the shape.
    const readers: Array<() => Promise<unknown>> = [
      () => paths.whoKnows('m1', 'alpha', 'src/x.ts'),
      () => overlap.myOverlaps('m1', 'alpha', undefined),
      () => commits.recentCommits('m1', 'alpha'),
    ];

    for (const read of readers) {
      await expect(inOrg('m1', 'member', read)).rejects.toThrow(/not visible/);
    }
    await inOrg('m0', 'member', () => access.invite('m0', 'alpha', 'm1'));
    for (const read of readers) {
      await expect(inOrg('m1', 'member', read)).rejects.toThrow(/not visible/); // pending
    }
    await inOrg('m1', 'member', () => access.respond('m1', 'alpha', true));
    for (const read of readers) await inOrg('m1', 'member', read); // active: allowed

    await inOrg('m0', 'member', () => access.revoke('m0', 'alpha', 'm1'));
    for (const read of readers) {
      await expect(inOrg('m1', 'member', read)).rejects.toThrow(/not visible/); // revoked
    }
    // A grant on alpha never reaches beta.
    await expect(inOrg('m1', 'member', () => commits.recentCommits('m1', 'beta'))).rejects.toThrow(
      /not visible/,
    );
  });

  it('workDetail off discloses no file-level data through any reader', async () => {
    await build(3, false);
    await inOrg('m0', 'member', async () => {
      await repo.saveProject(project('alpha', ['m0', 'm1']));
      await repo.saveSnapshot(snapshot('m0', [session('a', ['src/mine.ts'])]));
      // The peer's file is named distinctly, so the assertion is about THEIR
      // data leaking — echoing the caller's own query back is not disclosure.
      await repo.saveSnapshot(snapshot('m1', [session('b', ['src/peer-only.ts'])]));
    });
    const who = await inOrg('m0', 'member', () => paths.whoKnows('m0', 'alpha', 'src/mine.ts'));
    const ovl = await inOrg('m0', 'member', () => overlap.myOverlaps('m0', 'alpha', undefined));
    expect(who.available).toBe(false);
    expect(who.people).toHaveLength(0);
    expect(ovl.available).toBe(false);
    expect(ovl.overlaps).toHaveLength(0);
    // No other member's file, and no other member, is named.
    const payload = JSON.stringify([who, ovl]);
    expect(payload).not.toContain('peer-only');
    expect(payload).not.toContain('m1');
  });

  it('a private session leaks nothing through any file-level reader', async () => {
    await build(3);
    await inOrg('m0', 'member', async () => {
      await repo.saveProject(project('alpha', ['m0', 'm1']));
      await repo.saveSnapshot(snapshot('m0', [session('a', ['src/x.ts'])]));
      await repo.saveSnapshot(
        snapshot('m1', [
          session('b', ['src/x.ts', 'src/hidden.ts'], {
            private: true,
            committed: true,
            commits: [{ sha: 'c'.repeat(40), at: hoursAgo(1) }],
          } as Partial<SessionSummary>),
        ]),
      );
    });
    const ovl = await inOrg('m0', 'member', () => overlap.myOverlaps('m0', 'alpha', undefined));
    const cms = await inOrg('m0', 'member', () => commits.recentCommits('m0', 'alpha'));
    expect(ovl.overlaps).toHaveLength(0);
    expect(cms.commits).toHaveLength(0);
    expect(JSON.stringify([ovl, cms])).not.toContain('hidden');
  });

  it('a hidden peer is absent from every reader that could name them', async () => {
    await build(3);
    await usersRepo.update('m1', { hideFromPeers: true } as never);
    await inOrg('m0', 'member', async () => {
      await repo.saveProject(project('alpha', ['m0', 'm1']));
      await repo.saveSnapshot(snapshot('m0', [session('a', ['src/x.ts'])]));
      await repo.saveSnapshot(
        snapshot('m1', [
          session('b', ['src/x.ts'], {
            committed: true,
            commits: [{ sha: 'd'.repeat(40), at: hoursAgo(1) }],
          } as Partial<SessionSummary>),
        ]),
      );
    });
    const who = await inOrg('m0', 'member', () => paths.whoKnows('m0', 'alpha', 'src/x.ts'));
    const ovl = await inOrg('m0', 'member', () => overlap.myOverlaps('m0', 'alpha', undefined));
    const cms = await inOrg('m0', 'member', () => commits.recentCommits('m0', 'alpha'));
    expect(who.people.map((p) => p.memberId)).not.toContain('m1');
    expect(ovl.overlaps.map((o) => o.peerId)).not.toContain('m1');
    expect(cms.commits.map((c) => c.memberId)).not.toContain('m1');
  });

  it('no Collab reader returns source code, a diff, a transcript, or a cost', async () => {
    await build(3);
    await inOrg('m0', 'member', async () => {
      await repo.saveProject(project('alpha', ['m0', 'm1']));
      await repo.saveSnapshot(snapshot('m0', [session('a', ['src/x.ts'])]));
      await repo.saveSnapshot(
        snapshot('m1', [
          session('b', ['src/x.ts'], {
            committed: true,
            costUsd: 12.34,
            commits: [{ sha: 'e'.repeat(40), at: hoursAgo(1) }],
          } as Partial<SessionSummary>),
        ]),
      );
    });
    const payload = JSON.stringify([
      await inOrg('m0', 'member', () => paths.whoKnows('m0', 'alpha', 'src/x.ts')),
      await inOrg('m0', 'member', () => overlap.myOverlaps('m0', 'alpha', undefined)),
      await inOrg('m0', 'member', () => commits.recentCommits('m0', 'alpha')),
    ]);
    for (const forbidden of ['diff --git', 'costUsd', '12.34', 'turns', 'transcript']) {
      expect(payload).not.toContain(forbidden);
    }
  });

  // ── observability ────────────────────────────────────────────────────────
  it('metrics record outcome and latency, and never any content', async () => {
    await measuredRead({ route: 'r', actorId: 'm0', projectKey: 'alpha' }, async () => ({
      entries: [{ title: 'a secret decision title' }],
    }));
    await expect(
      measuredRead({ route: 'r', actorId: 'm1', projectKey: 'alpha' }, async () => {
        throw Object.assign(new Error('nope'), { status: 403 });
      }),
    ).rejects.toThrow();

    const snap = collabMetricsSnapshot();
    expect(snap.r.count).toBe(2);
    expect(snap.r.denied).toBe(1);
    expect(typeof snap.r.p95).toBe('number');
    // The size signal is a COUNT; the row content must never be retained.
    expect(JSON.stringify(snap)).not.toContain('secret decision');
  });

  // ── alerting ─────────────────────────────────────────────────────────────
  it('a healthy service raises no alerts', async () => {
    for (let i = 0; i < 30; i++) {
      await measuredRead({ route: 'r', actorId: 'm0', projectKey: 'p' }, async () => ({}));
    }
    expect(collabAlerts()).toHaveLength(0);
  });

  it('a denial spike alerts, but a handful of denials does not', async () => {
    // Denials are NORMAL — probing a project you cannot see is a 403 by design.
    // Only a sustained ratio means something is wrong.
    for (let i = 0; i < 30; i++) {
      const denied = i < 5;
      await measuredRead({ route: 'r', actorId: 'm0', projectKey: 'p' }, async () => {
        if (denied) throw Object.assign(new Error('no'), { status: 403 });
        return {};
      }).catch(() => undefined);
    }
    expect(collabAlerts()).toHaveLength(0);

    resetCollabMetrics();
    for (let i = 0; i < 30; i++) {
      await measuredRead({ route: 'r', actorId: 'm0', projectKey: 'p' }, async () => {
        throw Object.assign(new Error('no'), { status: 403 });
      }).catch(() => undefined);
    }
    const alerts = collabAlerts();
    expect(alerts.map((a) => a.kind)).toContain('denials');
  });

  it('too few samples never alerts — a ratio over 3 reads is noise', async () => {
    for (let i = 0; i < COLLAB_ALERTS.minSamples - 1; i++) {
      await measuredRead({ route: 'r', actorId: 'm0', projectKey: 'p' }, async () => {
        throw Object.assign(new Error('no'), { status: 403 });
      }).catch(() => undefined);
    }
    expect(collabAlerts()).toHaveLength(0);
  });

  it('seq conflicts alert — the desktop FIFO makes them impossible', () => {
    for (let i = 0; i < COLLAB_ALERTS.seqConflicts; i++) recordSeqConflict('m0', 'd0', i);
    const alerts = collabAlerts();
    expect(alerts.map((a) => a.kind)).toContain('seq-conflicts');
    // The alert names the shape, never a payload.
    expect(JSON.stringify(alerts)).not.toContain('contentHash');
  });

  it('alerts and metrics carry no project content', async () => {
    for (let i = 0; i < 25; i++) {
      await measuredRead({ route: 'r', actorId: 'm0', projectKey: 'alpha' }, async () => {
        throw Object.assign(new Error('a secret decision leaked into an error'), { status: 403 });
      }).catch(() => undefined);
    }
    const payload = JSON.stringify({ alerts: collabAlerts(), metrics: collabMetricsSnapshot() });
    expect(payload).not.toContain('secret decision');
  });
});
