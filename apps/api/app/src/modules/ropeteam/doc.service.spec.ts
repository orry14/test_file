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

  beforeEach(async () => {
    usersRepo = new UsersRepository();
    const users = new UsersService(usersRepo, {} as AppConfigService);
    const teams = new TeamsService(new TeamsRepository(), users, activeMembershipsStub);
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
    service = new DocService(
      repo,
      ropeteam,
      teams,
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
          project('alpha', [], {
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

    it('roster members and org staff read; an unrelated member is refused', async () => {
      const mine = await inOrg('rajeesh', 'member', () => service.getDocs('rajeesh', 'alpha'));
      expect(mine.prd?.rev).toBe(1);
      const staff = await inOrg('edo', 'admin', () => service.getDocs('edo', 'alpha', 'admin'));
      expect(staff.prd?.rev).toBe(1);
      await expect(
        inOrg('outsider', 'member', () => service.getDocs('outsider', 'alpha')),
      ).rejects.toThrow(/not visible/);
    });

    it('review sign-off is roster-or-staff, not the wider read door', async () => {
      const reviewed = await inOrg('rajeesh', 'member', () =>
        service.setReviewed('rajeesh', 'alpha', 'prd', true),
      );
      expect(reviewed.status).toBe('reviewed');
      expect(reviewed.reviewedBy).toBe('rajeesh');
      await expect(
        inOrg('outsider', 'member', () => service.setReviewed('outsider', 'alpha', 'prd', true)),
      ).rejects.toThrow(/own members/);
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
});
