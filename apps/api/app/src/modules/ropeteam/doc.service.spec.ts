import { afterAll, beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';

// Frozen mid-week like report.service.spec.ts — cooldowns and entry dates are
// measured against "now", and a suite that is green six days a week is a trap.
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
import { DocLlmClient } from './doc-llm.client.js';
import { DocService } from './doc.service.js';
import { ProjectAccessService } from './project-access.service.js';
import { PathKnowledgeService } from './path-knowledge.service.js';
import { ProjectFileContextService } from './project-file-context.service.js';
import { RopeteamRepository } from './ropeteam.repository.js';
import { RopeteamService } from './ropeteam.service.js';
import type { ShotStorageService } from './shot-storage.service.js';
import { InvitesService } from '../invites/invites.service.js';
import type { MembershipsRepository } from '../orgs/memberships.repository.js';
import type { OrgsService } from '../orgs/orgs.service.js';
import { ToolSessionStore } from './tool-session.store.js';
import { ROPETEAM_EVENTS } from './ropeteam.events.js';
import type { DevSnapshot, RopeProject, SessionSummary } from './ropeteam.types.js';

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

const orgsServiceStub = {} as unknown as OrgsService;
const membershipsStub = {} as unknown as MembershipsRepository;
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

function snapshot(id: string, sessions: SessionSummary[]): DevSnapshot {
  return {
    id,
    name: id,
    role: 'member',
    initials: id.slice(0, 2).toUpperCase(),
    status: 'active',
    lastActivity: '2026-07-29T10:00:00.000Z',
    windows: {} as DevSnapshot['windows'],
    live: null,
    trail: [],
    lastShot: null,
    sessions,
    checkins: [],
  } as unknown as DevSnapshot;
}

function session(id: string, over: Partial<SessionSummary> = {}): SessionSummary {
  return {
    sessionId: id,
    title: `work in ${id}`,
    description: `summary of ${id}`,
    project: 'alpha',
    startedAt: '2026-07-28T09:00:00.000Z',
    endedAt: '2026-07-29T09:00:00.000Z',
    costUsd: 1,
    private: false,
    ...over,
  };
}

function project(key: string, memberIds: string[], over: Partial<RopeProject> = {}): RopeProject {
  return {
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
    ...over,
  };
}

const TEST_ORG = 'org-test';
const inOrg = <T>(actorId: string, role: OrgRole, fn: () => Promise<T>): Promise<T> =>
  runInOrg({ orgId: TEST_ORG, userId: actorId, role }, fn);

const PRD_PAYLOAD = {
  sections: [
    { key: 'overview', body: 'A sync client for team work.' },
    { key: 'problem_goal', body: 'Managers cannot see progress.\n- one picture\n- no meetings' },
    { key: 'made_up_section', body: 'should be dropped' },
  ],
  changeNote: 'Initial draft',
};

const DECISIONS_PAYLOAD = {
  entries: [
    {
      date: '2026-07-28',
      title: 'Store transcripts encrypted per org',
      detail: 'App-layer AES-GCM chosen over disk encryption alone.',
      sessionIds: ['s1', 'invented-id'],
    },
  ],
  changeNote: 'One decision recorded',
};

describe('DocService — living project docs', () => {
  let usersRepo: UsersRepository;
  let repo: RopeteamRepository;
  let ropeteam: RopeteamService;
  let service: DocService;
  let events: EventEmitter2;
  let projectAccess: ProjectAccessService;
  let teamsSvc: TeamsService;
  let usersSvc: UsersService;
  let cfgStub: AppConfigService;

  beforeEach(async () => {
    usersRepo = new UsersRepository();
    const users = new UsersService(usersRepo, {} as AppConfigService);
    usersSvc = users;
    const teams = new TeamsService(new TeamsRepository(), users, activeMembershipsStub);
    teamsSvc = teams;
    const mail = new MailService({} as AppConfigService);
    const kbSync = { scheduleMemberSync: () => undefined } as unknown as NapsterKbSyncService;
    const napster = {
      env: () => ({ apiKey: '', companionId: '', voiceId: '', provider: '', functionIds: [] }),
    } as unknown as NapsterClient;
    const cfg = {
      ropeteam: { titlingApiKey: '', historyFrom: '', storyApiKey: '' },
      isStoryConfigured: () => false,
    } as unknown as AppConfigService;
    cfgStub = cfg;
    repo = new RopeteamRepository();
    ropeteam = new RopeteamService(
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
    events = new EventEmitter2();
    projectAccess = new ProjectAccessService(repo, users, events);
    service = new DocService(
      repo,
      ropeteam,
      teams,
      projectAccess,
      new DocLlmClient(cfg, new ReportLlmClient(cfg)),
      cfg,
      events,
    );

    await usersRepo.create(user('edo', { role: 'admin' }));
    await usersRepo.create(user('abhi'));
    await usersRepo.create(user('rajeesh'));
    await usersRepo.create(user('outsider'));

    await inOrg('abhi', 'member', async () => {
      await repo.saveProject(project('alpha', ['abhi', 'rajeesh']));
      await repo.saveSnapshot(snapshot('abhi', [session('s1'), session('s2')]));
      await repo.saveSnapshot(
        snapshot('rajeesh', [session('s3'), session('s4', { private: true })]),
      );
    });
  });

  describe('prepareDoc — the server picks the target', () => {
    it('offers a project with no doc yet, with the prompt to run', async () => {
      const prep = await inOrg('abhi', 'member', () => service.prepareDoc('abhi', {}));
      expect(prep.status).toBe('ok');
      if (prep.status !== 'ok') return;
      expect(prep.projectKey).toBe('alpha');
      expect(prep.prompt).toContain('alpha');
      expect(prep.rev).toBe(0);
      // The private session never enters the evidence count.
      expect(prep.evidence.sessions).toBe(3);
    });

    it('never offers a project the caller is not on', async () => {
      const prep = await inOrg('outsider', 'member', () => service.prepareDoc('outsider', {}));
      expect(prep.status).toBe('up_to_date');
      await expect(
        inOrg('outsider', 'member', () =>
          service.prepareDoc('outsider', { projectKey: 'alpha', kind: 'prd' }),
        ),
      ).rejects.toThrow('Not your project.');
    });

    it('holds a worked-on doc behind the age cooldown, and force bypasses only that', async () => {
      await inOrg('abhi', 'member', () => service.saveDoc('abhi', 'alpha', 'prd', PRD_PAYLOAD));
      await inOrg('abhi', 'member', () =>
        service.saveDoc('abhi', 'alpha', 'decisions', DECISIONS_PAYLOAD),
      );
      // New activity since both revisions, but both are minutes old — the
      // cooldown holds them; force skips it.
      await inOrg('abhi', 'member', () =>
        repo.saveProject(
          project('alpha', ['abhi'], {
            members: [{ memberId: 'abhi', lastActiveAt: '2026-07-29T12:30:00.000Z' }],
          }),
        ),
      );
      const held = await inOrg('abhi', 'member', () => service.prepareDoc('abhi', {}));
      expect(held.status).toBe('up_to_date');
      const forced = await inOrg('abhi', 'member', () =>
        service.prepareDoc('abhi', { projectKey: 'alpha', kind: 'prd', force: true }),
      );
      expect(forced.status).toBe('ok');
    });

    it('force never manufactures work: a doc nothing changed under stays up to date', async () => {
      await inOrg('abhi', 'member', () => service.saveDoc('abhi', 'alpha', 'prd', PRD_PAYLOAD));
      const forced = await inOrg('abhi', 'member', () =>
        service.prepareDoc('abhi', { projectKey: 'alpha', kind: 'prd', force: true }),
      );
      expect(forced.status).toBe('up_to_date');
    });

    it('a retraction-marked stale doc regenerates without waiting out the cooldown', async () => {
      await inOrg('abhi', 'member', () => service.saveDoc('abhi', 'alpha', 'prd', PRD_PAYLOAD));
      await inOrg('abhi', 'member', async () => {
        const doc = await repo.getProjectDoc('alpha', 'prd');
        await repo.saveProjectDoc({ ...doc!, stale: true });
      });
      const prep = await inOrg('abhi', 'member', () =>
        service.prepareDoc('abhi', { projectKey: 'alpha', kind: 'prd' }),
      );
      expect(prep.status).toBe('ok');
    });
  });

  describe('saveDoc — untrusted payload, server-owned structure', () => {
    it('maps PRD sections onto the server skeleton and drops invented ones', async () => {
      const saved = await inOrg('abhi', 'member', () =>
        service.saveDoc('abhi', 'alpha', 'prd', PRD_PAYLOAD),
      );
      expect(saved).not.toBeNull();
      const keys = saved!.sections!.map((s) => s.key);
      expect(keys).toEqual([
        'overview',
        'problem_goal',
        'current_state',
        'requirements_scope',
        'out_of_scope',
        'open_questions',
      ]);
      expect(saved!.sections!.find((s) => s.key === 'overview')!.body).toContain('sync client');
      expect(saved!.rev).toBe(1);
      expect(saved!.status).toBe('draft');
      expect(saved!.citedSessionIds).toContain('s1');
    });

    it('an unchanged PRD costs no revision', async () => {
      await inOrg('abhi', 'member', () => service.saveDoc('abhi', 'alpha', 'prd', PRD_PAYLOAD));
      const again = await inOrg('abhi', 'member', () =>
        service.saveDoc('abhi', 'alpha', 'prd', PRD_PAYLOAD),
      );
      expect(again!.rev).toBe(1);
    });

    it('keeps stored decision entries verbatim whatever the model echoes back', async () => {
      await inOrg('abhi', 'member', () =>
        service.saveDoc('abhi', 'alpha', 'decisions', DECISIONS_PAYLOAD),
      );
      // The model "rewrites" history: drops the stored entry, reworded titles.
      const hostile = {
        entries: [
          {
            date: '2026-07-29',
            title: 'A brand new decision',
            detail: 'Something real the recent work shows.',
            sessionIds: ['s3'],
          },
        ],
        changeNote: 'rewrote everything',
      };
      const saved = await inOrg('abhi', 'member', () =>
        service.saveDoc('abhi', 'alpha', 'decisions', hostile),
      );
      expect(saved!.entries).toHaveLength(2);
      expect(saved!.entries![0].title).toBe('Store transcripts encrypted per org');
      expect(saved!.entries![1].title).toBe('A brand new decision');
      expect(saved!.rev).toBe(2);
    });

    it('strips invented sessionIds from new entries', async () => {
      const saved = await inOrg('abhi', 'member', () =>
        service.saveDoc('abhi', 'alpha', 'decisions', DECISIONS_PAYLOAD),
      );
      expect(saved!.entries![0].sessionIds).toEqual(['s1']);
    });

    it('no new decisions is a no-op, not a revision', async () => {
      await inOrg('abhi', 'member', () =>
        service.saveDoc('abhi', 'alpha', 'decisions', DECISIONS_PAYLOAD),
      );
      const echo = await inOrg('abhi', 'member', () =>
        service.saveDoc('abhi', 'alpha', 'decisions', DECISIONS_PAYLOAD),
      );
      expect(echo!.rev).toBe(1);
      const empty = await inOrg('abhi', 'member', () =>
        service.saveDoc('abhi', 'beta-none', 'decisions', { entries: [] }).catch((e) => e),
      );
      // Unknown project refuses outright rather than minting a doc.
      expect(empty).toBeInstanceOf(Error);
    });

    it('rejects refusal-looking output instead of storing it', async () => {
      await expect(
        inOrg('abhi', 'member', () =>
          service.saveDoc('abhi', 'alpha', 'prd', {
            sections: [
              { key: 'overview', body: 'I cannot write this document from the inputs provided.' },
            ],
          }),
        ),
      ).rejects.toThrow(/refusal/);
    });

    it('a regeneration resets reviewed back to draft and keeps the prev revision', async () => {
      await inOrg('abhi', 'member', () => service.saveDoc('abhi', 'alpha', 'prd', PRD_PAYLOAD));
      await inOrg('abhi', 'member', () => service.setReviewed('abhi', 'alpha', 'prd', true));
      const revised = await inOrg('abhi', 'member', () =>
        service.saveDoc('abhi', 'alpha', 'prd', {
          sections: [{ key: 'overview', body: 'A very different overview.' }],
          changeNote: 'Rewrote the overview',
        }),
      );
      expect(revised!.rev).toBe(2);
      expect(revised!.status).toBe('draft');
      expect(revised!.changeNotes).toEqual(['Initial draft', 'Rewrote the overview']);
      const prev = await inOrg('abhi', 'member', () => repo.getPrevProjectDoc('alpha', 'prd'));
      expect(prev!.rev).toBe(1);
      expect(prev!.status).toBe('reviewed');
    });

    it('emits PROJECT_DOC_SAVED once per real revision', async () => {
      const seen: unknown[] = [];
      events.on(ROPETEAM_EVENTS.PROJECT_DOC_SAVED, (e) => seen.push(e));
      await inOrg('abhi', 'member', () => service.saveDoc('abhi', 'alpha', 'prd', PRD_PAYLOAD));
      await inOrg('abhi', 'member', () => service.saveDoc('abhi', 'alpha', 'prd', PRD_PAYLOAD));
      expect(seen).toHaveLength(1);
      expect(seen[0]).toMatchObject({ orgId: TEST_ORG, projectKey: 'alpha', kind: 'prd', rev: 1 });
    });

    it('refuses a push from someone not on the project', async () => {
      await expect(
        inOrg('outsider', 'member', () => service.saveDoc('outsider', 'alpha', 'prd', PRD_PAYLOAD)),
      ).rejects.toThrow('Not your project.');
    });
  });

  describe('the read door', () => {
    beforeEach(async () => {
      await inOrg('abhi', 'member', () => service.saveDoc('abhi', 'alpha', 'prd', PRD_PAYLOAD));
    });

    it('the founder and org staff read; a touch-only member and an unrelated member are refused', async () => {
      const founder = await inOrg('abhi', 'member', () => service.getDocs('abhi', 'alpha'));
      expect(founder.prd?.rev).toBe(1);
      const staff = await inOrg('edo', 'admin', () => service.getDocs('edo', 'alpha', 'admin'));
      expect(staff.prd?.rev).toBe(1);
      // rajeesh is on the derived TOUCH roster with no grant. Post the
      // self-admission fix that is display and attribution only — never read
      // authorization — so rajeesh is refused exactly like a stranger.
      await expect(
        inOrg('rajeesh', 'member', () => service.getDocs('rajeesh', 'alpha')),
      ).rejects.toThrow(/not visible/);
      await expect(
        inOrg('outsider', 'member', () => service.getDocs('outsider', 'alpha')),
      ).rejects.toThrow(/not visible/);
    });

    // ── collaboration grants — the Step 4 vertical slice ──────────────────
    // These are the assertions the whole feature exists to make true. The door
    // exercised here is the SAME one the MCP `project_decisions` tool reads
    // through, so a pass means B's own Claude can read A's project context.

    it('a granted collaborator reads the project docs the door would otherwise refuse', async () => {
      // Baseline: outsider is refused.
      await expect(
        inOrg('outsider', 'member', () => service.getDocs('outsider', 'alpha')),
      ).rejects.toThrow(/not visible/);

      await inOrg('abhi', 'member', async () => {
        await projectAccess.invite('abhi', 'alpha', 'outsider');
        await projectAccess.respond('outsider', 'alpha', true);
      });

      const granted = await inOrg('outsider', 'member', () => service.getDocs('outsider', 'alpha'));
      expect(granted.prd?.rev).toBe(1);
    });

    it('a pending invitation opens nothing — only acceptance does', async () => {
      await inOrg('abhi', 'member', () => projectAccess.invite('abhi', 'alpha', 'outsider'));
      await expect(
        inOrg('outsider', 'member', () => service.getDocs('outsider', 'alpha')),
      ).rejects.toThrow(/not visible/);
    });

    it('revoking closes the door on the very next read', async () => {
      await inOrg('abhi', 'member', async () => {
        await projectAccess.invite('abhi', 'alpha', 'outsider');
        await projectAccess.respond('outsider', 'alpha', true);
      });
      await inOrg('outsider', 'member', () => service.getDocs('outsider', 'alpha'));

      await inOrg('abhi', 'member', () => projectAccess.revoke('abhi', 'alpha', 'outsider'));
      // The denial is unchanged; the MESSAGE is deliberately more specific than
      // the generic "not visible to you". A revoked collaborator already knows
      // the project exists — they were working on it — so naming the reason
      // discloses nothing to them and tells them the actionable thing: ask for
      // access again rather than hunt for a broken path. Everyone who never had
      // a grant still gets the indistinguishable generic message below.
      await expect(
        inOrg('outsider', 'member', () => service.getDocs('outsider', 'alpha')),
      ).rejects.toThrow(/revoked/);
    });

    it('a stranger who never had a grant still gets the indistinguishable message', async () => {
      // The prober's view must not improve just because revocation now names
      // itself: someone with no grant row learns nothing about whether the
      // project exists.
      await expect(
        inOrg('outsider', 'member', () => service.getDocs('outsider', 'alpha')),
      ).rejects.toThrow(/not visible/);
    });

    it('a grant on one project does not open another', async () => {
      await inOrg('abhi', 'member', async () => {
        // A second project abhi also works on, so the ONLY thing separating the
        // two for `outsider` is which one the grant names.
        await repo.saveProject(project('beta', ['abhi']));
        await service.saveDoc('abhi', 'beta', 'prd', PRD_PAYLOAD);
        await projectAccess.invite('abhi', 'alpha', 'outsider');
        await projectAccess.respond('outsider', 'alpha', true);
      });
      await inOrg('outsider', 'member', () => service.getDocs('outsider', 'alpha'));
      await expect(
        inOrg('outsider', 'member', () => service.getDocs('outsider', 'beta')),
      ).rejects.toThrow(/not visible|Unknown project/);
    });

    it('a grant does not confer WRITE — a collaborator cannot sign off or push', async () => {
      await inOrg('abhi', 'member', async () => {
        await projectAccess.invite('abhi', 'alpha', 'outsider');
        await projectAccess.respond('outsider', 'alpha', true);
      });
      // Reading is granted; reviewing and pushing are still roster-or-staff.
      await inOrg('outsider', 'member', () => service.getDocs('outsider', 'alpha'));
      await expect(
        inOrg('outsider', 'member', () => service.setReviewed('outsider', 'alpha', 'prd', true)),
      ).rejects.toThrow(/own members/);
      await expect(
        inOrg('outsider', 'member', () => service.saveDoc('outsider', 'alpha', 'prd', PRD_PAYLOAD)),
      ).rejects.toThrow(/Not your project/);
    });

    it('review sign-off is founder-or-worked-collaborator-or-staff, not the read door', async () => {
      const reviewed = await inOrg('abhi', 'member', () =>
        service.setReviewed('abhi', 'alpha', 'prd', true),
      );
      expect(reviewed.status).toBe('reviewed');
      expect(reviewed.reviewedBy).toBe('abhi');
      // A touch-only roster member cannot sign off — touch is not authority.
      await expect(
        inOrg('rajeesh', 'member', () => service.setReviewed('rajeesh', 'alpha', 'prd', true)),
      ).rejects.toThrow(/own members/);
      // Nor can a pure reader: a grant opens the docs, not the review pen.
      await expect(
        inOrg('outsider', 'member', () => service.setReviewed('outsider', 'alpha', 'prd', true)),
      ).rejects.toThrow(/own members/);
    });
  });

  describe('who_knows_path — the authorization door', () => {
    // Tier 1½ must be ON for file sets to exist at all.
    const workDetailOrgs = {
      findById: async () => ({ name: 'Test Org', workDetail: true }),
      findBranding: async () => null,
    } as unknown as OrgsRepository;

    let paths: PathKnowledgeService;

    beforeEach(async () => {
      paths = new PathKnowledgeService(
        new ProjectFileContextService(
          repo,
          service,
          projectAccess,
          teamsSvc,
          usersSvc,
          workDetailOrgs,
          cfgStub,
        ),
      );
      // abhi and rajeesh are on `alpha`; give them edits to find.
      await inOrg('abhi', 'member', async () => {
        await repo.saveSnapshot(
          snapshot('abhi', [
            session('p1', { files: { edited: ['src/auth/oauth.ts'], read: [] } }),
            session('p2', { files: { edited: ['src/auth/oauth.ts'], read: [] } }),
          ]),
        );
        await repo.saveSnapshot(
          snapshot('rajeesh', [session('p3', { files: { edited: ['src/db/pool.ts'], read: [] } })]),
        );
      });
    });

    it('a project member gets the contributors to a path', async () => {
      const r = await inOrg('abhi', 'member', () =>
        paths.whoKnows('abhi', 'alpha', 'src/auth/oauth.ts'),
      );
      expect(r.available).toBe(true);
      expect(r.people.map((p) => p.memberId)).toEqual(['abhi']);
      expect(r.people[0].sessionCount).toBe(2);
    });

    it('an unrelated member is refused — the project door, unchanged', async () => {
      await expect(
        inOrg('outsider', 'member', () => paths.whoKnows('outsider', 'alpha', 'src/auth/oauth.ts')),
      ).rejects.toThrow(/not visible/);
    });

    it('an ACTIVE collaborator gets the answer, and can name the project’s people', async () => {
      await inOrg('abhi', 'member', async () => {
        await projectAccess.invite('abhi', 'alpha', 'outsider');
        await projectAccess.respond('outsider', 'alpha', true);
      });
      const r = await inOrg('outsider', 'member', () =>
        paths.whoKnows('outsider', 'alpha', 'src/auth/oauth.ts'),
      );
      // The point of the tool: a collaborator is deliberately NOT a teammate of
      // anyone on the project, so filtering by teammate alone would answer
      // "nobody" for the one persona this exists to serve.
      expect(r.people.map((p) => p.memberId)).toEqual(['abhi']);
    });

    it('a PENDING invitation opens nothing', async () => {
      await inOrg('abhi', 'member', () => projectAccess.invite('abhi', 'alpha', 'outsider'));
      await expect(
        inOrg('outsider', 'member', () => paths.whoKnows('outsider', 'alpha', 'src/auth/oauth.ts')),
      ).rejects.toThrow(/not visible/);
    });

    it('a REVOKED collaborator is denied on the next call', async () => {
      await inOrg('abhi', 'member', async () => {
        await projectAccess.invite('abhi', 'alpha', 'outsider');
        await projectAccess.respond('outsider', 'alpha', true);
      });
      await inOrg('outsider', 'member', () =>
        paths.whoKnows('outsider', 'alpha', 'src/auth/oauth.ts'),
      );

      await inOrg('abhi', 'member', () => projectAccess.revoke('abhi', 'alpha', 'outsider'));
      await expect(
        inOrg('outsider', 'member', () => paths.whoKnows('outsider', 'alpha', 'src/auth/oauth.ts')),
      ).rejects.toThrow(/not visible/);
    });

    it('a grant on one project does not answer for another', async () => {
      await inOrg('abhi', 'member', async () => {
        await repo.saveProject(project('beta', ['abhi']));
        await projectAccess.invite('abhi', 'alpha', 'outsider');
        await projectAccess.respond('outsider', 'alpha', true);
      });
      await expect(
        inOrg('outsider', 'member', () => paths.whoKnows('outsider', 'beta', 'src/auth/oauth.ts')),
      ).rejects.toThrow(/not visible/);
    });

    it('an unknown path is an empty answer, not an error', async () => {
      const r = await inOrg('abhi', 'member', () =>
        paths.whoKnows('abhi', 'alpha', 'src/nope.ts'),
      );
      expect(r.available).toBe(true);
      expect(r.people).toHaveLength(0);
    });

    it('work detail off reports "no data", never "no access"', async () => {
      const offOrgs = {
        findById: async () => ({ name: 'Test Org', workDetail: false }),
        findBranding: async () => null,
      } as unknown as OrgsRepository;
      const off = new PathKnowledgeService(
        new ProjectFileContextService(
          repo,
          service,
          projectAccess,
          teamsSvc,
          usersSvc,
          offOrgs,
          cfgStub,
        ),
      );
      const r = await inOrg('abhi', 'member', () =>
        off.whoKnows('abhi', 'alpha', 'src/auth/oauth.ts'),
      );
      expect(r.available).toBe(false);
      expect(r.people).toHaveLength(0);
    });
  });

  describe('retraction reaches the docs', () => {
    it('prunes forgotten citations, drops orphaned entries, and marks the doc stale', async () => {
      await inOrg('abhi', 'member', () => service.saveDoc('abhi', 'alpha', 'prd', PRD_PAYLOAD));
      await inOrg('abhi', 'member', () =>
        service.saveDoc('abhi', 'alpha', 'decisions', DECISIONS_PAYLOAD),
      );
      await inOrg('abhi', 'member', () =>
        (
          ropeteam as unknown as {
            forgetFromProjectDocs(forget: Set<string>): Promise<void>;
          }
        ).forgetFromProjectDocs(new Set(['s1'])),
      );
      await inOrg('abhi', 'member', async () => {
        const prd = await repo.getProjectDoc('alpha', 'prd');
        expect(prd!.stale).toBe(true);
        expect(prd!.citedSessionIds).not.toContain('s1');
        const decisions = await repo.getProjectDoc('alpha', 'decisions');
        expect(decisions!.stale).toBe(true);
        // The one entry cited only s1 — it goes with the session.
        expect(decisions!.entries).toHaveLength(0);
        // The displaced revision cited the same sessions; it goes too.
        expect(await repo.getPrevProjectDoc('alpha', 'prd')).toBeNull();
      });
    });
  });

  /**
   * THE HALLUCINATION GATE — end to end through the real save path.
   *
   * doc-claims.spec.ts pins the detector; these pin that saveDoc actually
   * REFUSES the document, so a false claim never reaches storage and the
   * previous revision stands instead.
   */
  describe('unsupported implementation claims', () => {
    const claimPayload = (confidence: string) => ({
      sections: [
        { key: 'overview', body: 'A sync client for team work.', confidence: 'inferred' },
        {
          key: 'current_state',
          body:
            'Session-patch capabilities, including diff viewing and telemetry, have been ' +
            'implemented and verified.',
          confidence,
        },
      ],
      changeNote: 'Claims completion',
    });

    it('refuses a PRD claiming work is done when no evidence session committed', async () => {
      await inOrg('abhi', 'member', async () => {
        await expect(
          service.saveDoc('abhi', 'alpha', 'prd', claimPayload('observed')),
        ).rejects.toThrow(/claimed work was complete without evidence/);
      });
    });

    it('leaves no document behind when it refuses', async () => {
      await inOrg('abhi', 'member', async () => {
        await service.saveDoc('abhi', 'alpha', 'prd', PRD_PAYLOAD);
        const before = await repo.getProjectDoc('alpha', 'prd');
        await expect(
          service.saveDoc('abhi', 'alpha', 'prd', claimPayload('observed')),
        ).rejects.toThrow();
        const after = await repo.getProjectDoc('alpha', 'prd');
        // Same revision, same body: the rejected draft did not land.
        expect(after!.rev).toBe(before!.rev);
        expect(JSON.stringify(after!.sections)).toBe(JSON.stringify(before!.sections));
      });
    });

    it('accepts the same work described as planned rather than done', async () => {
      await inOrg('abhi', 'member', async () => {
        const saved = await service.saveDoc('abhi', 'alpha', 'prd', {
          sections: [
            { key: 'overview', body: 'A sync client for team work.', confidence: 'inferred' },
            {
              key: 'current_state',
              body: 'Session-patch capabilities are planned and not verified.',
              confidence: 'inferred',
            },
          ],
          changeNote: 'Honest about status',
        });
        expect(saved!.sections!.find((x) => x.key === 'current_state')!.body).toMatch(/planned/);
      });
    });

    it('stores the confidence grade, defaulting an ungraded section to inferred', async () => {
      await inOrg('abhi', 'member', async () => {
        const saved = await service.saveDoc('abhi', 'alpha', 'prd', PRD_PAYLOAD);
        for (const sec of saved!.sections!) {
          expect(['observed', 'inferred', 'unknown']).toContain(sec.confidence);
        }
        // PRD_PAYLOAD grades nothing, so every section must be `inferred`.
        expect(saved!.sections!.every((x) => x.confidence === 'inferred')).toBe(true);
      });
    });

    /**
     * PRD REVIEW POLICY — a human sign-off is protected from AI overwrite.
     *
     * The policy: an unreviewed AI doc MAY be shown (it is always labelled a
     * draft — verified in the MCP/UI layers), but once a human marks a revision
     * `reviewed`, the automatic generators must never regenerate over it. Only
     * an explicit human Refresh (`force`) may, and that resets it to draft.
     */
    describe('reviewed docs are protected from AI overwrite', () => {
      const bump = async (): Promise<void> => {
        // Make the project look worked-on AFTER the doc, so the auto picker
        // would otherwise choose it to regenerate.
        await inOrg('abhi', 'member', () =>
          repo.saveProject(
            project('alpha', ['abhi'], {
              members: [{ memberId: 'abhi', lastActiveAt: '2026-08-05T12:30:00.000Z' }],
            }),
          ),
        );
      };

      it('the automatic generator SKIPS a reviewed doc even when the project moved on', async () => {
        // Review the PRD; leave decisions unwritten. The bare (automatic) pick
        // must not choose the reviewed PRD — it falls to the missing decisions
        // doc instead, proving the reviewed one was excluded from selection.
        await inOrg('abhi', 'member', () => service.saveDoc('abhi', 'alpha', 'prd', PRD_PAYLOAD));
        await inOrg('abhi', 'member', () => service.setReviewed('abhi', 'alpha', 'prd', true));
        await bump();
        const auto = await inOrg('abhi', 'member', () => service.prepareDoc('abhi', {}));
        expect(auto.status).toBe('ok');
        if (auto.status === 'ok') expect(auto.kind).toBe('decisions');
      });

      it('an explicit human Refresh (force) MAY regenerate a reviewed doc', async () => {
        await inOrg('abhi', 'member', () => service.saveDoc('abhi', 'alpha', 'prd', PRD_PAYLOAD));
        await inOrg('abhi', 'member', () => service.setReviewed('abhi', 'alpha', 'prd', true));
        await bump();
        const forced = await inOrg('abhi', 'member', () =>
          service.prepareDoc('abhi', { projectKey: 'alpha', kind: 'prd', force: true }),
        );
        expect(forced.status).toBe('ok');
      });

      it('regenerating resets status to draft — a review never silently persists over new AI text', async () => {
        const saved = await inOrg('abhi', 'member', () =>
          service.saveDoc('abhi', 'alpha', 'prd', PRD_PAYLOAD),
        );
        expect(saved!.status).toBe('draft');
        await inOrg('abhi', 'member', () => service.setReviewed('abhi', 'alpha', 'prd', true));
        const reviewed = await repo.getProjectDoc('alpha', 'prd');
        expect(reviewed!.status).toBe('reviewed');
        // A forced regeneration with changed content lands as a draft again.
        const regen = await inOrg('abhi', 'member', () =>
          service.saveDoc('abhi', 'alpha', 'prd', {
            sections: [{ key: 'overview', body: 'A materially different overview.' }],
            changeNote: 'rewrite',
          }),
        );
        expect(regen!.status).toBe('draft');
        expect(regen!.reviewedBy).toBeUndefined();
      });

      it('the background sweep never regenerates a reviewed doc', async () => {
        await inOrg('abhi', 'member', () => service.saveDoc('abhi', 'alpha', 'prd', PRD_PAYLOAD));
        await inOrg('abhi', 'member', () => service.setReviewed('abhi', 'alpha', 'prd', true));
        // isStoryConfigured() is false in this suite, so the sweep short-circuits
        // anyway; the reviewed guard sits BEFORE generation regardless and the
        // result is the same: no regeneration.
        const did = await inOrg('abhi', 'member', () =>
          service.refreshDocInBackground('alpha', 'prd'),
        );
        expect(did).toBe(false);
        const doc = await repo.getProjectDoc('alpha', 'prd');
        expect(doc!.status).toBe('reviewed'); // untouched
      });
    });
  });
});
