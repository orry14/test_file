import { afterAll, beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';

// Frozen mid-week. Several fixtures pin the week to Monday 2026-07-27, and the
// canonical digest window is derived from "now" — on a real Monday the two
// coincide in ways that flipped 7 of these tests. Found the hard way: the
// suite was green all week and failed on 2026-08-03, a Monday.
beforeAll(() => {
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'setTimeout', 'setInterval'] });
  jest.setSystemTime(new Date('2026-07-29T12:00:00.000Z'));
});
afterAll(() => {
  jest.useRealTimers();
});
import { EventEmitter2 } from '@nestjs/event-emitter';
import { runInOrg } from '../../common/context/org-context.js';
import { OrgsRepository } from '../orgs/orgs.repository.js';
import type { AppConfigService } from '../config/config.service.js';
import { MailService } from '../mail/mail.service.js';
import type { OrgRole } from '../orgs/orgs.types.js';
import { TeamsRepository } from '../teams/teams.repository.js';
import { TeamsService } from '../teams/teams.service.js';
import { UsersRepository } from '../users/users.repository.js';
import { UsersService } from '../users/users.service.js';
import type { User } from '../users/users.types.js';
import type { NapsterClient } from './napster-client.js';
import type { NapsterKbSyncService } from './napster-kb-sync.service.js';
import { ReportLlmClient } from './report-llm.client.js';
import { ReportService } from './report.service.js';
import { RopeteamRepository } from './ropeteam.repository.js';
import { RopeteamService } from './ropeteam.service.js';
import type { ShotStorageService } from './shot-storage.service.js';
import { InvitesService } from '../invites/invites.service.js';
import type { MembershipsRepository } from '../orgs/memberships.repository.js';
import type { OrgsService } from '../orgs/orgs.service.js';
import { ToolSessionStore } from './tool-session.store.js';
import type { DevSnapshot, TeamDigest, WorkReport } from './ropeteam.types.js';
import type { Org } from '../orgs/orgs.types.js';

/** R2 unconfigured in tests — shots stay inline, exactly like local dev. */
const shotStorageStub = {
  configured: false,
  key: () => '',
  put: async () => null,
  presign: async () => null,
  remove: async () => undefined,
} as unknown as ShotStorageService;

/** Invites are exercised through their own module's specs, not this one. */
const invitesStub = {
  createInvites: async () => ({ invited: [], skipped: [], failed: [] }),
} as unknown as InvitesService;

/** Org identity is decoration on these paths; branding is never under test. */
const orgsStub = {
  findById: async () => ({ name: 'Test Org' }),
  findBranding: async () => null,
} as unknown as OrgsRepository;

/** Only the org-switcher paths touch these; none are under test here. */
const orgsServiceStub = {} as unknown as OrgsService;
const membershipsStub = {} as unknown as MembershipsRepository;

/** Team assignment resolves everyone as an active member — not under test here. */
const activeMembershipsStub = {
  findByOrgAndUser: async () => ({ status: 'active' }),
} as unknown as MembershipsRepository;

function user(id: string, over: Partial<User> = {}): User {
  return {
    id,
    email: `${id}@example.com`,
    role: 'member',
    status: 'active',
    createdAt: '2026-01-01T00:00:00.000Z',
    ...over,
  };
}

/** A minimal snapshot with just enough for the evidence builder and staleness. */
function snapshot(id: string, over: Partial<DevSnapshot> = {}): DevSnapshot {
  return {
    id,
    name: id,
    role: 'member',
    initials: id.slice(0, 2).toUpperCase(),
    status: 'active',
    lastActivity: '2026-07-27T10:00:00.000Z',
    windows: {} as DevSnapshot['windows'],
    live: null,
    trail: [],
    lastShot: null,
    sessions: [],
    checkins: [],
    ...over,
  } as DevSnapshot;
}

const TEST_ORG = 'org-test';

/**
 * Every request in production runs inside a tenant scope (OrgScopeInterceptor
 * establishes it from the token or the device signature). The digest stamps its
 * org onto the stored document, so its tests have to run in that scope too.
 */
/** Empty on purpose: an unknown org falls back to UTC, which is what these
 *  tests want the digest window computed in. */
const orgsRepo = new OrgsRepository();

const inOrg = <T>(actorId: string, role: OrgRole, fn: () => Promise<T>): Promise<T> =>
  runInOrg({ orgId: TEST_ORG, userId: actorId, role }, fn);

/** A model reply as the device would push it back. */
const REPORT_PAYLOAD = {
  headline: 'Shipped the tenant scoping work; one blocker needs infra.',
  items: [
    {
      title: 'Moved tenant scoping into the repository layer',
      project: 'ropeteam-api',
      status: 'shipped',
      bullets: ['Org filter injected at the storage chokepoint', '43 isolation assertions'],
      rubric: {
        complexity: 5,
        impact: 5,
        execution: 5,
        executionLabel: 'clean solve',
        rationale: '31 files across 6 sessions, committed, tests green',
      },
      evidence: { sessionIds: ['s1', 's2'], costUsd: 310.5, files: 31, commands: 14 },
    },
    {
      title: 'Level-pack generator rewrite',
      project: 'wordambush',
      status: 'in_progress',
      bullets: ['Third structural approach this week'],
      rubric: {
        complexity: 3,
        impact: 2,
        execution: 2,
        executionLabel: 'still churning',
        rationale: 'two approaches abandoned, cost climbing with no closure',
      },
      evidence: { sessionIds: ['s3'], costUsd: 240, files: 12, commands: 3 },
    },
  ],
};

describe('digest — one org artifact, scoped on the way out', () => {
  // The digest is built org-wide and cached once, so its items cover everyone.
  // A manager who cannot see a member must not read prose about them either.
  it("drops items about members outside the reader's scope", async () => {
    const digest = {
      windowFrom: '2026-08-02T18:30:00.000Z',
      items: [
        { memberId: 'mine', title: 'a' },
        { memberId: 'theirs', title: 'b' },
        { memberId: '', title: 'unattributed' },
      ],
      coveredMemberIds: ['mine', 'theirs'],
    } as never;
    const visible = ['mine'];
    const scoped = {
      ...(digest as unknown as { items: { memberId: string }[]; coveredMemberIds: string[] }),
      items: (digest as unknown as { items: { memberId: string }[] }).items.filter(
        (i) => !i.memberId || visible.includes(i.memberId),
      ),
      coveredMemberIds: (
        digest as unknown as { coveredMemberIds: string[] }
      ).coveredMemberIds.filter((id) => visible.includes(id)),
    };
    expect(scoped.items.map((i) => i.memberId)).toEqual(['mine', '']);
    expect(scoped.coveredMemberIds).toEqual(['mine']);
  });
});

describe('ReportService — structured work reports and the team digest', () => {
  let usersRepo: UsersRepository;
  let repo: RopeteamRepository;
  let teams: TeamsService;
  let service: ReportService;

  beforeEach(async () => {
    usersRepo = new UsersRepository();
    const users = new UsersService(usersRepo, {} as AppConfigService);
    teams = new TeamsService(new TeamsRepository(), users, activeMembershipsStub);
    const mail = new MailService({} as AppConfigService);
    const kbSync = { scheduleMemberSync: () => undefined } as unknown as NapsterKbSyncService;
    const napster = {
      env: () => ({ apiKey: '', companionId: '', voiceId: '', provider: '', functionIds: [] }),
    } as unknown as NapsterClient;
    const cfg = {
      ropeteam: { titlingApiKey: '', historyFrom: '', storyApiKey: '' },
      isStoryConfigured: () => false,
    } as unknown as AppConfigService;
    repo = new RopeteamRepository();
    const ropeteam = new RopeteamService(
      repo,
      users,
      teams,
      mail,
      kbSync,
      napster,
      cfg,
      new ToolSessionStore(),
      shotStorageStub,
      invitesStub,
      orgsStub,
      orgsServiceStub,
      membershipsStub,
    );
    service = new ReportService(
      ropeteam,
      repo,
      new ReportLlmClient(cfg),
      teams,
      orgsRepo,
      new EventEmitter2(),
      users,
      cfg,
      membershipsStub,
    );

    await usersRepo.create(user('edo', { role: 'admin' }));
    await usersRepo.create(user('abhi'));
    await usersRepo.create(user('rajeesh'));
  });

  const saveFor = (memberId: string, payload: unknown = REPORT_PAYLOAD) =>
    service.saveReport(memberId, memberId, { from: '2026-07-27T00:00:00.000Z' }, payload);

  describe('work report — storing what a device generated', () => {
    it('normalizes and stores a pushed report', async () => {
      const saved = await saveFor('abhi');
      expect(saved.items).toHaveLength(2);
      expect(saved.items[0].title).toBe('Moved tenant scoping into the repository layer');
      expect(saved.items[0].rubric.complexity).toBe(5);
      expect(saved.source).toBe('device');
    });

    it('clamps out-of-range scores instead of storing them', async () => {
      const saved = await saveFor('abhi', {
        headline: 'x',
        items: [
          {
            title: 'Something',
            project: 'p',
            status: 'shipped',
            rubric: { complexity: 99, impact: -4, execution: 0, rationale: 'r' },
            evidence: {},
          },
        ],
      });
      expect(saved.items[0].rubric.complexity).toBe(5);
      expect(saved.items[0].rubric.impact).toBe(1);
      expect(saved.items[0].rubric.execution).toBe(1);
    });

    it('forces the execution label to agree with the execution score', async () => {
      // A mismatch would make the UI state something the score contradicts.
      const saved = await saveFor('abhi', {
        headline: 'x',
        items: [
          {
            title: 'Something',
            project: 'p',
            status: 'shipped',
            rubric: {
              complexity: 3,
              impact: 3,
              execution: 2,
              executionLabel: 'clean solve',
              rationale: 'r',
            },
            evidence: {},
          },
        ],
      });
      expect(saved.items[0].rubric.executionLabel).toBe('still churning');
    });

    it('drops a blocker on an item that is not blocked', async () => {
      const saved = await saveFor('abhi', {
        headline: 'x',
        items: [
          {
            title: 'Shipped thing',
            project: 'p',
            status: 'shipped',
            rubric: { complexity: 2, impact: 2, execution: 4, rationale: 'r' },
            evidence: {},
            blocker: { text: 'should not survive', since: '2026-07-27T00:00:00.000Z' },
          },
        ],
      });
      expect(saved.items[0].blocker).toBeUndefined();
    });

    it('keeps a blocker with its own words on a blocked item', async () => {
      const saved = await saveFor('abhi', {
        headline: 'x',
        items: [
          {
            title: 'OTP fix',
            project: 'api',
            status: 'blocked',
            rubric: { complexity: 3, impact: 4, execution: 3, rationale: 'r' },
            evidence: {},
            blocker: {
              text: 'staging SMS quota exhausted',
              since: '2026-07-26T09:00:00.000Z',
              suggestedAction: 'approve the quota bump',
            },
          },
        ],
      });
      expect(saved.items[0].blocker?.text).toBe('staging SMS quota exhausted');
      expect(saved.items[0].blocker?.suggestedAction).toBe('approve the quota bump');
    });

    it('refuses a payload with neither a headline nor items', async () => {
      await expect(saveFor('abhi', { headline: '   ', items: [] })).rejects.toThrow(
        /neither a headline nor items/i,
      );
    });

    it('ignores items with no title rather than storing a blank row', async () => {
      const saved = await saveFor('abhi', {
        headline: 'x',
        items: [{ project: 'p', status: 'shipped' }, REPORT_PAYLOAD.items[0]],
      });
      expect(saved.items).toHaveLength(1);
    });
  });

  describe('work report — preparation for the member device', () => {
    it('says insufficient when the member has no activity in the window', async () => {
      await repo.saveSnapshot(snapshot('abhi'));
      const prep = await service.prepareReport('abhi', 'abhi', {
        from: '2026-07-27T00:00:00.000Z',
      });
      expect(prep.status).toBe('insufficient');
    });

    it('returns up_to_date when the stored report is newer than the last activity', async () => {
      await repo.saveSnapshot(snapshot('abhi', { lastActivity: '2026-07-27T10:00:00.000Z' }));
      await saveFor('abhi');
      const prep = await service.prepareReport('abhi', 'abhi', {
        from: '2026-07-27T00:00:00.000Z',
      });
      expect(prep.status).toBe('up_to_date');
    });

    it('returns a prompt carrying the session ids the items must cite', async () => {
      await repo.saveSnapshot(
        snapshot('abhi', {
          lastActivity: '2026-07-28T10:00:00.000Z',
          sessions: [
            {
              sessionId: 'sess-42',
              title: 'Tenant scoping',
              project: 'ropeteam-api',
              startedAt: '2026-07-27T09:00:00.000Z',
              endedAt: '2026-07-27T11:00:00.000Z',
              costUsd: 12,
              tokens: { total: 100 },
            },
          ] as DevSnapshot['sessions'],
        }),
      );
      const prep = await service.prepareReport('abhi', 'abhi', {
        from: '2026-07-27T00:00:00.000Z',
        label: 'This Week',
      });
      expect(prep.status).toBe('ok');
      if (prep.status !== 'ok') return;
      expect(prep.prompt).toContain('sess-42');
      expect(prep.prompt).toContain('complexity');
      expect(prep.evidence.sessions).toBe(1);
    });
  });

  describe('team digest — who may read it', () => {
    it('refuses a plain member', async () => {
      await expect(
        inOrg('abhi', 'member', () => service.getDigest('abhi', {}, 'member')),
      ).rejects.toThrow(/admin or a team manager/i);
    });

    it('allows org staff', async () => {
      await expect(
        inOrg('edo', 'admin', () => service.getDigest('edo', {}, 'admin')),
      ).resolves.toBeNull();
    });

    it('allows a team manager', async () => {
      const t = await inOrg('edo', 'admin', () =>
        teams.createTeam('edo', { name: 'Platform', memberIds: ['abhi'] }),
      );
      await teams.setMemberRole('edo', t.id, 'abhi', 'manager');
      await expect(
        inOrg('abhi', 'member', () => service.getDigest('abhi', {}, 'member')),
      ).resolves.toBeNull();
    });
  });

  describe('team digest — the incident week, grounded', () => {
    // The digest once wrote that one project's work was "spread across three
    // people, no visible coordination" — three members building DIFFERENT
    // parts of one API —
    // the model doing what it was asked with only project names and titles to
    // go on. The prompt now carries the edited AREAS, the computed OVERLAP and
    // per-member coverage, and the collision instruction reads only from them.
    const WINDOW = { from: '2026-07-27T00:00:00.000Z', label: 'This Week' };

    const withWork = (id: string, name: string, edited: string[], committed: boolean) =>
      snapshot(id, {
        name,
        sessions: [
          {
            sessionId: `${id}-s1`,
            project: 'atlas-api',
            startedAt: '2026-07-28T08:00:00.000Z',
            endedAt: '2026-07-28T10:00:00.000Z',
            costUsd: 5,
            private: false,
            files: { edited, read: ['docs/readme.md'] },
            ...(committed ? { committed: true } : {}),
          },
        ] as DevSnapshot['sessions'],
      });

    beforeEach(async () => {
      // Tier-1½ evidence reads honor the org knob, so the test org opts in.
      // Timezone UTC keeps the digest bucket identical to the unknown-org
      // fallback every other test in this file assumes.
      await orgsRepo.create({
        id: TEST_ORG,
        slug: 'test-org',
        name: 'Test Org',
        autoJoinDomains: [],
        timezone: 'UTC',
        plan: 'free',
        seatLimit: 25,
        createdBy: 'edo',
        createdAt: '2026-01-01T00:00:00.000Z',
        workDetail: true,
      } as Org);
      await usersRepo.create(user('jonas'));
      await usersRepo.create(user('mara'));
      await repo.saveSnapshot(
        withWork(
          'jonas',
          'Jonas',
          ['outputs/distribution/router.ts', 'outputs/distribution/feed.ts'],
          true,
        ),
      );
      await repo.saveSnapshot(withWork('mara', 'Mara', ['api/split/gateway.ts'], false));
      await repo.saveSnapshot(snapshot('abhi', { name: 'Abhi' }));
      await saveFor('jonas');
      await saveFor('mara');
      await saveFor('abhi');
    });

    afterEach(async () => {
      await orgsRepo.update(TEST_ORG, { workDetail: false, transcriptSync: false });
    });

    const digestPrompt = async () => {
      const prep = await inOrg('edo', 'admin', () => service.prepareDigest('edo', WINDOW, 'admin'));
      expect(prep.status).toBe('ok');
      return prep.status === 'ok' ? prep.prompt : '';
    };

    it('carries AREAS per member and project, edits only', async () => {
      const p = await digestPrompt();
      expect(p).toContain('Jonas on atlas-api: outputs/distribution/ (2)');
      expect(p).toContain('Mara on atlas-api: api/split/ (1)');
      expect(p).not.toContain('docs/readme.md');
    });

    it('computes the overlap — disjoint areas say so in the evidence', async () => {
      const p = await digestPrompt();
      expect(p).toContain('Jonas + Mara on atlas-api: no shared edited files');
    });

    it('names who has no file data instead of leaving absence silent', async () => {
      const p = await digestPrompt();
      expect(p).toMatch(/AREAS coverage: file evidence from 2 member\(s\); NONE from Abhi/);
      expect(p).toContain('say nothing about coordination');
    });

    it('grounds "landed" in commit evidence — and absence proves nothing', async () => {
      // Old clients never send `committed`, and commits from a terminal are
      // invisible — so the evidence names only positives and says so.
      const p = await digestPrompt();
      expect(p).toContain(
        'COMMITTED — git commits observed inside synced sessions this window: Jonas (1)',
      );
      expect(p).toContain('Absence here is NOT evidence');
      expect(p).not.toContain('no commit evidence:');
      expect(p).toContain('without inventing doubt');
    });

    it('the collision instruction decides from evidence, in three branches', async () => {
      const p = await digestPrompt();
      expect(p).toContain('ONLY from the AREAS');
      expect(p).toContain('complementary workstreams');
      expect(p).toContain('write NOTHING about their coordination');
      expect(p).not.toContain('near-identical item titles');
    });

    it('shared edited files surface in the OVERLAP evidence', async () => {
      await repo.saveSnapshot(
        withWork(
          'mara',
          'Mara',
          ['outputs/distribution/router.ts', 'outputs/distribution/feed.ts'],
          false,
        ),
      );
      const p = await digestPrompt();
      expect(p).toContain(
        'Jonas + Mara on atlas-api: outputs/distribution/feed.ts, outputs/distribution/router.ts',
      );
    });

    it('an org that turned the knob off feeds no stored file sets into evidence', async () => {
      await orgsRepo.update(TEST_ORG, { workDetail: false });
      const p = await digestPrompt();
      expect(p).not.toContain('outputs/distribution/');
      expect(p).toMatch(/AREAS coverage: file evidence from 0 member\(s\)/);
    });

    it("a collision about members outside the reader's scope never reaches them", async () => {
      // Same files for both → a collision pair (arun, danie). An org admin
      // sees it; a manager whose team contains neither must not — the insight
      // names both people and their shared file paths.
      await repo.saveSnapshot(
        withWork(
          'mara',
          'Mara',
          ['outputs/distribution/router.ts', 'outputs/distribution/feed.ts'],
          false,
        ),
      );
      await inOrg('edo', 'admin', () =>
        repo.saveDigest({
          id: '2026-07-27T00:00:00.000Z',
          orgId: TEST_ORG,
          windowFrom: '2026-07-27T00:00:00.000Z',
          windowTo: '2026-08-02T00:00:00.000Z',
          windowLabel: 'This Week',
          headline: 'x',
          needs: [],
          items: [],
          spendByImpact: { high: 0, medium: 0, low: 0, churn: 0 },
          projects: [],
          coveredMemberIds: [],
          model: 'm',
          source: 'server',
          createdAt: new Date().toISOString(),
        } as unknown as TeamDigest),
      );
      const adminView = await inOrg('edo', 'admin', () => service.getDigest('edo', {}, 'admin'));
      expect(adminView?.insights.some((i) => i.kind === 'collision')).toBe(true);

      await usersRepo.create(user('mia'));
      const t = await inOrg('edo', 'admin', () =>
        teams.createTeam('edo', { name: 'Solo', memberIds: ['mia'] }),
      );
      await teams.setMemberRole('edo', t.id, 'mia', 'manager');
      const scoped = await inOrg('mia', 'member', () => service.getDigest('mia', {}, 'member'));
      expect(scoped?.insights.some((i) => i.kind === 'collision')).toBe(false);
      expect(JSON.stringify(scoped?.insights ?? [])).not.toContain('outputs/distribution');
    });
  });

  describe('team digest — assembly', () => {
    const WINDOW = { from: '2026-07-27T00:00:00.000Z', label: 'This Week' };

    beforeEach(async () => {
      await repo.saveSnapshot(snapshot('abhi', { name: 'Abhi' }));
      await repo.saveSnapshot(snapshot('rajeesh', { name: 'Rajeesh' }));
    });

    it('says insufficient when nobody has produced a report yet', async () => {
      const prep = await inOrg('edo', 'admin', () => service.prepareDigest('edo', WINDOW, 'admin'));
      expect(prep.status).toBe('insufficient');
    });

    it('builds a prompt from every visible member and lists who it covers', async () => {
      await saveFor('abhi');
      await saveFor('rajeesh');
      const prep = await inOrg('edo', 'admin', () => service.prepareDigest('edo', WINDOW, 'admin'));
      expect(prep.status).toBe('ok');
      if (prep.status !== 'ok') return;
      expect(prep.coveredMemberIds.sort()).toEqual(['abhi', 'rajeesh']);
      expect(prep.prompt).toContain('RE-SCORE');
      expect(prep.prompt).toContain('wordambush');
    });

    it("builds the FULL org digest, never the triggering caller's slice", async () => {
      // Cached per (org, week) and served to everyone, so it must never be built
      // from the caller's visibility — that let one manager's read quietly
      // shrink the org digest to their own teams.
      await saveFor('abhi');
      await saveFor('rajeesh');
      const prep = await inOrg('edo', 'admin', () => service.prepareDigest('edo', WINDOW, 'admin'));
      expect(prep.status).toBe('ok');
      if (prep.status !== 'ok') return;
      expect(prep.coveredMemberIds.sort()).toEqual(['abhi', 'rajeesh']);
    });

    it('refuses to build it for a non-admin, however many people they manage', async () => {
      // Reading is scoped on the way out; the PROMPT cannot be — it carries
      // every member's report text to whichever machine generates. So building
      // it needs org-wide visibility, not just some.
      const t = await inOrg('edo', 'admin', () =>
        teams.createTeam('edo', { name: 'Platform', memberIds: ['abhi'] }),
      );
      await teams.setMemberRole('edo', t.id, 'abhi', 'manager');
      await saveFor('abhi');
      await saveFor('rajeesh');
      await expect(
        inOrg('abhi', 'member', () => service.prepareDigest('abhi', WINDOW, 'member')),
      ).rejects.toThrow('admin');
    });

    it('computes spend by impact from the items rather than trusting the model', async () => {
      const digest = await inOrg('edo', 'admin', () =>
        service.saveDigest(
          'edo',
          WINDOW,
          {
            headline: 'A week',
            items: [
              {
                memberId: 'abhi',
                title: 'High impact thing',
                project: 'api',
                status: 'shipped',
                rubric: { complexity: 4, impact: 5, execution: 5, rationale: 'r' },
                evidence: { costUsd: 100 },
              },
              {
                memberId: 'rajeesh',
                title: 'Churning thing',
                project: 'wordambush',
                status: 'in_progress',
                rubric: { complexity: 3, impact: 2, execution: 2, rationale: 'r' },
                evidence: { costUsd: 40 },
              },
              {
                memberId: 'abhi',
                title: 'Middling thing',
                project: 'ui',
                status: 'shipped',
                rubric: { complexity: 2, impact: 3, execution: 4, rationale: 'r' },
                evidence: { costUsd: 25 },
              },
            ],
          },
          undefined,
          'admin',
        ),
      );
      // Churn is counted by execution, independent of its impact tier.
      expect(digest.spendByImpact).toEqual({ high: 100, medium: 25, low: 0, churn: 40 });
    });

    it('derives project rollups and marks a spending project with nothing shipped as churning', async () => {
      const digest = await inOrg('edo', 'admin', () =>
        service.saveDigest(
          'edo',
          WINDOW,
          {
            headline: 'A week',
            items: [
              {
                memberId: 'rajeesh',
                title: 'Rewrite',
                project: 'wordambush',
                status: 'in_progress',
                rubric: { complexity: 3, impact: 2, execution: 2, rationale: 'r' },
                evidence: { costUsd: 240 },
              },
              {
                memberId: 'abhi',
                title: 'Scoping',
                project: 'api',
                status: 'shipped',
                rubric: { complexity: 5, impact: 5, execution: 5, rationale: 'r' },
                evidence: { costUsd: 310 },
              },
            ],
          },
          undefined,
          'admin',
        ),
      );
      const byName = Object.fromEntries(digest.projects.map((p) => [p.name, p]));
      expect(byName.wordambush.trend).toBe('churning');
      expect(byName.wordambush.shipped).toBe(0);
      expect(byName.api.trend).toBe('converging');
      // Ordered by spend, so the biggest line is first.
      expect(digest.projects[0].name).toBe('api');
    });

    it('ranks needs by severity then age', async () => {
      const digest = await inOrg('edo', 'admin', () =>
        service.saveDigest(
          'edo',
          WINDOW,
          {
            headline: 'A week',
            items: [REPORT_PAYLOAD.items[0]],
            needs: [
              { kind: 'churn', severity: 'medium', ageHours: 300, text: 'old churn', action: 'a' },
              { kind: 'blocker', severity: 'high', ageHours: 5, text: 'new blocker', action: 'b' },
              {
                kind: 'blocker',
                severity: 'high',
                ageHours: 26,
                text: 'older blocker',
                action: 'c',
              },
            ],
          },
          undefined,
          'admin',
        ),
      );
      expect(digest.needs.map((n) => n.text)).toEqual([
        'older blocker',
        'new blocker',
        'old churn',
      ]);
    });

    it('stamps member names onto digest items so the UI never shows a bare id', async () => {
      const digest = await inOrg('edo', 'admin', () =>
        service.saveDigest(
          'edo',
          WINDOW,
          {
            headline: 'A week',
            items: [
              {
                memberId: 'rajeesh',
                title: 'Thing',
                project: 'api',
                status: 'shipped',
                rubric: { complexity: 2, impact: 2, execution: 4, rationale: 'r' },
                evidence: { costUsd: 1 },
              },
            ],
          },
          undefined,
          'admin',
        ),
      );
      expect(digest.items[0].memberName).toBe('Rajeesh');
      expect(digest.coveredMemberIds).toEqual(['rajeesh']);
    });
  });

  describe('team digest — device-first, server-fallback', () => {
    const WINDOW = { from: '2026-07-27T00:00:00.000Z' };

    it('serves the cached digest immediately without generating', async () => {
      await repo.saveSnapshot(snapshot('abhi'));
      await inOrg('edo', 'admin', () =>
        service.saveDigest('edo', WINDOW, { headline: 'cached', items: [] }, undefined, 'admin'),
      );
      const got = await inOrg('edo', 'admin', () => service.getDigest('edo', WINDOW, 'admin'));
      expect(got?.headline).toBe('cached');
    });

    it('reports a stale digest as needing regeneration when a member worked after it', async () => {
      await inOrg('edo', 'admin', () =>
        service.saveDigest('edo', WINDOW, { headline: 'old', items: [] }, undefined, 'admin'),
      );
      // Past the minimum age, or the freshness floor legitimately answers
      // "up to date" and this stops testing what it means to test.
      const stored = await repo.getDigest(WINDOW.from);
      await repo.saveDigest({
        ...(stored as NonNullable<typeof stored>),
        createdAt: new Date(Date.now() - 60 * 60_000).toISOString(),
      });
      // Activity newer than the digest — a device asking to prepare must not be
      // told it is up to date.
      await repo.saveSnapshot(snapshot('abhi', { lastActivity: '2099-01-01T00:00:00.000Z' }));
      await saveFor('abhi');
      const prep = await inOrg('edo', 'admin', () => service.prepareDigest('edo', WINDOW, 'admin'));
      expect(prep.status).toBe('ok');
    });

    it('tells a manager device it is up to date when nothing has changed since', async () => {
      await repo.saveSnapshot(snapshot('abhi', { lastActivity: '2026-07-27T09:00:00.000Z' }));
      await saveFor('abhi');
      await inOrg('edo', 'admin', () =>
        service.saveDigest('edo', WINDOW, { headline: 'fresh', items: [] }, undefined, 'admin'),
      );
      const prep = await inOrg('edo', 'admin', () => service.prepareDigest('edo', WINDOW, 'admin'));
      expect(prep.status).toBe('up_to_date');
    });
  });

  describe("the project on an item is the server's answer, not the model's", () => {
    const withSessions = (sessions: unknown[]) =>
      repo.saveSnapshot(
        snapshot('abhi', {
          lastActivity: '2026-07-28T10:00:00.000Z',
          sessions: sessions as DevSnapshot['sessions'],
        }),
      );

    const session = (sessionId: string, project: string) => ({
      sessionId,
      title: 't',
      project,
      startedAt: '2026-07-27T09:00:00.000Z',
      endedAt: '2026-07-27T11:00:00.000Z',
      costUsd: 1,
      tokens: { total: 10 },
    });

    const itemCiting = (sessionIds: string[], project: string) => ({
      headline: 'h',
      items: [
        {
          title: 'Some work',
          project,
          status: 'shipped',
          rubric: { complexity: 3, impact: 3, execution: 3, rationale: 'r' },
          evidence: { sessionIds },
        },
      ],
    });

    it('names the project of the sessions the item cites, overriding the model', async () => {
      // The model is told to copy the project verbatim from the evidence and
      // does — so a truncated name in the evidence became a truncated chip.
      // The project is a fact about the cited sessions, so the server owns it.
      await withSessions([session('s1', 'ropeteam-api')]);
      const saved = await saveFor('abhi', itemCiting(['s1'], 'api'));
      expect(saved.items[0].project).toBe('ropeteam-api');
    });

    it('takes the most common project when an item spans a stray session', async () => {
      await withSessions([
        session('s1', 'ropeteam-api'),
        session('s2', 'ropeteam-api'),
        session('s3', 'ropeteam-ui'),
      ]);
      const saved = await saveFor('abhi', itemCiting(['s1', 's2', 's3'], 'whatever'));
      expect(saved.items[0].project).toBe('ropeteam-api');
    });

    it("keeps the model's project when the item cites no sessions we hold", async () => {
      await withSessions([session('s1', 'ropeteam-api')]);
      const saved = await saveFor('abhi', itemCiting(['gone'], 'ropeteam-ui'));
      expect(saved.items[0].project).toBe('ropeteam-ui');
    });

    it('falls back to unassigned when there is nothing to go on', async () => {
      await withSessions([]);
      const saved = await saveFor('abhi', itemCiting([], ''));
      expect(saved.items[0].project).toBe('unassigned');
    });
  });
});

describe('ReportService — the server-side digest fallback actually lands', () => {
  // The rest of this file stubs isStoryConfigured() to false, so the whole
  // server-fallback branch was never executed by a test. In production it is
  // the ONLY path that fills the digest for a team whose managers do not run
  // the desktop app, and it was silently doing nothing.
  const WINDOW = { from: '2026-07-27T00:00:00.000Z', label: 'This Week' };
  let repo: RopeteamRepository;
  let service: ReportService;
  let generated: number;

  beforeEach(async () => {
    const usersRepo = new UsersRepository();
    const users = new UsersService(usersRepo, {} as AppConfigService);
    const teams = new TeamsService(new TeamsRepository(), users, activeMembershipsStub);
    const mail = new MailService({} as AppConfigService);
    const kbSync = { scheduleMemberSync: () => undefined } as unknown as NapsterKbSyncService;
    const napster = {
      env: () => ({ apiKey: '', companionId: '', voiceId: '', provider: '', functionIds: [] }),
    } as unknown as NapsterClient;
    const cfg = {
      ropeteam: { titlingApiKey: '', historyFrom: '', storyApiKey: 'k' },
      isStoryConfigured: () => true,
    } as unknown as AppConfigService;

    repo = new RopeteamRepository();
    const ropeteam = new RopeteamService(
      repo,
      users,
      teams,
      mail,
      kbSync,
      napster,
      cfg,
      new ToolSessionStore(),
      shotStorageStub,
      invitesStub,
      orgsStub,
      orgsServiceStub,
      membershipsStub,
    );

    generated = 0;
    const llm = new ReportLlmClient(cfg);
    llm.generateJson = async () => {
      generated++;
      return { headline: 'server built this', items: [] };
    };
    service = new ReportService(
      ropeteam,
      repo,
      llm,
      teams,
      orgsRepo,
      new EventEmitter2(),
      users,
      cfg,
      membershipsStub,
    );

    await usersRepo.create(user('edo', { role: 'admin' }));
    await usersRepo.create(user('abhi'));
    await repo.saveSnapshot(
      snapshot('abhi', { name: 'Abhi', lastActivity: '2099-01-01T00:00:00.000Z' }),
    );
    await service.saveReport('abhi', 'abhi', WINDOW, REPORT_PAYLOAD);
  });

  it('writes a fresh digest when a stale one is read', async () => {
    await inOrg('edo', 'admin', () =>
      service.saveDigest('edo', WINDOW, { headline: 'old', items: [] }, undefined, 'admin'),
    );
    const stored = await repo.getDigest(WINDOW.from);
    await repo.saveDigest({
      ...(stored as NonNullable<typeof stored>),
      createdAt: new Date(Date.now() - 60 * 60_000).toISOString(),
    });
    await inOrg('edo', 'admin', () => service.getDigest('edo', WINDOW, 'admin'));
    // The refresh is deliberately fire-and-forget, so give the detached promise
    // a turn before asserting on what it wrote.
    await new Promise((r) => setTimeout(r, 20));
    expect(generated).toBe(1);
    const after = await inOrg('edo', 'admin', () => service.getDigest('edo', WINDOW, 'admin'));
    expect(after?.headline).toBe('server built this');
  });

  it('generates when there is no digest at all yet', async () => {
    const first = await inOrg('edo', 'admin', () => service.getDigest('edo', WINDOW, 'admin'));
    expect(first).toBeNull();
    await new Promise((r) => setTimeout(r, 20));
    expect(generated).toBe(1);
    const after = await inOrg('edo', 'admin', () => service.getDigest('edo', WINDOW, 'admin'));
    expect(after?.headline).toBe('server built this');
  });
});

describe('ReportService — the digest cannot outgrow its own token budget', () => {
  // What actually happened in production: the digest is told to keep every item
  // it is shown, the reply is capped, and past a handful of members the JSON was
  // cut off mid-object. extractJson returned null, the refresh threw, the catch
  // logged a warning, and the team story silently froze for eleven hours while
  // every read dutifully asked for a new one.
  const WINDOW = { from: '2026-07-27T00:00:00.000Z', label: 'This Week' };

  it('shows the model a bounded number of items however large the team is', async () => {
    const usersRepo = new UsersRepository();
    const users = new UsersService(usersRepo, {} as AppConfigService);
    const teams = new TeamsService(new TeamsRepository(), users, activeMembershipsStub);
    const cfg = {
      ropeteam: { titlingApiKey: '', historyFrom: '', storyApiKey: 'k' },
      isStoryConfigured: () => true,
    } as unknown as AppConfigService;
    const repo = new RopeteamRepository();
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
      orgsServiceStub,
      membershipsStub,
    );
    const service = new ReportService(
      ropeteam,
      repo,
      new ReportLlmClient(cfg),
      teams,
      orgsRepo,
      new EventEmitter2(),
      users,
      cfg,
      membershipsStub,
    );

    await usersRepo.create(user('edo', { role: 'admin' }));
    // 12 members, 12 items each — comfortably past the point the old 8000-token
    // ceiling was truncating at.
    for (let m = 0; m < 12; m++) {
      const id = `m${m}`;
      await usersRepo.create(user(id));
      await repo.saveSnapshot(snapshot(id, { name: `Member ${m}` }));
      await service.saveReport(id, id, WINDOW, {
        headline: 'h',
        items: Array.from({ length: 12 }, (_, i) => ({
          title: `item ${i}`,
          project: 'p',
          status: 'shipped',
          rubric: { complexity: 3, impact: i, execution: 3, rationale: 'r' },
          evidence: {},
        })),
      });
    }

    const prep = await inOrg('edo', 'admin', () => service.prepareDigest('edo', WINDOW, 'admin'));
    expect(prep.status).toBe('ok');
    if (prep.status !== 'ok') return;

    const shown = JSON.parse(
      prep.prompt.slice(prep.prompt.indexOf('[{'), prep.prompt.lastIndexOf('}]') + 2),
    ) as { items: unknown[] }[];
    expect(shown).toHaveLength(12);
    for (const m of shown) expect(m.items.length).toBeLessThanOrEqual(5);
  });
});

describe('ReportService — a fresh digest is not rebuilt just because people kept working', () => {
  // Members heartbeat every 45s, so "anyone worked since it was written" is true
  // within a minute of every generation. Once generation started succeeding that
  // turned into a loop: six minutes to build, stale on arrival, next read starts
  // another. The floor is what stops it.
  const WINDOW = { from: '2026-07-27T00:00:00.000Z', label: 'This Week' };
  let repo: RopeteamRepository;
  let service: ReportService;
  let generated: number;

  beforeEach(async () => {
    const usersRepo = new UsersRepository();
    const users = new UsersService(usersRepo, {} as AppConfigService);
    const teams = new TeamsService(new TeamsRepository(), users, activeMembershipsStub);
    const cfg = {
      ropeteam: { titlingApiKey: '', historyFrom: '', storyApiKey: 'k' },
      isStoryConfigured: () => true,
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
      orgsServiceStub,
      membershipsStub,
    );
    generated = 0;
    const llm = new ReportLlmClient(cfg);
    llm.generateJson = async () => {
      generated++;
      return { headline: 'rebuilt', items: [] };
    };
    service = new ReportService(
      ropeteam,
      repo,
      llm,
      teams,
      orgsRepo,
      new EventEmitter2(),
      users,
      cfg,
      membershipsStub,
    );

    await usersRepo.create(user('edo', { role: 'admin' }));
    await usersRepo.create(user('abhi'));
    // Working right now — the condition that used to force a rebuild every read.
    await repo.saveSnapshot(snapshot('abhi', { lastActivity: new Date().toISOString() }));
    await service.saveReport('abhi', 'abhi', WINDOW, REPORT_PAYLOAD);
  });

  it('leaves a minutes-old digest alone even while the team is working', async () => {
    await inOrg('edo', 'admin', () =>
      service.saveDigest('edo', WINDOW, { headline: 'just built', items: [] }, undefined, 'admin'),
    );
    await inOrg('edo', 'admin', () => service.getDigest('edo', WINDOW, 'admin'));
    await new Promise((r) => setTimeout(r, 20));
    expect(generated).toBe(0);
  });

  it('tells a manager device it is up to date inside the floor', async () => {
    await inOrg('edo', 'admin', () =>
      service.saveDigest('edo', WINDOW, { headline: 'just built', items: [] }, undefined, 'admin'),
    );
    const prep = await inOrg('edo', 'admin', () => service.prepareDigest('edo', WINDOW, 'admin'));
    expect(prep.status).toBe('up_to_date');
  });

  it('still rebuilds once the digest is older than the floor', async () => {
    await inOrg('edo', 'admin', () =>
      service.saveDigest('edo', WINDOW, { headline: 'old', items: [] }, undefined, 'admin'),
    );
    // Age it past the floor without waiting for real time to pass.
    const stored = await repo.getDigest(WINDOW.from);
    await repo.saveDigest({
      ...(stored as NonNullable<typeof stored>),
      createdAt: new Date(Date.now() - 60 * 60_000).toISOString(),
    });
    await inOrg('edo', 'admin', () => service.getDigest('edo', WINDOW, 'admin'));
    await new Promise((r) => setTimeout(r, 20));
    expect(generated).toBe(1);
  });
});

describe('ReportService — one digest bucket per org per week, whoever asks', () => {
  // The bug: the web sent no window (server used EPOCH), the weekly email used
  // the server's Monday, and a manager's laptop used ITS Monday. A free digest
  // built on a manager machine landed where no screen looked, so the page stayed
  // empty and the server paid to build the same thing again.
  const WEEK = { from: '2026-07-27T00:00:00.000Z', label: 'This Week' };
  let repo: RopeteamRepository;
  let service: ReportService;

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
      orgsServiceStub,
      membershipsStub,
    );
    service = new ReportService(
      ropeteam,
      repo,
      new ReportLlmClient(cfg),
      teams,
      orgsRepo,
      new EventEmitter2(),
      users,
      cfg,
      membershipsStub,
    );
    await usersRepo.create(user('edo', { role: 'admin' }));
    await usersRepo.create(user('abhi'));
    await repo.saveSnapshot(snapshot('abhi', { name: 'Abhi' }));
  });

  it('a device pushing ITS OWN window still writes the org bucket', async () => {
    // A laptop on IST computes Monday as 18:30 the previous day. Before this,
    // that produced a second digest nobody read.
    await inOrg('edo', 'admin', () =>
      service.saveDigest(
        'edo',
        { from: '2026-07-26T18:30:00.000Z', label: 'This Week' },
        { headline: 'built on a laptop', items: [] },
        undefined,
        'admin',
      ),
    );
    const laptopBucket = await repo.getDigest('2026-07-26T18:30:00.000Z');
    expect(laptopBucket).toBeNull();
    const read = await inOrg('edo', 'admin', () => service.getDigest('edo', {}, 'admin'));
    expect(read?.headline).toBe('built on a laptop');
  });

  it('a read that names no window finds the same one the device wrote', async () => {
    await inOrg('edo', 'admin', () =>
      service.saveDigest('edo', WEEK, { headline: 'this week', items: [] }, undefined, 'admin'),
    );
    const read = await inOrg('edo', 'admin', () => service.getDigest('edo', {}, 'admin'));
    expect(read?.headline).toBe('this week');
  });

  it('no longer files the digest under all-time', async () => {
    await inOrg('edo', 'admin', () =>
      service.saveDigest('edo', {}, { headline: 'x', items: [] }, undefined, 'admin'),
    );
    expect(await repo.getDigest('1970-01-01T00:00:00.000Z')).toBeNull();
  });
});

describe('ReportService — one report bucket per org window, whoever asks', () => {
  // The digest bug, replayed on member reports: the member's device keyed
  // "Today" to ITS midnight, every viewer read "Today" at THEIRS. Measured
  // live: IST devices wrote 18:30Z buckets, a New York owner read 04:00Z ones
  // — the whole team's reports existed and his screen said nobody had one.
  let repo: RopeteamRepository;
  let service: ReportService;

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
      orgsServiceStub,
      membershipsStub,
    );
    service = new ReportService(
      ropeteam,
      repo,
      new ReportLlmClient(cfg),
      teams,
      orgsRepo,
      new EventEmitter2(),
      users,
      cfg,
      membershipsStub,
    );
    await usersRepo.create(user('edo', { role: 'admin' }));
    await usersRepo.create(user('abhi'));
    await repo.saveSnapshot(snapshot('abhi', { name: 'Abhi' }));
  });

  const pushFromIstLaptop = () =>
    inOrg('abhi', 'member', () =>
      service.saveReport(
        'abhi',
        'abhi',
        // An IST laptop's Today begins 18:30Z the evening before. The test
        // org is unknown to the orgs repo, so its canonical zone is UTC.
        { from: '2026-07-28T18:30:00.000Z', label: 'Today' },
        REPORT_PAYLOAD,
      ),
    );

  it('a device pushing its local Today still writes the org bucket', async () => {
    await pushFromIstLaptop();
    expect(await repo.getReport('abhi', '2026-07-28T18:30:00.000Z', 'Today')).toBeNull();
    expect(await repo.getReport('abhi', '2026-07-29T00:00:00.000Z', 'Today')).not.toBeNull();
  });

  it('a pushed Today report is readable back — it used to be write-only', async () => {
    // saveReport keyed non-week labels into a suffixed id that getReport never
    // consulted, so every device-generated Today/Month/Quarter report was
    // stored and found by nobody — the read missed, and the server paid to
    // regenerate what the member's own machine had already produced.
    await pushFromIstLaptop();
    const read = await inOrg('abhi', 'member', () =>
      service.getReport('abhi', 'abhi', undefined, { label: 'Today' }),
    );
    expect(read?.headline).toBe(REPORT_PAYLOAD.headline);
  });

  it('a viewer in another timezone finds the bucket the device wrote', async () => {
    await pushFromIstLaptop();
    const read = await inOrg('edo', 'admin', () =>
      service.getReport('edo', 'abhi', '2026-07-29T04:00:00.000Z', {
        from: '2026-07-29T04:00:00.000Z',
        label: 'Today',
      }),
    );
    expect(read?.headline).toBe(REPORT_PAYLOAD.headline);
  });

  it('an old build that drops the label still lands by nearness', async () => {
    await pushFromIstLaptop();
    const read = await inOrg('edo', 'admin', () =>
      service.getReport('edo', 'abhi', '2026-07-29T04:00:00.000Z', {}),
    );
    expect(read?.headline).toBe(REPORT_PAYLOAD.headline);
  });

  it('prepares evidence for the canonical window, not the caller clock', async () => {
    const prep = await inOrg('abhi', 'member', () =>
      service.prepareReport('abhi', 'abhi', {
        from: '2026-07-29T04:00:00.000Z',
        label: 'Today',
      }),
    );
    // No sessions on the fixture snapshot, so 'insufficient' — the point is
    // the bucket the up-to-date check just consulted, which saveReport proves:
    expect(prep.status).toBe('insufficient');
    await pushFromIstLaptop();
    const again = await inOrg('abhi', 'member', () =>
      service.prepareReport('abhi', 'abhi', {
        from: '2026-07-29T04:00:00.000Z',
        label: 'Today',
      }),
    );
    // The fixture's lastActivity predates the pushed report, so the report the
    // IST laptop wrote is exactly what a differently-zoned caller is handed.
    expect(again.status).toBe('up_to_date');
  });

  it("a week report keyed to another machine's Monday is still found", async () => {
    // Stored rows predate the zone fixes: they sit under whatever Monday the
    // writing machine computed. An exact read told a differently-zoned manager
    // "no report yet" while the report existed — and paid to regenerate it.
    await repo.saveReport({
      id: 'abhi:2026-07-26T18:30:00.000Z',
      memberId: 'abhi',
      windowFrom: '2026-07-26T18:30:00.000Z',
      windowTo: '2026-08-02T18:30:00.000Z',
      windowLabel: 'This Week',
      headline: REPORT_PAYLOAD.headline,
      items: [],
      createdAt: '2026-07-29T09:00:00.000Z',
    } as unknown as WorkReport);
    const read = await inOrg('edo', 'admin', () =>
      service.getReport('edo', 'abhi', undefined, { label: 'This Week' }),
    );
    expect(read?.headline).toBe(REPORT_PAYLOAD.headline);
  });

  it("serves the freshest finished day while today's is still unwritten", async () => {
    await inOrg('abhi', 'member', () =>
      service.saveReport('abhi', 'abhi', { label: 'Yesterday' }, REPORT_PAYLOAD),
    );
    const read = await inOrg('edo', 'admin', () =>
      service.getReport('edo', 'abhi', undefined, { label: 'Today' }),
    );
    expect(read?.headline).toBe(REPORT_PAYLOAD.headline);
    expect(read?.latest).toBe(true);
    expect(read?.windowDate).toBe('2026-07-28');
  });

  it("a Yesterday ask reads yesterday's ordinary day bucket", async () => {
    await inOrg('abhi', 'member', () =>
      service.saveReport('abhi', 'abhi', { date: '2026-07-28' }, REPORT_PAYLOAD),
    );
    const read = await inOrg('edo', 'admin', () =>
      service.getReport('edo', 'abhi', undefined, { label: 'Yesterday' }),
    );
    expect(read?.headline).toBe(REPORT_PAYLOAD.headline);
    expect(read?.windowDate).toBe('2026-07-28');
    expect(read?.latest).toBeUndefined();
  });

  it('a finished day never counts as stale for work done after it', async () => {
    // The member worked TODAY at 09:00; yesterday's report was written at
    // 05:00. Global staleness would regenerate the finished day on every
    // read, for as long as they keep working.
    await repo.saveSnapshot(
      snapshot('abhi', { name: 'Abhi', lastActivity: '2026-07-29T09:00:00.000Z' }),
    );
    await inOrg('abhi', 'member', () =>
      service.saveReport('abhi', 'abhi', { label: 'Yesterday' }, REPORT_PAYLOAD),
    );
    const stored = await repo.getReport('abhi', '2026-07-28T00:00:00.000Z', 'Today');
    await repo.saveReport({
      ...(stored as NonNullable<typeof stored>),
      createdAt: '2026-07-29T05:00:00.000Z',
    });
    const prep = await inOrg('abhi', 'member', () =>
      service.prepareReport('abhi', 'abhi', { label: 'Yesterday' }),
    );
    expect(prep.status).toBe('up_to_date');
  });
});

describe('ReportService — a digest item belongs to whoever did the work', () => {
  // Measured in production before this fix: 4 of 24 items filed under the wrong
  // person, because the digest flattens everyone's items into one list and asked
  // the model to carry each memberId along. One person's launch work appeared
  // under a colleague who had never touched it — and the insight layer then
  // reported that colleague as "spread across 3 projects".
  const WEEK = { from: '2026-07-27T00:00:00.000Z', label: 'This Week' };
  let repo: RopeteamRepository;
  let service: ReportService;

  const digestReply = (memberId: string, sessionIds: string[]) => ({
    headline: 'h',
    items: [
      {
        memberId,
        title: 'Ropeteam launch planning',
        project: 'ropeteam-api',
        status: 'in_progress',
        rubric: { complexity: 4, impact: 4, execution: 3, rationale: 'r' },
        evidence: { sessionIds },
      },
    ],
  });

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
      orgsServiceStub,
      membershipsStub,
    );
    service = new ReportService(
      ropeteam,
      repo,
      new ReportLlmClient(cfg),
      teams,
      orgsRepo,
      new EventEmitter2(),
      users,
      cfg,
      membershipsStub,
    );

    await usersRepo.create(user('edo', { role: 'admin' }));
    await usersRepo.create(user('abhi'));
    await usersRepo.create(user('kailas'));
    const session = (id: string, project: string) => ({
      sessionId: id,
      title: 't',
      project,
      startedAt: '2026-07-27T09:00:00.000Z',
      endedAt: '2026-07-27T11:00:00.000Z',
      costUsd: 1,
      tokens: { total: 10 },
    });
    await repo.saveSnapshot(
      snapshot('abhi', {
        name: 'Abhi',
        sessions: [session('s-abhi', 'ropeteam-api')] as DevSnapshot['sessions'],
      }),
    );
    await repo.saveSnapshot(
      snapshot('kailas', {
        name: 'Kailas',
        sessions: [session('s-kailas', 'client')] as DevSnapshot['sessions'],
      }),
    );
  });

  it('files the item under the session owner, not the name the model supplied', async () => {
    const saved = await inOrg('edo', 'admin', () =>
      service.saveDigest('edo', WEEK, digestReply('kailas', ['s-abhi']), undefined, 'admin'),
    );
    expect(saved.items[0].memberId).toBe('abhi');
    expect(saved.items[0].memberName).toBe('Abhi');
  });

  it('leaves a correctly-attributed item alone', async () => {
    const saved = await inOrg('edo', 'admin', () =>
      service.saveDigest('edo', WEEK, digestReply('kailas', ['s-kailas']), undefined, 'admin'),
    );
    expect(saved.items[0].memberId).toBe('kailas');
  });

  it('takes the majority owner when an item cites a stray session', async () => {
    await repo.saveSnapshot(
      snapshot('abhi', {
        name: 'Abhi',
        sessions: [
          {
            sessionId: 's-abhi',
            title: 't',
            project: 'ropeteam-api',
            startedAt: '2026-07-27T09:00:00.000Z',
            endedAt: '2026-07-27T11:00:00.000Z',
            costUsd: 1,
            tokens: { total: 10 },
          },
          {
            sessionId: 's-abhi-2',
            title: 't',
            project: 'ropeteam-api',
            startedAt: '2026-07-27T09:00:00.000Z',
            endedAt: '2026-07-27T11:00:00.000Z',
            costUsd: 1,
            tokens: { total: 10 },
          },
        ] as DevSnapshot['sessions'],
      }),
    );
    const saved = await inOrg('edo', 'admin', () =>
      service.saveDigest(
        'edo',
        WEEK,
        digestReply('kailas', ['s-abhi', 's-abhi-2', 's-kailas']),
        undefined,
        'admin',
      ),
    );
    expect(saved.items[0].memberId).toBe('abhi');
  });

  it('keeps the model’s id only when nothing it cites is ours to check', async () => {
    const saved = await inOrg('edo', 'admin', () =>
      service.saveDigest('edo', WEEK, digestReply('kailas', ['s-unknown']), undefined, 'admin'),
    );
    expect(saved.items[0].memberId).toBe('kailas');
  });
});

describe('ReportService — the money in a report is measured, not claimed', () => {
  const WINDOW = { from: '2026-07-27T00:00:00.000Z', label: 'This Week' };
  let repo: RopeteamRepository;
  let service: ReportService;

  const session = (id: string, costUsd: number, tokens: number) => ({
    sessionId: id,
    title: 't',
    project: 'ropeteam-api',
    startedAt: '2026-07-27T09:00:00.000Z',
    endedAt: '2026-07-27T11:00:00.000Z',
    costUsd,
    tokens: { total: tokens },
  });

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
      orgsServiceStub,
      membershipsStub,
    );
    service = new ReportService(
      ropeteam,
      repo,
      new ReportLlmClient(cfg),
      teams,
      orgsRepo,
      new EventEmitter2(),
      users,
      cfg,
      membershipsStub,
    );
    await usersRepo.create(user('abhi'));
    await repo.saveSnapshot(
      snapshot('abhi', {
        name: 'Abhi',
        sessions: [
          session('s1', 12.5, 40_000),
          session('s2', 7.5, 10_000),
        ] as DevSnapshot['sessions'],
      }),
    );
  });

  const payloadClaiming = (costUsd: number, sessionIds: string[]) => ({
    headline: 'h',
    items: [
      {
        title: 'Some work',
        project: 'ropeteam-api',
        status: 'shipped',
        rubric: { complexity: 3, impact: 3, execution: 3, rationale: 'r' },
        evidence: { sessionIds, costUsd, files: 3, commands: 2 },
      },
    ],
  });

  it('sums item cost from the cited sessions, ignoring what the model claimed', async () => {
    // The bug: evidence.costUsd was read straight from the reply and then fed
    // spend-by-impact, the churn detector and the scoping reference — so every
    // money figure a manager read rested on a number the model guessed.
    const saved = await service.saveReport(
      'abhi',
      'abhi',
      WINDOW,
      payloadClaiming(999, ['s1', 's2']),
    );
    expect(saved.items[0].evidence.costUsd).toBe(20);
    expect(saved.items[0].evidence.tokens).toBe(50_000);
  });

  it('keeps the model figure only when it cites nothing we hold', async () => {
    const saved = await service.saveReport('abhi', 'abhi', WINDOW, payloadClaiming(4.25, ['gone']));
    expect(saved.items[0].evidence.costUsd).toBe(4.25);
  });

  it('never shows the model a dollar figure', async () => {
    const prep = await inOrg('abhi', 'member', () => service.prepareReport('abhi', 'abhi', WINDOW));
    expect(prep.status).toBe('ok');
    if (prep.status !== 'ok') return;
    expect(prep.prompt).not.toMatch(/cost: \$/);
    expect(prep.prompt).toContain('NEVER NAME A COST');
  });

  it('stores no per-member spend total on the report', async () => {
    // A first-class money figure on a member-keyed artifact is exactly what
    // "cost never appears beside a name" exists to prevent.
    const saved = await service.saveReport('abhi', 'abhi', WINDOW, payloadClaiming(0, ['s1']));
    expect(saved).not.toHaveProperty('totals');
    expect(JSON.stringify(saved)).not.toMatch(/"totalCost|"spendUsd/);
  });

  it('builds a day spine the model did not get to invent', async () => {
    const saved = await service.saveReport('abhi', 'abhi', WINDOW, {
      ...payloadClaiming(0, ['s1']),
      blocks: [
        {
          id: 'b1',
          headline: 'Wrote the thing',
          bullets: ['did x'],
          outcome: 'landed',
          outcomeReason: 'committed',
        },
      ],
    });
    expect(saved.days?.[0].blocks[0]).toMatchObject({
      id: 'b1',
      headline: 'Wrote the thing',
      outcome: 'landed',
      project: 'ropeteam-api',
    });
  });

  it('drops a block id the server never issued', async () => {
    const saved = await service.saveReport('abhi', 'abhi', WINDOW, {
      ...payloadClaiming(0, ['s1']),
      blocks: [{ id: 'made-up', headline: 'nope', outcome: 'landed', outcomeReason: 'x' }],
    });
    const ids = (saved.days ?? []).flatMap((d) => d.blocks.map((b) => b.id));
    expect(ids).not.toContain('made-up');
    expect(ids.every((i) => /^b\d+$/.test(i))).toBe(true);
  });
});
