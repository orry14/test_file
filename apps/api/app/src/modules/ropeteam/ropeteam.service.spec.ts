import { beforeEach, describe, expect, it } from '@jest/globals';
import { BadRequestException } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { runInOrg } from '../../common/context/org-context.js';
import type { AppConfigService } from '../config/config.service.js';
import { MailService } from '../mail/mail.service.js';
import type { OrgRole } from '../orgs/orgs.types.js';
import { TeamsRepository } from '../teams/teams.repository.js';
import { TeamsService } from '../teams/teams.service.js';
import { UsersRepository } from '../users/users.repository.js';
import { UsersService } from '../users/users.service.js';
import type { User } from '../users/users.types.js';
import type { RopeSyncContext } from './device-signature.guard.js';
import type { NapsterClient } from './napster-client.js';
import type { NapsterKbSyncService } from './napster-kb-sync.service.js';
import { RopeteamRepository } from './ropeteam.repository.js';
import { RopeteamService } from './ropeteam.service.js';
import type { ShotStorageService } from './shot-storage.service.js';
import { InvitesService } from '../invites/invites.service.js';
import { MembershipsRepository } from '../orgs/memberships.repository.js';
import { OrgsRepository } from '../orgs/orgs.repository.js';
import { OrgsService } from '../orgs/orgs.service.js';
import { InvitesRepository } from '../orgs/invites.repository.js';
import type { TokenService } from '../auth/token.service.js';
import { deriveMembershipId } from '../orgs/orgs.types.js';
import { ToolSessionStore } from './tool-session.store.js';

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

/** Org identity is decoration on these paths; branding is never under test.
 *  `orgKnobs` lets an ingest test flip the per-org sharing knobs. */
let orgKnobs: { workDetail?: boolean; transcriptSync?: boolean } = {};
const orgsStub = {
  findById: async () => ({ name: 'Test Org', ...orgKnobs }),
  findBranding: async () => null,
} as unknown as OrgsRepository;

/** Only the org-switcher paths touch these; none are under test here. */
const orgsServiceStub = {} as unknown as OrgsService;
// Ingest reads the member's own project routing off the membership; "no
// membership" means no web-set rules, which is the neutral case here.
const membershipsStub = {
  findByOrgAndUser: async () => null,
} as unknown as MembershipsRepository;

/** Team assignment resolves everyone as an active member — not under test here. */
const activeMembershipsStub = {
  findByOrgAndUser: async () => ({ status: 'active' }),
} as unknown as MembershipsRepository;

import {
  MAX_FORGET_SESSION_IDS,
  type OneOnOnePrep,
  type ProgressStory,
  type RopeDevice,
  type RopePayloadType,
  type TeamDigest,
  type WorkReport,
} from './ropeteam.types.js';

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

/** Every device in these tests belongs to the one test org. */
const TEST_ORG = 'org-test';

function device(memberId: string, orgId = TEST_ORG): RopeDevice {
  return {
    id: `${memberId}-device`,
    orgId,
    memberId,
    deviceId: `${memberId}-device`,
    publicKeyBase64: 'unused-in-these-tests',
    status: 'active',
    enrolledAt: '2026-01-01T00:00:00.000Z',
  };
}

/**
 * A sync context as DeviceSignatureGuard would build it: the org comes off the
 * stored device record, never off the request. `role` is the member's role in
 * that org — these tests drive the admin/member distinction through the User
 * row, so `member` is the neutral default and cases that need staff powers pass
 * their own.
 */
function ctxFor(memberId: string, role: OrgRole = 'member'): RopeSyncContext {
  return { device: device(memberId), orgId: TEST_ORG, role };
}

describe('RopeteamService — device-authenticated reads (me/role, team-snapshot)', () => {
  let usersRepo: UsersRepository;
  let users: UsersService;
  let teamsService: TeamsService;
  let service: RopeteamService;
  let domainEvents: EventEmitter2;
  let toolSessions: ToolSessionStore;
  let repo: RopeteamRepository;
  /** Members whose knowledge base ingestion asked to be resynced. */
  let kbSyncCalls: string[];

  beforeEach(async () => {
    usersRepo = new UsersRepository();
    users = new UsersService(usersRepo, {} as AppConfigService);
    const teams = new TeamsService(new TeamsRepository(), users, activeMembershipsStub);
    teamsService = teams;
    const mail = new MailService({} as AppConfigService);
    // KB sync does nothing here — only scheduleMemberSync is reachable (from
    // checkin_calls and from retroactive privacy), and the real one exits
    // immediately when unconfigured. Recorded so the privacy tests can assert
    // that the third-party copy is asked to be rebuilt.
    kbSyncCalls = [];
    const kbSync = {
      scheduleMemberSync: (id: string) => kbSyncCalls.push(id),
    } as unknown as NapsterKbSyncService;
    // Napster/config are only touched by getCompanionConfig, not under test here.
    const napster = {
      env: () => ({ apiKey: '', companionId: '', voiceId: '', provider: '', functionIds: [] }),
    } as unknown as NapsterClient;
    const cfg = { ropeteam: { titlingApiKey: '', historyFrom: '' } } as unknown as AppConfigService;
    toolSessions = new ToolSessionStore();
    repo = new RopeteamRepository();
    domainEvents = new EventEmitter2();
    service = new RopeteamService(
      repo,
      users,
      teams,
      mail,
      kbSync,
      napster,
      cfg,
      toolSessions,
      shotStorageStub,
      invitesStub,
      orgsStub,
      orgsServiceStub,
      membershipsStub,
      domainEvents,
    );

    await usersRepo.create(user('edo', { role: 'admin' }));
    await usersRepo.create(user('abhi', { role: 'member' }));
  });

  /** Seed a team inside the org scope, as the controller interceptor provides. */
  const seedTeam = (input: { name: string; memberIds: string[] }) =>
    runInOrg({ orgId: TEST_ORG, userId: 'edo', role: 'admin' }, () =>
      teamsService.createTeam('edo', input),
    );

  /** Promote abhi to manager of a fresh team, using edo's admin powers. */
  const makeAbhiATeamManager = async () => {
    const t = await seedTeam({ name: 'Platform', memberIds: ['abhi'] });
    await teamsService.setMemberRole('edo', t.id, 'abhi', 'manager');
  };

  describe('getMyRole', () => {
    // `isAdmin` rides alongside `isManager` because the desktop gates
    // reporting-line WRITES on admin specifically, not on "any manager" — see
    // the doc comment on getMyRole. Assert both flags on every case: an
    // assertion that only pinned `isManager` is what let the two drift apart
    // in the first place, and a plain team manager being handed `isAdmin: true`
    // would put an editable control in front of someone whose submit then 403s.
    it('reports both flags true for an admin device', async () => {
      // The admin signal now rides on the CONTEXT role — what
      // DeviceSignatureGuard resolved from edo's membership in this org — not
      // on the legacy global User.role.
      const result = await service.getMyRole(ctxFor('edo', 'admin'));
      expect(result).toMatchObject({ isManager: true, isAdmin: true });
    });

    it('reports both flags false for a plain member device', async () => {
      const result = await service.getMyRole(ctxFor('abhi'));
      expect(result).toMatchObject({ isManager: false, isAdmin: false });
    });

    it('promotes to isManager — but NOT isAdmin — once the member becomes a TEAM manager on the web', async () => {
      // The whole point of the API-driven role model: a promotion made on the
      // web Roles page flips the desktop's manager view on its next poll,
      // with no role logic hardcoded client-side. A team-level promotion must
      // not confer platform admin.
      await makeAbhiATeamManager();
      const result = await service.getMyRole(ctxFor('abhi'));
      expect(result).toMatchObject({ isManager: true, isAdmin: false });
    });
  });

  describe('getMyRole — identity a device can re-learn', () => {
    it('returns the account identity so a stale enrollment heals itself', async () => {
      // The bug: a device learned its email once, in the enroll response, and
      // kept it forever. A blank one made every "who am I" gate misfire — the
      // check-in companion appeared for the very accounts it exists to skip —
      // and nothing could ever correct it.
      const result = await service.getMyRole(ctxFor('edo', 'admin'));
      expect(result.memberId).toBe('edo');
      expect(result.email).toBe('edo@example.com');
    });

    it('still answers the role when the member record has gone', async () => {
      await usersRepo.delete?.('edo');
      const result = await service.getMyRole(ctxFor('edo', 'admin'));
      expect(result.isAdmin).toBe(true);
    });
  });

  describe('getTeamSnapshotForDevice', () => {
    it("returns the team snapshot for an admin's device", async () => {
      const snapshot = await service.getTeamSnapshotForDevice(ctxFor('edo', 'admin'));
      expect(snapshot.protocol).toBe('rope-team/1');
      expect(snapshot.team).toBeDefined();
    });

    it("a plain member's device gets a self-only snapshot (their own card)", async () => {
      await usersRepo.create(user('mia', { role: 'member' }));
      await service.getMemberSnapshot('mia', 'mia'); // materialize snapshots
      await service.getMemberSnapshot('abhi', 'abhi');
      const snapshot = await service.getTeamSnapshotForDevice(ctxFor('abhi'));
      expect(Object.keys(snapshot.team)).toEqual(['abhi']); // self, nobody else
    });

    it("returns the team snapshot for a team manager's device", async () => {
      await makeAbhiATeamManager();
      const snapshot = await service.getTeamSnapshotForDevice(ctxFor('abhi'));
      expect(snapshot.protocol).toBe('rope-team/1');
    });

    it("scopes a manager's snapshot to their managed teams; admins still see everyone", async () => {
      // mia uses the app but is on no team abhi manages.
      await usersRepo.create(user('mia', { role: 'member' }));
      await service.getMemberSnapshot('mia', 'mia'); // materialize her snapshot
      await service.getMemberSnapshot('abhi', 'abhi');
      await makeAbhiATeamManager();

      const managerView = await service.getTeamSnapshotForDevice(ctxFor('abhi'));
      expect(managerView.team['mia']).toBeUndefined(); // out of scope
      expect(managerView.team['abhi']).toBeDefined(); // own card always visible

      const adminView = await service.getTeamSnapshotForDevice(ctxFor('edo', 'admin'));
      expect(adminView.team['mia']).toBeDefined(); // admin = whole org
    });

    it('blocks anyone from drilling into a member they share no team with', async () => {
      await usersRepo.create(user('mia', { role: 'member' }));
      await makeAbhiATeamManager();
      await expect(service.getMemberSnapshot('abhi', 'mia')).rejects.toThrow('share a team with');
    });

    // Teammates see each other. The rope only works if the line runs sideways
    // as well as up — a member browsing a colleague is the point, not a leak.
    it('lets a plain member see a teammate, and still refuses a stranger', async () => {
      await usersRepo.create(user('mia', { role: 'member' }));
      await usersRepo.create(user('sam', { role: 'member' }));
      await service.getMemberSnapshot('mia', 'mia');
      await service.getMemberSnapshot('abhi', 'abhi');
      // abhi and mia share a team; sam is on none of them. Neither is a manager.
      await seedTeam({ name: 'Rope', memberIds: ['abhi', 'mia'] });

      const peer = await service.getMemberSnapshot('abhi', 'mia');
      expect(peer.id).toBe('mia');

      const wall = await service.getTeamSnapshotForDevice(ctxFor('abhi'));
      expect(wall.team['mia']).toBeDefined();

      await expect(service.getMemberSnapshot('abhi', 'sam')).rejects.toThrow('share a team with');
    });

    // Sensitivity belongs to the work, not to someone's level in the org chart.
    it('drops someone who opted out of peer visibility, but not from their manager', async () => {
      await usersRepo.create(user('mia', { role: 'member' }));
      await service.getMemberSnapshot('mia', 'mia');
      await service.getMemberSnapshot('abhi', 'abhi');
      const t = await seedTeam({ name: 'Rope', memberIds: ['abhi', 'mia'] });

      await users.setHiddenFromPeers('mia', true);
      await expect(service.getMemberSnapshot('abhi', 'mia')).rejects.toThrow('share a team with');

      // Her own manager still sees her.
      await teamsService.setMemberRole('edo', t.id, 'abhi', 'manager');
      const seen = await service.getMemberSnapshot('abhi', 'mia');
      expect(seen.id).toBe('mia');
    });

    // A reporting line is a real management relationship, not decoration.
    it('lets an org-chart manager see their reports without running a team', async () => {
      await usersRepo.create(user('mia', { role: 'member' }));
      await usersRepo.create(user('sam', { role: 'member' }));
      await service.getMemberSnapshot('mia', 'mia');
      await service.getMemberSnapshot('sam', 'sam');
      // abhi runs no team; mia reports to him, sam reports to mia.
      await users.setManager('mia', 'abhi');
      await users.setManager('sam', 'mia');

      expect((await service.getMemberSnapshot('abhi', 'mia')).id).toBe('mia');
      // the whole subtree, not just the direct report
      expect((await service.getMemberSnapshot('abhi', 'sam')).id).toBe('sam');
      // Mutual, deliberately: a reporting line is a relationship, not a lens
      // pointed one way. Reversed on 2026-08-04 — see listAncestorIds.
      expect((await service.getMemberSnapshot('sam', 'abhi')).id).toBe('abhi');
    });

    // Abhi → Hanif → Nikul, and Abhi → Rajeesh → Haritha, on separate teams so
    // the reporting chain is the only thing granting sight.
    it('gives a reporting line mutual sight, up the whole chain but never sideways', async () => {
      for (const id of ['hanif', 'nikul', 'rajeesh', 'haritha']) {
        await usersRepo.create(user(id, { role: 'member' }));
        await service.getMemberSnapshot(id, id);
      }
      await users.setManager('hanif', 'abhi');
      await users.setManager('nikul', 'hanif');
      await users.setManager('rajeesh', 'abhi');
      await users.setManager('haritha', 'rajeesh');

      // Up the whole chain, not just one rung.
      expect((await service.getMemberSnapshot('nikul', 'hanif')).id).toBe('hanif');
      expect((await service.getMemberSnapshot('nikul', 'abhi')).id).toBe('abhi');
      // And still down.
      expect((await service.getMemberSnapshot('abhi', 'nikul')).id).toBe('nikul');

      // Your line only — a cousin is not on it.
      await expect(service.getMemberSnapshot('nikul', 'haritha')).rejects.toThrow();
      await expect(service.getMemberSnapshot('hanif', 'rajeesh')).rejects.toThrow();
    });

    // Protection points up, responsibility points down.
    it('hides a senior from the people below, but never from their own manager', async () => {
      await usersRepo.create(user('hanif', { role: 'member' }));
      await usersRepo.create(user('nikul', { role: 'member' }));
      await service.getMemberSnapshot('hanif', 'hanif');
      await service.getMemberSnapshot('nikul', 'nikul');
      await users.setManager('hanif', 'abhi');
      await users.setManager('nikul', 'hanif');

      await users.setHiddenFromPeers('hanif', true);
      // Hiding works upward: the report loses sight of their lead.
      await expect(service.getMemberSnapshot('nikul', 'hanif')).rejects.toThrow();
      // But not downward: Hanif's own manager still sees him.
      expect((await service.getMemberSnapshot('abhi', 'hanif')).id).toBe('hanif');
    });

    // Reading sideways must never become writing sideways.
    it('still refuses a plain member every admin write', async () => {
      await usersRepo.create(user('mia', { role: 'member' }));
      await seedTeam({ name: 'Rope', memberIds: ['abhi', 'mia'] });
      for (const body of [
        { op: 'role-set', userId: 'mia', role: 'admin' },
        { op: 'user-remove', userId: 'mia' },
        { op: 'user-invite', email: 'x@y.com' },
        { op: 'roster-import', csv: 'email\nx@y.com\n' },
      ]) {
        await expect(service.adminOpForDevice(ctxFor('abhi'), body)).rejects.toThrow();
      }
    });
  });

  describe('presence — a green dot must mean working, not "app is open"', () => {
    const heartbeat = (seq: number, live: unknown) =>
      service.acceptSync(ctxFor('abhi'), {
        memberId: 'abhi',
        deviceId: 'abhi-device',
        seq,
        issuedAt: new Date().toISOString(),
        payloadType: 'heartbeat',
        body: live === undefined ? {} : { live },
        contentHash: 'unused-in-these-tests',
      });

    const liveNow = (over: Record<string, unknown> = {}) => ({
      project: 'ropeteam-api',
      sessionId: 's1',
      text: 'Working on seats',
      startTs: new Date().toISOString(),
      endTs: new Date().toISOString(),
      ...over,
    });

    it('a heartbeat carrying a live sitting reads active', async () => {
      await heartbeat(1, liveNow());
      const snap = await service.getMemberSnapshot('abhi', 'abhi');
      expect(snap.status).toBe('active');
    });

    it('a heartbeat with NO live sitting is idle, however recently it synced', async () => {
      // The bug: lastActivity is stamped on every payload, so an app left open
      // all weekend read as 'active' forever and the card printed "Working...".
      await heartbeat(1, null);
      const snap = await service.getMemberSnapshot('abhi', 'abhi');
      expect(snap.status).toBe('idle');
    });

    it('drops a live sitting that ended longer ago than the active window', async () => {
      // A laptop closed mid-sitting stops heartbeating, so the last block it
      // sent would otherwise stick forever and read as current work.
      const old = new Date(Date.now() - 60 * 60_000).toISOString();
      await heartbeat(1, liveNow({ startTs: old, endTs: old }));
      const snap = await service.getMemberSnapshot('abhi', 'abhi');
      expect(snap.live).toBeNull();
      expect(snap.status).toBe('idle');
    });

    it('clears the stale sitting on the team read too', async () => {
      const old = new Date(Date.now() - 60 * 60_000).toISOString();
      await heartbeat(1, liveNow({ startTs: old, endTs: old }));
      const team = await service.getTeamSnapshotForDevice(ctxFor('edo', 'admin'));
      expect(team.team['abhi'].live).toBeNull();
      expect(team.team['abhi'].status).toBe('idle');
    });
  });

  describe('excluded projects survive the project-name fix', () => {
    const asAdmin = <T>(fn: () => Promise<T>) =>
      runInOrg({ orgId: TEST_ORG, userId: 'edo', role: 'admin' }, fn);

    const sendSession = (seq: number, project: string) =>
      service.acceptSync(ctxFor('abhi'), {
        memberId: 'abhi',
        deviceId: 'abhi-device',
        seq,
        issuedAt: new Date().toISOString(),
        payloadType: 'session_summaries',
        body: {
          sessions: [
            {
              sessionId: 'x1',
              title: 'x',
              project,
              startedAt: new Date().toISOString(),
              endedAt: new Date().toISOString(),
              tokens: { total: 1 },
              costUsd: 0.01,
            },
          ],
        },
        contentHash: 'unused-in-these-tests',
      });

    it('an exclusion recorded as "api" still hides "ropeteam-api" after the rename', async () => {
      // Older desktops sent only the last hyphen token. A member who purged
      // "api" must not see that work reappear when their app starts sending
      // the full name.
      await service.getMemberSnapshot('abhi', 'abhi');
      await asAdmin(() => service.purgeMemberData('edo', { memberId: 'abhi', project: 'api' }));
      await sendSession(1, 'ropeteam-api');
      const snap = await service.getMemberSnapshot('abhi', 'abhi');
      expect(snap.sessions).toEqual([]);
    });

    it('does not hide an unrelated project that merely shares a word', async () => {
      await service.getMemberSnapshot('abhi', 'abhi');
      await asAdmin(() => service.purgeMemberData('edo', { memberId: 'abhi', project: 'api' }));
      await sendSession(1, 'apiary');
      const snap = await service.getMemberSnapshot('abhi', 'abhi');
      expect(snap.sessions.map((s) => s.project)).toEqual(['apiary']);
    });
  });

  describe('uncommitted change SHAPE — counts ingest, content cannot', () => {
    const sendShape = (seq: number, uncommitted: unknown) =>
      service.acceptSync(ctxFor('abhi'), {
        memberId: 'abhi',
        deviceId: 'abhi-device',
        seq,
        issuedAt: new Date().toISOString(),
        payloadType: 'session_summaries',
        body: {
          sessions: [
            {
              sessionId: 'shape-1',
              title: 'work',
              project: 'ropeteam',
              startedAt: new Date().toISOString(),
              endedAt: new Date().toISOString(),
              costUsd: 0.5,
              uncommitted,
            },
          ],
        },
        contentHash: 'unused-in-these-tests',
      });

    const readBack = async () => {
      const snap = await service.getMemberSnapshot('abhi', 'abhi');
      return snap.sessions.find((x) => x.sessionId === 'shape-1')?.uncommitted;
    };

    it('accepts well-formed counts and recomputes the totals itself', async () => {
      await sendShape(700, {
        files: [
          { path: 'src/a.ts', added: 40, removed: 2 },
          { path: 'src/b.ts', added: 1, removed: 1, binary: true },
        ],
        added: 999,
        removed: 999,
        untracked: 3,
        at: '2026-08-18T10:00:00.000Z',
      });
      const u = await readBack();
      expect(u?.files).toHaveLength(2);
      // Totals are DERIVED, never trusted: a client cannot claim a size its own
      // rows do not add up to.
      expect(u?.added).toBe(41);
      expect(u?.removed).toBe(3);
      expect(u?.untracked).toBe(3);
    });

    it('drops absolute and traversing paths rather than trimming them', async () => {
      await sendShape(701, {
        files: [
          { path: '/Users/someone/secret/a.ts', added: 5, removed: 0 },
          { path: '../../etc/passwd', added: 5, removed: 0 },
          { path: 'src/ok.ts', added: 2, removed: 0 },
        ],
        untracked: 0,
      });
      const u = await readBack();
      expect(u?.files.map((f) => f.path)).toEqual(['src/ok.ts']);
      expect(JSON.stringify(u)).not.toContain('/Users/');
      expect(JSON.stringify(u)).not.toContain('etc/passwd');
    });

    it('keeps only the fields it understands — a smuggled diff never lands', async () => {
      await sendShape(702, {
        files: [
          {
            path: 'src/a.ts',
            added: 1,
            removed: 0,
            // Everything a client might try to attach alongside the counts.
            patch: '@@ -1 +1 @@\n-const a = 1;\n+const a = 2;',
            content: 'AWS_SECRET_ACCESS_KEY=hunter2',
            hunks: [{ text: 'const secret = 1;' }],
          },
        ],
        untracked: 0,
        patch: 'diff --git a/x b/x',
      });
      const u = await readBack();
      const blob = JSON.stringify(u);
      for (const leak of ['@@ -', 'AWS_SECRET', 'const secret', 'diff --git', 'hunter2']) {
        expect(blob).not.toContain(leak);
      }
      expect(Object.keys(u!.files[0]).sort()).toEqual(['added', 'path', 'removed']);
    });

    it('bounds hostile numbers instead of storing them', async () => {
      await sendShape(703, {
        files: [
          { path: 'a.ts', added: -5, removed: Number.MAX_SAFE_INTEGER },
          { path: 'b.ts', added: 1.9, removed: NaN },
        ],
        untracked: -1,
      });
      const u = await readBack();
      expect(u!.files[0].added).toBe(0);
      expect(u!.files[0].removed).toBeLessThanOrEqual(1_000_000);
      expect(u!.files[1].added).toBe(1);
      expect(u!.files[1].removed).toBe(0);
      expect(u!.untracked).toBe(0);
    });

    it('an absent or empty shape stays absent', async () => {
      await sendShape(704, undefined);
      expect(await readBack()).toBeUndefined();
      await sendShape(705, { files: [], untracked: 0 });
      expect(await readBack()).toBeUndefined();
      await sendShape(706, 'not an object');
      expect(await readBack()).toBeUndefined();
    });

    it('caps how many files one session may describe', async () => {
      await sendShape(707, {
        files: Array.from({ length: 200 }, (_, i) => ({ path: `f${i}.ts`, added: 1, removed: 0 })),
        untracked: 0,
      });
      const u = await readBack();
      expect(u!.files.length).toBeLessThanOrEqual(25);
    });
  });

  describe('member project→org exclusions ride the sync', () => {
    const send = (seq: number, sessions: Record<string, unknown>[], extra = {}) =>
      service.acceptSync(ctxFor('abhi'), {
        memberId: 'abhi',
        deviceId: 'abhi-device',
        seq,
        issuedAt: new Date().toISOString(),
        payloadType: 'session_summaries',
        body: { sessions, ...extra },
        contentHash: 'unused-in-these-tests',
      });

    const sess = (sessionId: string, project: string) => ({
      sessionId,
      title: 'x',
      project,
      startedAt: new Date(Date.now() - 3600e3).toISOString(),
      endedAt: new Date().toISOString(),
      tokens: { total: 1 },
      costUsd: 0.01,
    });

    it('an excluded project is refused at ingest and pruned from the store', async () => {
      await send(1, [sess('s1', 'comex-api'), sess('s2', 'ropeteam-api')]);
      // The member assigns comex-api to another org: the exclusion arrives
      // with the next batch and takes the already-stored session with it.
      await send(2, [], { excludeProjects: ['comex-api'] });
      const snap = await service.getMemberSnapshot('abhi', 'abhi');
      expect(snap.sessions.map((s) => s.project)).toEqual(['ropeteam-api']);
      // A resend from an old build or a second device cannot resurrect it.
      await send(3, [sess('s1', 'comex-api')], { excludeProjects: ['comex-api'] });
      const again = await service.getMemberSnapshot('abhi', 'abhi');
      expect(again.sessions.map((s) => s.project)).toEqual(['ropeteam-api']);
    });

    it('reverting the assignment clears the exclusion — replace, not union', async () => {
      await send(1, [], { excludeProjects: ['comex-api'] });
      await send(2, [sess('s1', 'comex-api')], { excludeProjects: [] });
      const snap = await service.getMemberSnapshot('abhi', 'abhi');
      expect(snap.sessions.map((s) => s.project)).toEqual(['comex-api']);
    });

    it('a member exclusion replace never erases an admin purge', async () => {
      await service.getMemberSnapshot('abhi', 'abhi');
      await runInOrg({ orgId: TEST_ORG, userId: 'edo', role: 'admin' }, () =>
        service.purgeMemberData('edo', { memberId: 'abhi', project: 'purged-by-admin' }),
      );
      await send(1, [sess('s1', 'purged-by-admin')], { excludeProjects: [] });
      const snap = await service.getMemberSnapshot('abhi', 'abhi');
      expect(snap.sessions).toEqual([]);
    });

    it('non-strings are dropped and names are normalized before matching', async () => {
      await send(1, [sess('s1', 'Comex-API')], {
        excludeProjects: [42, null, '   ', 'COMEX-API'],
      });
      const snap = await service.getMemberSnapshot('abhi', 'abhi');
      expect(snap.sessions).toEqual([]);
    });
  });

  describe('the project entity at ingest', () => {
    const send = (seq: number, sessions: Record<string, unknown>[], extra = {}) =>
      service.acceptSync(ctxFor('abhi'), {
        memberId: 'abhi',
        deviceId: 'abhi-device',
        seq,
        issuedAt: new Date().toISOString(),
        payloadType: 'session_summaries',
        body: { sessions, ...extra },
        contentHash: 'unused-in-these-tests',
      });

    const sess = (sessionId: string, project: string) => ({
      sessionId,
      title: 'x',
      project,
      startedAt: new Date(Date.now() - 3600e3).toISOString(),
      endedAt: new Date().toISOString(),
      tokens: { total: 1 },
      costUsd: 0.01,
    });

    it('sessions rewrite to the canonical name and one doc folds the drift', async () => {
      // The drift shape: an old clone name, then the manifest name. Every
      // read surface must see ONE string, or the Climb's exact-string join
      // and the digest's project rollup split the repo in two.
      await send(1, [sess('s1', 'checkout')]);
      await send(2, [sess('s2', 'acme-checkout')]);
      const snap = await service.getMemberSnapshot('abhi', 'abhi');
      expect(new Set(snap.sessions.map((s) => s.project))).toEqual(new Set(['acme-checkout']));
      const projects = await runInOrg({ orgId: TEST_ORG, userId: 'abhi', role: 'member' }, () =>
        repo.listProjects(),
      );
      expect(projects).toHaveLength(1);
      expect(projects[0].name).toBe('acme-checkout');
      expect(projects[0].aliases).toContain('checkout');
      expect(projects[0].members.map((m) => m.memberId)).toEqual(['abhi']);
    });

    it('an excluded project never reaches the registry', async () => {
      // A purged name mutating the org-wide registry could rename a shared
      // project to the purged name — exclusion filters before absorption.
      await service.getMemberSnapshot('abhi', 'abhi');
      await runInOrg({ orgId: TEST_ORG, userId: 'edo', role: 'admin' }, () =>
        service.purgeMemberData('edo', { memberId: 'abhi', project: 'client-secret-work' }),
      );
      await send(1, [sess('s1', 'client-secret-work')]);
      const projects = await runInOrg({ orgId: TEST_ORG, userId: 'abhi', role: 'member' }, () =>
        repo.listProjects(),
      );
      expect(projects).toEqual([]);
    });

    it('a project purge prunes the roster immediately', async () => {
      await send(1, [sess('s1', 'acme-checkout')]);
      await runInOrg({ orgId: TEST_ORG, userId: 'edo', role: 'admin' }, () =>
        service.purgeMemberData('edo', { memberId: 'abhi', project: 'acme-checkout' }),
      );
      const projects = await runInOrg({ orgId: TEST_ORG, userId: 'abhi', role: 'member' }, () =>
        repo.listProjects(),
      );
      expect(projects[0].members).toEqual([]);
    });

    it('a retracted session leaves the roster too', async () => {
      await send(1, [sess('s1', 'ropeteam-api')]);
      await send(2, [], { forgetSessionIds: ['s1'] });
      const projects = await runInOrg({ orgId: TEST_ORG, userId: 'abhi', role: 'member' }, () =>
        repo.listProjects(),
      );
      expect(projects[0].members).toEqual([]);
    });
  });

  describe('project rooms — the Work tab data and the work ping', () => {
    const send = (seq: number, sessions: Record<string, unknown>[]) =>
      service.acceptSync(ctxFor('abhi'), {
        memberId: 'abhi',
        deviceId: 'abhi-device',
        seq,
        issuedAt: new Date().toISOString(),
        payloadType: 'session_summaries',
        body: { sessions },
        contentHash: 'unused-in-these-tests',
      });

    const sess = (sessionId: string, project: string) => ({
      sessionId,
      title: `work in ${project}`,
      project,
      startedAt: new Date(Date.now() - 3600e3).toISOString(),
      endedAt: new Date().toISOString(),
      tokens: { total: 5 },
      costUsd: 1.25,
      committed: true,
    });

    it('serves visible members only, with no money anywhere on a card', async () => {
      await send(1, [sess('s1', 'acme-checkout')]);
      const mine = await runInOrg({ orgId: TEST_ORG, userId: 'abhi', role: 'member' }, () =>
        service.getProjectWork('abhi', 'acme-checkout'),
      );
      expect(mine.items).toHaveLength(1);
      expect(mine.items[0].ownerId).toBe('abhi');
      expect(mine.items[0].session.title).toBe('work in acme-checkout');
      const json = JSON.stringify(mine);
      expect(json).not.toContain('costUsd');
      expect(json).not.toContain('tokens');
      // A stranger sharing no team sees an empty room, not someone's work.
      await usersRepo.create(user('zed'));
      const theirs = await runInOrg({ orgId: TEST_ORG, userId: 'zed', role: 'member' }, () =>
        service.getProjectWork('zed', 'acme-checkout'),
      );
      expect(theirs.items).toHaveLength(0);
    });

    it('ingest pings the project room — keys only, never turns', async () => {
      const pings: unknown[] = [];
      domainEvents.on('ropeteam.work-arrived', (e) => pings.push(e));
      await send(1, [sess('s1', 'acme-checkout')]);
      expect(pings).toHaveLength(1);
      expect(pings[0]).toMatchObject({ projectKeys: ['acme-checkout'] });
      // No member id, no card text: the room door is not the visibility
      // door, so the frame may carry nothing a hidden person is named by.
      expect(JSON.stringify(pings[0])).not.toContain('abhi');
      expect(JSON.stringify(pings[0])).not.toContain('work in');
    });

    it('a session that never survives the merge pings nothing', async () => {
      const pings: unknown[] = [];
      domainEvents.on('ropeteam.work-arrived', (e) => pings.push(e));
      await service.acceptSync(ctxFor('abhi'), {
        memberId: 'abhi',
        deviceId: 'abhi-device',
        seq: 1,
        issuedAt: new Date().toISOString(),
        payloadType: 'session_summaries',
        body: { sessions: [sess('gone', 'acme-checkout')], forgetSessionIds: ['gone'] },
        contentHash: 'unused-in-these-tests',
      });
      expect(pings).toHaveLength(0);
    });

    it('two people in the same files raise a collision — ids only, no titles', async () => {
      orgKnobs = { workDetail: true };
      try {
        await usersRepo.create(user('bea'));
        const found: unknown[] = [];
        domainEvents.on('ropeteam.collision-detected', (e) => found.push(e));
        const withFiles = (sessionId: string) => ({
          ...sess(sessionId, 'acme-checkout'),
          files: { edited: ['src/auth/login.ts', 'src/auth/guard.ts'], read: [] },
        });
        await service.acceptSync(ctxFor('bea'), {
          memberId: 'bea',
          deviceId: 'bea-device',
          seq: 1,
          issuedAt: new Date().toISOString(),
          payloadType: 'session_summaries',
          body: { sessions: [withFiles('b1')] },
          contentHash: 'unused-in-these-tests',
        });
        // One person editing alone is the normal shape of work.
        expect(found).toHaveLength(0);
        await send(1, [withFiles('s1')]);
        expect(found).toHaveLength(1);
        expect(found[0]).toMatchObject({
          projectKey: 'acme-checkout',
          pairs: [{ a: 'abhi', b: 'bea' }],
        });
        expect(JSON.stringify(found[0])).not.toContain('work in');
      } finally {
        orgKnobs = {};
      }
    });

    it('a recent blocker is re-offered with one stable identity every sync', async () => {
      // Emitted once would need a freshness key, and any key disagrees with
      // the check-in merge in some ordering — so the ingest re-offers and the
      // chat side's persisted day+text claim is the single dedupe. What must
      // hold HERE: the resent event is byte-identical, so that claim matches.
      const raised: Record<string, unknown>[] = [];
      domainEvents.on('ropeteam.blocker-raised', (e) => raised.push(e));
      await send(1, [sess('s1', 'acme-checkout')]);
      const checkin = {
        ts: new Date().toISOString(),
        type: 'blocker',
        text: 'stuck on the proxy config',
      };
      const sendCheckins = (seq: number) =>
        service.acceptSync(ctxFor('abhi'), {
          memberId: 'abhi',
          deviceId: 'abhi-device',
          seq,
          issuedAt: new Date().toISOString(),
          payloadType: 'checkins',
          body: { checkins: [checkin] },
          contentHash: 'unused-in-these-tests',
        });
      await sendCheckins(2);
      expect(raised).toHaveLength(1);
      expect(raised[0]).toMatchObject({
        memberId: 'abhi',
        projectKey: 'acme-checkout',
        text: 'stuck on the proxy config',
      });
      // The desktop resends its whole check-in history every tick.
      await sendCheckins(3);
      expect(raised).toHaveLength(2);
      expect(raised[1]).toEqual(raised[0]);
    });

    it('the mention context never carries a hidden member, even for staff', async () => {
      // The answer lands in a shared channel — hideFromPeers must hold there
      // whatever the asker's own read scope says.
      await usersRepo.create(user('hid', { hideFromPeers: true }));
      await service.acceptSync(ctxFor('hid'), {
        memberId: 'hid',
        deviceId: 'hid-device',
        seq: 1,
        issuedAt: new Date().toISOString(),
        payloadType: 'session_summaries',
        body: { sessions: [sess('h1', 'secret-ops')] },
        contentHash: 'unused-in-these-tests',
      });
      await send(1, [sess('s1', 'acme-checkout')]);
      const ctx = await runInOrg({ orgId: TEST_ORG, userId: 'abhi', role: 'admin' }, () =>
        service.buildMentionContext('abhi', 'admin'),
      );
      const joined = ctx.lines.join('\n');
      expect(joined).toContain('work in acme-checkout');
      expect(joined).not.toContain('hid');
      expect(joined).not.toContain('secret-ops');
    });
  });

  describe('tier 1½ file sets at ingest', () => {
    afterEach(() => {
      orgKnobs = {};
    });

    const sendFiles = (seq: number, files: unknown, committed?: unknown) =>
      service.acceptSync(ctxFor('abhi'), {
        memberId: 'abhi',
        deviceId: 'abhi-device',
        seq,
        issuedAt: new Date().toISOString(),
        payloadType: 'session_summaries',
        body: {
          sessions: [
            {
              sessionId: 'wd1',
              title: 'x',
              project: 'acme-checkout',
              startedAt: new Date(Date.now() - 3600e3).toISOString(),
              endedAt: new Date().toISOString(),
              tokens: { total: 1 },
              costUsd: 0.01,
              files,
              committed,
            },
          ],
        },
        contentHash: 'unused-in-these-tests',
      });

    const stored = () => repo.getSnapshot('abhi');

    it('drops file sets unless the org turned workDetail on', async () => {
      await sendFiles(1, { edited: ['src/a.ts'], read: [] });
      expect((await stored())?.sessions[0].files).toBeUndefined();
    });

    it('stores them when the org opted in — absolute paths cut to basenames', async () => {
      // The client already reduced; a hostile or buggy one must still not
      // ship directory layout — POSIX or Windows.
      orgKnobs = { workDetail: true };
      await sendFiles(1, {
        edited: ['src/a.ts', '/Users/x/secret/layout.ts', '../up.ts', 'C:\\Users\\x\\win.ts'],
        read: ['src/b.ts', 'C:/Users/x/drive.ts'],
      });
      expect((await stored())?.sessions[0].files).toEqual({
        edited: ['src/a.ts', 'layout.ts', 'up.ts', 'win.ts'],
        read: ['src/b.ts', 'drive.ts'],
      });
    });

    it('turning the knob off strips what earlier batches stored', async () => {
      orgKnobs = { workDetail: true };
      await sendFiles(1, { edited: ['src/a.ts'], read: [] });
      orgKnobs = {};
      await sendFiles(2, undefined);
      expect((await stored())?.sessions[0].files).toBeUndefined();
    });

    it('file sets never leave through the snapshot read doors', async () => {
      // They are digest evidence; no client surface renders them, so the
      // member and team reads strip them whatever is stored.
      orgKnobs = { workDetail: true };
      await sendFiles(1, { edited: ['src/a.ts'], read: [] });
      expect((await stored())?.sessions[0].files).toBeDefined();
      const member = await service.getMemberSnapshot('abhi', 'abhi');
      expect(member.sessions[0].files).toBeUndefined();
      const team = await service.getTeamSnapshotForDevice(ctxFor('edo', 'admin'));
      expect(team.team['abhi'].sessions[0].files).toBeUndefined();
    });

    it('committed is a bare boolean fact, never trusted as anything else', async () => {
      await sendFiles(1, undefined, 'yes');
      expect((await stored())?.sessions[0].committed).toBeUndefined();
      await sendFiles(2, undefined, true);
      expect((await stored())?.sessions[0].committed).toBe(true);
    });
  });

  describe('tier 2 — transcripts, end to end', () => {
    const KEY = Buffer.alloc(32, 9).toString('base64');
    const CONSENT = '2026-08-01T00:00:00.000Z';
    const SID = 'tsess-1';

    beforeEach(async () => {
      process.env.ROPETEAM_TRANSCRIPT_MASTER_KEY = KEY;
      orgKnobs = { transcriptSync: true };
      await repo.saveDevice(device('abhi'));
    });
    afterEach(() => {
      delete process.env.ROPETEAM_TRANSCRIPT_MASTER_KEY;
      orgKnobs = {};
    });

    const summaries = (seq: number, sessions: Record<string, unknown>[]) =>
      service.acceptSync(ctxFor('abhi'), {
        memberId: 'abhi',
        deviceId: 'abhi-device',
        seq,
        issuedAt: new Date().toISOString(),
        payloadType: 'session_summaries',
        body: { sessions },
        contentHash: 'unused-in-these-tests',
      });

    const sess = (sessionId: string, startedAt: string) => ({
      sessionId,
      title: 'x',
      project: 'acme-checkout',
      startedAt,
      endedAt: new Date().toISOString(),
      tokens: { total: 1 },
      costUsd: 0.01,
    });

    const turn = (uuid: string, text: string, role = 'user') => ({
      uuid,
      ts: '2026-08-12T09:00:00.000Z',
      role,
      text,
    });

    const pushTurns = (seq: number, turns: unknown[], over: Record<string, unknown> = {}) =>
      service.acceptSync(ctxFor('abhi'), {
        memberId: 'abhi',
        deviceId: 'abhi-device',
        seq,
        issuedAt: new Date().toISOString(),
        payloadType: 'session_transcripts',
        body: {
          consentAt: CONSENT,
          sessions: [{ sessionId: SID, startedAt: '2026-08-10T00:00:00.000Z', turns, ...over }],
        },
        contentHash: 'unused-in-these-tests',
      });

    const started = '2026-08-10T00:00:00.000Z';

    it('stores turns encrypted, dedupes replays, and the read door decrypts', async () => {
      await summaries(1, [sess(SID, started)]);
      await pushTurns(2, [
        turn('u1', 'fix the login flow'),
        turn('a1', 'done, see the diff', 'assistant'),
      ]);
      const chunks = await repo.listTranscriptChunks(SID);
      expect(chunks).toHaveLength(1);
      expect(JSON.stringify(chunks)).not.toContain('login flow');
      await pushTurns(3, [turn('u1', 'fix the login flow'), turn('u2', 'now the logout side')]);
      const read = await runInOrg({ orgId: TEST_ORG, userId: 'edo', role: 'admin' }, () =>
        service.getSessionTranscript('edo', 'abhi', SID),
      );
      expect(read.turns.map((t) => t.uuid)).toEqual(['u1', 'a1', 'u2']);
      expect(read.turns[0].text).toBe('fix the login flow');
    });

    it('the second pass strips what a client missed', async () => {
      await summaries(1, [sess(SID, started)]);
      await pushTurns(2, [turn('u1', 'the key is sk-ant-api03-abcdefghij123456 for now')]);
      const read = await runInOrg({ orgId: TEST_ORG, userId: 'abhi', role: 'member' }, () =>
        service.getSessionTranscript('abhi', 'abhi', SID),
      );
      expect(read.turns[0].text).toContain('[redacted]');
      expect(read.turns[0].text).not.toContain('sk-ant-api03');
    });

    it('nothing stores without the org knob, consent, or a snapshot session', async () => {
      await summaries(1, [sess(SID, started)]);
      orgKnobs = {};
      const dropped = await pushTurns(2, [turn('u1', 'x')]);
      // The receipt names nothing, so the client keeps its cursor and the
      // turns resend once the org turns the knob on.
      expect(dropped.transcriptSessions).toEqual([]);
      expect(await repo.listTranscriptChunks(SID)).toHaveLength(0);
      orgKnobs = { transcriptSync: true };
      await service.acceptSync(ctxFor('abhi'), {
        memberId: 'abhi',
        deviceId: 'abhi-device',
        seq: 3,
        issuedAt: new Date().toISOString(),
        payloadType: 'session_transcripts',
        body: { sessions: [{ sessionId: SID, turns: [turn('u1', 'x')] }] },
        contentHash: 'unused-in-these-tests',
      });
      expect(await repo.listTranscriptChunks(SID)).toHaveLength(0);
      const refused = await pushTurns(4, [turn('u1', 'x')], { sessionId: 'never-synced' });
      // Per-session refusals COUNT as stored — a private or excluded session
      // must never wedge the client's cursor into resending forever.
      expect(refused.transcriptSessions).toContain('never-synced');
      expect(await repo.listTranscriptChunks('never-synced')).toHaveLength(0);
    });

    it('history stores retroactively — a session started before consent still lands', async () => {
      // Ruled by Edo: consent is on by default and conversations reach back
      // to the org's history floor, which the snapshot gate already enforces
      // — there is no per-member started-after date anymore.
      await summaries(1, [sess('old-sess', '2026-07-20T00:00:00.000Z')]);
      await service.acceptSync(ctxFor('abhi'), {
        memberId: 'abhi',
        deviceId: 'abhi-device',
        seq: 2,
        issuedAt: new Date().toISOString(),
        payloadType: 'session_transcripts',
        body: {
          consentAt: CONSENT,
          sessions: [
            {
              sessionId: 'old-sess',
              startedAt: '2026-07-20T00:00:00.000Z',
              turns: [turn('u1', 'x')],
            },
          ],
        },
        contentHash: 'unused-in-these-tests',
      });
      expect(await repo.listTranscriptChunks('old-sess')).toHaveLength(1);
    });

    it('unconfigured encryption stores nothing rather than plaintext', async () => {
      delete process.env.ROPETEAM_TRANSCRIPT_MASTER_KEY;
      await summaries(1, [sess(SID, started)]);
      await pushTurns(2, [turn('u1', 'x')]);
      expect(await repo.listTranscriptChunks(SID)).toHaveLength(0);
    });

    it('reads of someone else are logged and member-visible; self-reads are not', async () => {
      await summaries(1, [sess(SID, started)]);
      await pushTurns(2, [turn('u1', 'x')]);
      await runInOrg({ orgId: TEST_ORG, userId: 'abhi', role: 'member' }, () =>
        service.getSessionTranscript('abhi', 'abhi', SID),
      );
      await runInOrg({ orgId: TEST_ORG, userId: 'edo', role: 'admin' }, () =>
        service.getSessionTranscript('edo', 'abhi', SID),
      );
      const who = await service.getTranscriptViews('abhi');
      expect(who.views).toHaveLength(1);
      expect(who.views[0].viewerId).toBe('edo');
      expect(who.views[0].sessionId).toBe(SID);
      expect(who.views[0].kind).toBe('view');
    });

    it('unblock surfacings never appear in the who-viewed-me list', async () => {
      await repo.appendTranscriptAccess({
        id: 'unblock:2026-08-10T00:00:00.000Z:abhi:edo',
        memberId: 'abhi',
        viewerId: 'edo',
        sessionId: 'unblock-sess',
        at: '2026-08-10T00:00:00.000Z',
        kind: 'unblock',
      });
      const who = await service.getTranscriptViews('abhi');
      expect(who.views).toHaveLength(0);
    });

    it('prep grounding leaves one coarse row per member per window, not per run', async () => {
      await summaries(1, [sess(SID, started)]);
      await pushTurns(2, [turn('u1', 'fix the login flow'), turn('u2', 'now the logout side')]);
      const budget = { perSession: 800, total: 2400 };
      const ground = (windowFrom: string) =>
        runInOrg({ orgId: TEST_ORG, userId: 'edo', role: 'admin' }, () =>
          service.getVisibleTranscriptExcerpts('edo', 'abhi', [SID], budget, 'admin', windowFrom),
        );
      await ground('2026-08-10T00:00:00.000Z');
      await ground('2026-08-10T00:00:00.000Z');
      let who = await service.getTranscriptViews('abhi');
      expect(who.views).toHaveLength(1);
      expect(who.views[0].kind).toBe('prep');
      expect(who.views[0].viewerId).toBe('edo');
      expect(who.views[0].sessionId).toBe('');
      await ground('2026-08-17T00:00:00.000Z');
      who = await service.getTranscriptViews('abhi');
      expect(who.views.filter((v) => v.kind === 'prep')).toHaveLength(2);
    });

    it('a member grounding their own prep logs nothing', async () => {
      await summaries(1, [sess(SID, started)]);
      await pushTurns(2, [turn('u1', 'fix the login flow'), turn('u2', 'now the logout side')]);
      await runInOrg({ orgId: TEST_ORG, userId: 'abhi', role: 'member' }, () =>
        service.getVisibleTranscriptExcerpts(
          'abhi',
          'abhi',
          [SID],
          { perSession: 800, total: 2400 },
          'member',
          '2026-08-10T00:00:00.000Z',
        ),
      );
      const who = await service.getTranscriptViews('abhi');
      expect(who.views).toHaveLength(0);
    });

    it('the excerpt door floors on its own — a below-floor session yields no excerpt even when its id is passed in', async () => {
      const belowFloor = {
        sessionId: 'pf-sess',
        title: 'x',
        project: 'acme-checkout',
        startedAt: '2026-07-18T00:00:00.000Z',
        endedAt: '2026-07-18T00:00:00.000Z',
        tokens: { total: 1 },
        costUsd: 0.01,
      };
      await summaries(1, [belowFloor]);
      await pushTurns(2, [turn('u1', 'fix the login flow')], { sessionId: 'pf-sess' });
      expect(await repo.listTranscriptChunks('pf-sess')).toHaveLength(1);

      // An admin moves the floor past the session. The excerpt door no longer
      // trusts the caller's id list — it re-clips to the floor itself, so prep
      // evidence cannot ground on a conversation the read door would refuse.
      process.env.ROPETEAM_HISTORY_FROM = '2026-07-23';
      try {
        const excerpts = await runInOrg({ orgId: TEST_ORG, userId: 'edo', role: 'admin' }, () =>
          service.getVisibleTranscriptExcerpts(
            'edo',
            'abhi',
            ['pf-sess'],
            { perSession: 800, total: 2400 },
            'admin',
            '2026-07-23T00:00:00.000Z',
          ),
        );
        expect(excerpts.size).toBe(0);
        await expect(
          runInOrg({ orgId: TEST_ORG, userId: 'edo', role: 'admin' }, () =>
            service.getSessionTranscript('edo', 'abhi', 'pf-sess'),
          ),
        ).rejects.toThrow(/No conversation/);
      } finally {
        delete process.env.ROPETEAM_HISTORY_FROM;
      }
    });

    it('retraction deletes the conversation with the session', async () => {
      await summaries(1, [sess(SID, started)]);
      await pushTurns(2, [turn('u1', 'x')]);
      expect(await repo.listTranscriptChunks(SID)).toHaveLength(1);
      await summaries(3, []);
      expect(await repo.listTranscriptChunks(SID)).toHaveLength(1);
      await service.acceptSync(ctxFor('abhi'), {
        memberId: 'abhi',
        deviceId: 'abhi-device',
        seq: 4,
        issuedAt: new Date().toISOString(),
        payloadType: 'session_summaries',
        body: { sessions: [], forgetSessionIds: [SID] },
        contentHash: 'unused-in-these-tests',
      });
      expect(await repo.listTranscriptChunks(SID)).toHaveLength(0);
      await expect(
        runInOrg({ orgId: TEST_ORG, userId: 'edo', role: 'admin' }, () =>
          service.getSessionTranscript('edo', 'abhi', SID),
        ),
      ).rejects.toThrow(/No conversation/);
    });

    it('the org turning the knob off closes the read door', async () => {
      await summaries(1, [sess(SID, started)]);
      await pushTurns(2, [turn('u1', 'x')]);
      orgKnobs = {};
      await expect(
        runInOrg({ orgId: TEST_ORG, userId: 'edo', role: 'admin' }, () =>
          service.getSessionTranscript('edo', 'abhi', SID),
        ),
      ).rejects.toThrow(/off for this organization/);
    });
  });

  describe('getTeamsForDevice — the Team tab switcher, per role', () => {
    it('admin on NO team still gets every team (they administer all of them)', async () => {
      await makeAbhiATeamManager(); // creates team "Platform"; edo is not a member
      const { teams } = await service.getTeamsForDevice(ctxFor('edo', 'admin'));
      expect(teams.map((t) => t.name)).toEqual(['Platform']);
    });

    it('a non-admin gets ALL assigned teams, stamped with their per-team role', async () => {
      await makeAbhiATeamManager(); // abhi manages Platform
      // abhi is also a plain MEMBER of a second team — it appears too, but
      // marked myRole 'member' (the client shows only his own card there).
      await usersRepo.create(user('mia', { role: 'member' }));
      const beta = await seedTeam({ name: 'Beta', memberIds: ['abhi', 'mia'] });
      await teamsService.setMemberRole('edo', beta.id, 'mia', 'manager');
      const { teams } = await service.getTeamsForDevice(ctxFor('abhi'));
      const byName = Object.fromEntries(teams.map((t) => [t.name, t.myRole]));
      expect(byName).toEqual({ Platform: 'manager', Beta: 'member' });
    });

    it('a plain member with one team can switch to it (and sees myRole member)', async () => {
      await makeAbhiATeamManager();
      await usersRepo.create(user('mia', { role: 'member' }));
      await seedTeam({ name: 'Beta', memberIds: ['mia'] });
      const { teams } = await service.getTeamsForDevice(ctxFor('mia'));
      expect(teams.map((t) => [t.name, t.myRole])).toEqual([['Beta', 'member']]);
    });
  });

  describe('team-wide history floor at ingest', () => {
    // The desktop clips its own trails to sync.historyFrom, but sends session
    // summaries and check-ins from full local history — so the floor has to hold
    // here as well, and it has to apply to what's already stored: an admin who
    // moves the date forward expects the older activity to go, without waiting
    // on a new desktop build reaching every member.
    const FLOOR = '2026-07-23';

    const sendSessions = (seq: number, sessions: unknown[]) =>
      service.acceptSync(ctxFor('abhi'), {
        memberId: 'abhi',
        deviceId: 'abhi-device',
        seq,
        issuedAt: new Date().toISOString(),
        payloadType: 'session_summaries',
        body: { sessions },
        contentHash: 'unused-in-these-tests',
      });

    const session = (id: string, startedAt: string) => ({
      sessionId: id,
      title: id,
      project: 'wordambush',
      startedAt,
      endedAt: startedAt,
      tokens: { total: 10 },
      costUsd: 0.1,
    });

    afterEach(() => {
      delete process.env.ROPETEAM_HISTORY_FROM;
    });

    it('drops incoming sessions older than the floor and keeps the rest', async () => {
      process.env.ROPETEAM_HISTORY_FROM = FLOOR;
      await sendSessions(1, [
        session('old', '2026-07-19T10:00:00.000Z'),
        session('kept', '2026-07-24T10:00:00.000Z'),
      ]);
      const snap = await service.getMemberSnapshot('abhi', 'abhi');
      expect(snap.sessions.map((s) => s.sessionId)).toEqual(['kept']);
    });

    it('prunes already-stored sessions when the floor moves forward', async () => {
      await sendSessions(1, [
        session('july19', '2026-07-19T10:00:00.000Z'),
        session('july24', '2026-07-24T10:00:00.000Z'),
      ]);
      expect((await service.getMemberSnapshot('abhi', 'abhi')).sessions).toHaveLength(2);

      // An admin moves the date; the member's next sync carries the same list.
      process.env.ROPETEAM_HISTORY_FROM = FLOOR;
      await sendSessions(2, [session('july24', '2026-07-24T10:00:00.000Z')]);
      const snap = await service.getMemberSnapshot('abhi', 'abhi');
      expect(snap.sessions.map((s) => s.sessionId)).toEqual(['july24']);
    });

    it('drops check-ins older than the floor', async () => {
      process.env.ROPETEAM_HISTORY_FROM = FLOOR;
      await service.acceptSync(ctxFor('abhi'), {
        memberId: 'abhi',
        deviceId: 'abhi-device',
        seq: 1,
        issuedAt: new Date().toISOString(),
        payloadType: 'checkins',
        body: {
          checkins: [
            { ts: '2026-07-18T09:00:00.000Z', type: 'doing', text: 'before the floor' },
            { ts: '2026-07-25T09:00:00.000Z', type: 'doing', text: 'after the floor' },
          ],
        },
        contentHash: 'unused-in-these-tests',
      });
      const snap = await service.getMemberSnapshot('abhi', 'abhi');
      expect(snap.checkins.map((c) => c.text)).toEqual(['after the floor']);
    });

    it('hides pre-floor sessions on read even when the device never syncs again', async () => {
      // The case that bit us in production: a member closes their laptop, so no
      // session_summaries payload ever arrives to trigger the ingest prune, and
      // their old activity sat on everyone's dashboard.
      await sendSessions(1, [
        session('stale', '2026-07-19T10:00:00.000Z'),
        session('fresh', '2026-07-24T10:00:00.000Z'),
      ]);
      process.env.ROPETEAM_HISTORY_FROM = FLOOR;
      const snap = await service.getMemberSnapshot('abhi', 'abhi');
      expect(snap.sessions.map((s) => s.sessionId)).toEqual(['fresh']);
    });

    it('keeps a local-midnight daily bucket that sits just below a UTC floor', async () => {
      // IST starts the day 05:30 ahead of UTC, so 23 July IST is stamped
      // 2026-07-22T18:30Z — before a UTC-midnight floor, despite holding only
      // post-floor work. Dropping it would delete day one for the whole team.
      const istDayOne = { t: '2026-07-22T18:30:00.000Z', tok: 1000, cost: 1, words: 10 };
      const genuinelyOld = { t: '2026-07-19T18:30:00.000Z', tok: 500, cost: 0.5, words: 5 };
      await service.acceptSync(ctxFor('abhi'), {
        memberId: 'abhi',
        deviceId: 'abhi-device',
        seq: 1,
        issuedAt: new Date().toISOString(),
        payloadType: 'heartbeat',
        body: { trail: [], trailFull: true, dailyTrail: [genuinelyOld, istDayOne] },
        contentHash: 'unused-in-these-tests',
      });
      process.env.ROPETEAM_HISTORY_FROM = FLOOR;
      const snap = await service.getMemberSnapshot('abhi', 'abhi');
      expect(snap.dailyTrail?.map((p) => p.t)).toEqual([istDayOne.t]);
    });

    it('keeps a long-running session whose recent activity is inside the window', async () => {
      // The bug this pins: Claude Code sessions routinely span weeks. Keying the
      // floor on the START date dropped a session opened in May that is still
      // being worked in today — taking every bit of its recent work with it, and
      // starving the report generator of the material it exists to summarise.
      process.env.ROPETEAM_HISTORY_FROM = FLOOR;
      await sendSessions(1, [
        {
          ...session('long-running', '2026-05-20T10:00:00.000Z'),
          endedAt: '2026-07-27T18:00:00.000Z',
        },
        {
          ...session('finished-before', '2026-05-20T10:00:00.000Z'),
          endedAt: '2026-05-21T10:00:00.000Z',
        },
      ]);
      const snap = await service.getMemberSnapshot('abhi', 'abhi');
      expect(snap.sessions.map((s) => s.sessionId)).toEqual(['long-running']);
    });

    it('keeps everything when no floor is configured', async () => {
      await sendSessions(1, [
        session('ancient', '2020-01-01T00:00:00.000Z'),
        session('recent', '2026-07-24T10:00:00.000Z'),
      ]);
      const snap = await service.getMemberSnapshot('abhi', 'abhi');
      expect(snap.sessions).toHaveLength(2);
    });
  });

  describe('build screenshots on sessions', () => {
    const sync = (seq: number, sessions: unknown[]) =>
      service.acceptSync(ctxFor('abhi'), {
        memberId: 'abhi',
        deviceId: 'abhi-device',
        seq,
        issuedAt: new Date().toISOString(),
        payloadType: 'session_summaries',
        body: { sessions },
        contentHash: 'unused-in-these-tests',
      });

    // A real (tiny) PNG — the ingest regex checks base64 shape, not pixels.
    const PNG =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

    const shotSession = (id: string, shot: unknown) => ({
      sessionId: id,
      title: id,
      project: 'wordambush',
      startedAt: '2026-07-24T10:00:00.000Z',
      endedAt: '2026-07-24T12:00:00.000Z',
      tokens: { total: 10 },
      costUsd: 0.1,
      shot,
    });

    it('keeps a valid shot and derives lastShot from the newest one', async () => {
      await sync(1, [
        shotSession('a', {
          ts: '2026-07-24T11:00:00.000Z',
          caption: 'Built via `npm run build`',
          dataUrl: PNG,
        }),
        shotSession('b', { ts: '2026-07-24T11:30:00.000Z', dataUrl: PNG }),
      ]);
      const snap = await service.getMemberSnapshot('abhi', 'abhi');
      expect(snap.sessions.find((s) => s.sessionId === 'a')?.shot?.caption).toBe(
        'Built via `npm run build`',
      );
      expect(snap.lastShot?.sessionId).toBe('b');
    });

    it('a raw caption from an old build keeps only the whitelisted phrase', async () => {
      // Old desktops embed the sub-task prompt and the raw command line in the
      // caption — ingest holds the line whatever the client sends.
      await sync(1, [
        shotSession('raw', {
          ts: '2026-07-24T11:00:00.000Z',
          caption: 'After: "rotate the AWS_SECRET=abc key" — built via `TOKEN=x npm run dev`',
          dataUrl: PNG,
        }),
      ]);
      const snap = await service.getMemberSnapshot('abhi', 'abhi');
      expect(snap.sessions[0]?.shot?.caption).toBe('Built via `npm run dev`');
      expect(JSON.stringify(snap)).not.toContain('AWS_SECRET');
    });

    it('drops a malformed or oversize shot but keeps the session', async () => {
      await sync(1, [
        shotSession('big', {
          ts: '2026-07-24T11:00:00.000Z',
          dataUrl: `data:image/png;base64,${'A'.repeat(230_000)}`,
        }),
        shotSession('text', {
          ts: '2026-07-24T11:00:00.000Z',
          dataUrl: 'data:text/html;base64,PGI+aGk8L2I+',
        }),
        shotSession('junk', { ts: 'not-a-date', dataUrl: PNG }),
      ]);
      const snap = await service.getMemberSnapshot('abhi', 'abhi');
      expect(snap.sessions).toHaveLength(3);
      expect(snap.sessions.every((s) => s.shot === undefined)).toBe(true);
      expect(snap.lastShot).toBeNull();
    });

    it('offloads to object storage and hands back a presigned url when R2 is configured', async () => {
      // A configured deploy stores a KEY, never the bytes — and the read path
      // swaps that key for a short-lived signed URL.
      const puts: string[] = [];
      const configured = {
        configured: true,
        key: (org: string, member: string, session: string, ts: string) =>
          `shots/${org}/${member}/${session}-${ts}.jpg`,
        put: async (key: string) => {
          puts.push(key);
          return key;
        },
        presign: async (key: string) => `https://signed.example/${key}?sig=abc`,
        remove: async (keys: string[]) => {
          removed.push(...keys);
        },
      } as unknown as ShotStorageService;
      const removed: string[] = [];
      const svc = new RopeteamService(
        repo,
        users,
        teamsService,
        new MailService({} as AppConfigService),
        { scheduleMemberSync: () => undefined } as unknown as NapsterKbSyncService,
        {} as unknown as NapsterClient,
        { ropeteam: { titlingApiKey: '', historyFrom: '' } } as unknown as AppConfigService,
        toolSessions,
        configured,
        invitesStub,
        orgsStub,
        orgsServiceStub,
        membershipsStub,
      );

      await svc.acceptSync(ctxFor('abhi'), {
        memberId: 'abhi',
        deviceId: 'abhi-device',
        seq: 1,
        issuedAt: new Date().toISOString(),
        payloadType: 'session_summaries',
        body: { sessions: [shotSession('a', { ts: '2026-07-24T11:00:00.000Z', dataUrl: PNG })] },
        contentHash: 'unused-in-these-tests',
      });

      expect(puts).toHaveLength(1);
      const snap = await svc.getMemberSnapshot('abhi', 'abhi');
      const shot = snap.sessions[0]?.shot;
      // The bytes are gone; a signed URL is what reaches the client.
      expect(shot?.dataUrl).toBeUndefined();
      expect(shot?.url).toContain('https://signed.example/');
      expect(snap.lastShot?.url).toContain('https://signed.example/');
    });

    it('deletes the object when its session leaves the snapshot', async () => {
      const removed: string[] = [];
      const configured = {
        configured: true,
        key: (o: string, m: string, ses: string, ts: string) => `shots/${o}/${m}/${ses}-${ts}.jpg`,
        put: async (key: string) => key,
        presign: async () => null,
        remove: async (keys: string[]) => {
          removed.push(...keys);
        },
      } as unknown as ShotStorageService;
      const svc = new RopeteamService(
        repo,
        users,
        teamsService,
        new MailService({} as AppConfigService),
        { scheduleMemberSync: () => undefined } as unknown as NapsterKbSyncService,
        {} as unknown as NapsterClient,
        { ropeteam: { titlingApiKey: '', historyFrom: '' } } as unknown as AppConfigService,
        toolSessions,
        configured,
        invitesStub,
        orgsStub,
        orgsServiceStub,
        membershipsStub,
      );
      const send = (seq: number, body: Record<string, unknown>) =>
        svc.acceptSync(ctxFor('abhi'), {
          memberId: 'abhi',
          deviceId: 'abhi-device',
          seq,
          issuedAt: new Date().toISOString(),
          payloadType: 'session_summaries',
          body,
          contentHash: 'unused-in-these-tests',
        });

      await send(1, {
        sessions: [shotSession('gone', { ts: '2026-07-24T11:00:00.000Z', dataUrl: PNG })],
      });
      // Retracting the session must take its object with it — the orphan case.
      await send(2, { sessions: [], forgetSessionIds: ['gone'] });
      expect(removed.some((k) => k.includes('gone'))).toBe(true);
    });

    it('preserves a stored shot when the next batch omits it', async () => {
      await sync(1, [shotSession('a', { ts: '2026-07-24T11:00:00.000Z', dataUrl: PNG })]);
      await sync(2, [shotSession('a', undefined)]);
      const snap = await service.getMemberSnapshot('abhi', 'abhi');
      expect(snap.sessions[0]?.shot?.dataUrl).toBe(PNG);
      expect(snap.lastShot?.sessionId).toBe('a');
    });
  });

  describe('retroactive privacy — forgetSessionIds', () => {
    // The desktop excludes a private session at source, but that only ever
    // covers what hasn't been sent yet: sessions merge by id and nothing pruned
    // them, so one marked private AFTER it synced stayed on the manager's
    // dashboard forever. The client names those ids (ids only, never content)
    // and ingest deletes them.
    const sync = (seq: number, body: Record<string, unknown>) =>
      service.acceptSync(ctxFor('abhi'), {
        memberId: 'abhi',
        deviceId: 'abhi-device',
        seq,
        issuedAt: new Date().toISOString(),
        payloadType: 'session_summaries',
        body,
        contentHash: 'unused-in-these-tests',
      });

    const session = (id: string) => ({
      sessionId: id,
      title: `${id} title`,
      project: 'wordambush',
      startedAt: '2026-07-24T10:00:00.000Z',
      endedAt: '2026-07-24T12:00:00.000Z',
      tokens: { total: 10 },
      costUsd: 0.1,
    });

    const report = (windowFrom: string, sessionIds: string[]): WorkReport => ({
      id: `abhi:${windowFrom}`,
      memberId: 'abhi',
      windowFrom,
      windowTo: '2026-07-27T00:00:00.000Z',
      headline: 'Shipped the tenancy work',
      items: [
        {
          id: 'i1',
          title: 'Moved org scoping into the repository layer',
          project: 'wordambush',
          status: 'shipped',
          bullets: ['one', 'two'],
          rubric: {
            complexity: 4,
            impact: 4,
            execution: 4,
            executionLabel: 'solid',
            rationale: 'because',
          },
          evidence: { sessionIds, costUsd: 1, files: 3, commands: 2 },
        },
      ],
      model: 'test',
      source: 'device',
      createdAt: '2026-07-26T00:00:00.000Z',
    });

    it('removes a stored session named in the forget list', async () => {
      await sync(1, { sessions: [session('shared'), session('regretted')] });
      // The next batch excludes the private one at source AND names it.
      await sync(2, { sessions: [session('shared')], forgetSessionIds: ['regretted'] });
      const snap = await service.getMemberSnapshot('abhi', 'abhi');
      expect(snap.sessions.map((s) => s.sessionId)).toEqual(['shared']);
    });

    it('wins over a session of the same id still present in the batch', async () => {
      await sync(1, { sessions: [session('regretted')], forgetSessionIds: ['regretted'] });
      const snap = await service.getMemberSnapshot('abhi', 'abhi');
      expect(snap.sessions).toEqual([]);
    });

    it('changes nothing when the field is absent (older client)', async () => {
      await sync(1, { sessions: [session('a'), session('b')] });
      await sync(2, { sessions: [session('a'), session('b')] });
      const snap = await service.getMemberSnapshot('abhi', 'abhi');
      expect(snap.sessions.map((s) => s.sessionId).sort()).toEqual(['a', 'b']);
    });

    it('ignores an empty list and non-string entries', async () => {
      await sync(1, { sessions: [session('a')] });
      await sync(2, { sessions: [session('a')], forgetSessionIds: [] });
      expect((await service.getMemberSnapshot('abhi', 'abhi')).sessions).toHaveLength(1);
      // A malformed list must not throw, and must not take the real id with it.
      await sync(3, {
        sessions: [session('a')],
        forgetSessionIds: [null, 42, { sessionId: 'a' }, '  '],
      });
      expect((await service.getMemberSnapshot('abhi', 'abhi')).sessions).toHaveLength(1);
    });

    it('honours everything up to the cap, and stops there', async () => {
      const ids = Array.from({ length: MAX_FORGET_SESSION_IDS + 1 }, (_, i) => `id-${i}`);
      const past = ids[ids.length - 1];
      await sync(1, { sessions: [session('id-0'), session(past)] });
      await sync(2, { sessions: [], forgetSessionIds: ids });
      // An id beyond the cap is NOT honoured — the cap bounds a pathological
      // payload, and it sits far above any real private-session count for
      // exactly this reason (see MAX_FORGET_SESSION_IDS).
      expect(
        (await service.getMemberSnapshot('abhi', 'abhi')).sessions.map((s) => s.sessionId),
      ).toEqual([past]);
    });

    it('clears a live sitting and a screenshot naming the forgotten session', async () => {
      await service.acceptSync(ctxFor('abhi'), {
        memberId: 'abhi',
        deviceId: 'abhi-device',
        seq: 1,
        issuedAt: new Date().toISOString(),
        payloadType: 'heartbeat',
        body: { live: { project: 'wordambush', sessionId: 'regretted', text: 'raw prompt text' } },
        contentHash: 'unused-in-these-tests',
      });
      const stored = await repo.getSnapshot('abhi');
      await repo.saveSnapshot({
        ...stored!,
        lastShot: { ts: '2026-07-24T12:00:00.000Z', sessionId: 'regretted', caption: 'a screen' },
      });

      await sync(2, { sessions: [], forgetSessionIds: ['regretted'] });
      const snap = await service.getMemberSnapshot('abhi', 'abhi');
      expect(snap.live).toBeNull();
      expect(snap.lastShot).toBeNull();
    });

    it('drops a cached work report that cited the forgotten session', async () => {
      await sync(1, { sessions: [session('shared'), session('regretted')] });
      await repo.saveReport(report('2026-07-20T00:00:00.000Z', ['shared', 'regretted']));
      await repo.saveReport(report('1970-01-01T00:00:00.000Z', ['shared']));

      await sync(2, { sessions: [session('shared')], forgetSessionIds: ['regretted'] });

      // The report quoting it is gone whole — its headline and bullets were
      // written from a prompt that carried that session's title.
      expect(await repo.getReport('abhi', '2026-07-20T00:00:00.000Z')).toBeNull();
      // One that only ever cited shared work is untouched.
      expect(await repo.getReport('abhi', '1970-01-01T00:00:00.000Z')).not.toBeNull();
    });

    it('drops a report citing a session already aged off the snapshot', async () => {
      // The reason this is not gated on "we deleted a session just now": a report
      // outlives the MAX_SESSIONS_KEPT window its evidence came from.
      await repo.saveReport(report('2026-07-20T00:00:00.000Z', ['long-gone']));
      await sync(1, { sessions: [], forgetSessionIds: ['long-gone'] });
      expect(await repo.getReport('abhi', '2026-07-20T00:00:00.000Z')).toBeNull();
    });

    it('rebuilds the knowledge base only on the batch that removed something', async () => {
      // activityMd ships session titles and descriptions to a third party, and it
      // is rebuilt from this snapshot. The forget list rides every batch, so
      // without the gate this would rewrite an external KB every three minutes.
      await sync(1, { sessions: [session('regretted')] });
      kbSyncCalls.length = 0;
      await sync(2, { sessions: [], forgetSessionIds: ['regretted'] });
      expect(kbSyncCalls).toEqual(['abhi']);
      await sync(3, { sessions: [], forgetSessionIds: ['regretted'] });
      expect(kbSyncCalls).toEqual(['abhi']);
    });

    it('leaves another member’s report alone', async () => {
      await repo.saveReport({
        ...report('2026-07-20T00:00:00.000Z', ['regretted']),
        memberId: 'edo',
      });
      await sync(1, { sessions: [], forgetSessionIds: ['regretted'] });
      expect(await repo.getReport('edo', '2026-07-20T00:00:00.000Z')).not.toBeNull();
    });

    // ── derived data ───────────────────────────────────────────────────────
    // Deleting the session row is the easy half. Everything below held a copy.

    const spend = { cost: 9, tokens: 4000, requests: 20, words: 300, prompts: 6 };
    const windowsWith = (over: Record<string, unknown> = {}) => ({
      today: { ...spend, projects: [{ name: 'wordambush', cost: 9, tokens: 4000 }] },
      yesterday: spend,
      week: spend,
      month: spend,
      ...over,
    });

    const digest = (windowFrom: string, sessionIds: string[]): TeamDigest => ({
      id: windowFrom,
      orgId: 'org-test',
      windowFrom,
      windowTo: '2026-07-27T00:00:00.000Z',
      headline: 'The team shipped the tenancy work',
      needs: [],
      items: [
        {
          ...report(windowFrom, sessionIds).items[0],
          memberId: 'abhi',
          memberName: 'Abhi',
        },
      ],
      spendByImpact: { high: 1, medium: 0, low: 0, churn: 0 },
      projects: [
        { name: 'wordambush', costUsd: 1, memberIds: ['abhi'], shipped: 1, trend: 'converging' },
      ],
      coveredMemberIds: ['abhi'],
      model: 'test',
      source: 'device',
      generatedByUserId: 'edo',
      createdAt: '2026-07-26T00:00:00.000Z',
    });

    const story = (memberId: string, windowFrom: string): ProgressStory => ({
      id: `${memberId}:${windowFrom}`,
      memberId,
      generatedByUserId: memberId,
      windowFrom,
      windowTo: '2026-07-27T00:00:00.000Z',
      narrative: 'Spent the week on the JSONL parser rewrite, which is now merged.',
      model: 'test',
      createdAt: '2026-07-26T00:00:00.000Z',
    });

    const prep = (memberId: string, windowFrom: string): OneOnOnePrep => ({
      id: `${memberId}:${windowFrom}`,
      memberId,
      windowFrom,
      opener: 'Ask about the parser rewrite',
      wins: ['Landed the dedup pass'],
      blockers: [],
      questions: [],
      model: 'test',
      source: 'server',
      createdAt: '2026-07-26T00:00:00.000Z',
    });

    it('empties the window aggregates and the trail, which it cannot recompute', async () => {
      await sync(1, { sessions: [session('regretted')], windows: windowsWith() });
      const stored = await repo.getSnapshot('abhi');
      await repo.saveSnapshot({
        ...stored!,
        trail: [{ t: '2026-07-24T10:00:00.000Z', tok: 4000, cost: 9 }],
        dailyTrail: [{ t: '2026-07-24T00:00:00.000Z', tok: 4000, cost: 9 }],
      });

      // The device clamps these at source, but the server cannot check that it
      // did — and a window still counting retracted spend is the failure the
      // history-floor purge already answers this way. They repopulate on the
      // next batch; the trail on the device's next full series.
      await sync(2, { sessions: [], windows: windowsWith(), forgetSessionIds: ['regretted'] });

      const snap = await service.getMemberSnapshot('abhi', 'abhi');
      expect(snap.windows.today.cost).toBe(0);
      expect(snap.windows.today.projects).toEqual([]);
      expect(snap.windows.month.tokens).toBe(0);
      expect(snap.trail).toEqual([]);
      expect(snap.dailyTrail).toEqual([]);
    });

    it('leaves the aggregates alone on a batch that forgets nothing', async () => {
      await sync(1, { sessions: [session('shared')], windows: windowsWith() });
      await sync(2, { sessions: [session('shared')], windows: windowsWith() });
      const snap = await service.getMemberSnapshot('abhi', 'abhi');
      expect(snap.windows.today.cost).toBe(9);
    });

    it('drops a team digest whose item cited the forgotten session', async () => {
      await repo.saveDigest(digest('2026-07-20T00:00:00.000Z', ['shared', 'regretted']));
      await repo.saveDigest(digest('1970-01-01T00:00:00.000Z', ['shared']));

      await sync(1, { sessions: [], forgetSessionIds: ['regretted'] });

      // Not editable: the re-scored item carries its own bullets and its share of
      // the spend, and that cost is already rolled into spendByImpact and the
      // project table where no surgical edit could unpick it.
      expect(await repo.getDigest('2026-07-20T00:00:00.000Z')).toBeNull();
      expect(await repo.getDigest('1970-01-01T00:00:00.000Z')).not.toBeNull();
    });

    it('drops the member’s stories and prep cards, and nobody else’s', async () => {
      await repo.saveStory(story('abhi', '2026-07-20T00:00:00.000Z'));
      await repo.saveStory(story('abhi', '1970-01-01T00:00:00.000Z'));
      await repo.saveStory(story('edo', '2026-07-20T00:00:00.000Z'));
      await repo.savePrep(prep('abhi', '2026-07-20T00:00:00.000Z'));
      await repo.savePrep(prep('edo', '2026-07-20T00:00:00.000Z'));

      await sync(1, { sessions: [session('regretted')], forgetSessionIds: ['regretted'] });

      // Wholesale, across every window: a narrative cites no session, so there is
      // nothing to match on and no way to excise one sentence about one session
      // from a paragraph about a fortnight.
      expect(await repo.getStory('abhi', '2026-07-20T00:00:00.000Z')).toBeNull();
      expect(await repo.getStory('abhi', '1970-01-01T00:00:00.000Z')).toBeNull();
      expect(await repo.getPrep('abhi', '2026-07-20T00:00:00.000Z')).toBeNull();
      expect(await repo.getStory('edo', '2026-07-20T00:00:00.000Z')).not.toBeNull();
      expect(await repo.getPrep('edo', '2026-07-20T00:00:00.000Z')).not.toBeNull();
    });

    it('lets a story written after the retraction stand', async () => {
      // The trap the whole `forgetHash` stamp exists for: the same list rides
      // every batch, so an unconditional wholesale drop would delete the
      // replacement narrative as fast as the member's machine wrote it.
      await sync(1, { sessions: [session('regretted')], forgetSessionIds: ['regretted'] });
      await repo.saveStory(story('abhi', '2026-07-20T00:00:00.000Z'));
      await sync(2, { sessions: [], forgetSessionIds: ['regretted'] });
      expect(await repo.getStory('abhi', '2026-07-20T00:00:00.000Z')).not.toBeNull();
    });

    it('purges a story again when a NEW session is marked private', async () => {
      await sync(1, { sessions: [session('a'), session('b')], forgetSessionIds: ['a'] });
      await repo.saveStory(story('abhi', '2026-07-20T00:00:00.000Z'));
      await sync(2, { sessions: [], forgetSessionIds: ['a', 'b'] });
      expect(await repo.getStory('abhi', '2026-07-20T00:00:00.000Z')).toBeNull();
    });

    it('drops a manager adjustment on the retracted item, keeping the others', async () => {
      const adj = (memberId: string, itemTitle: string) => ({
        id: `${memberId}:${itemTitle}`,
        orgId: 'org-test',
        itemKey: `${memberId}:${itemTitle}`,
        memberId,
        itemTitle,
        impact: 5 as const,
        adjustedByUserId: 'edo',
        updatedAt: '2026-07-26T00:00:00.000Z',
      });
      const retracted = 'Moved org scoping into the repository layer';
      await repo.saveAdjustment(adj('abhi', retracted));
      await repo.saveAdjustment(adj('abhi', 'Something else entirely'));
      await repo.saveAdjustment(adj('edo', retracted));
      await repo.saveReport(report('2026-07-20T00:00:00.000Z', ['regretted']));

      await sync(1, { sessions: [], forgetSessionIds: ['regretted'] });

      // An override keeps the item's title, which is a description of the work —
      // so it outlives every artifact the item appeared in unless it goes too.
      const keys = (await repo.listAdjustments()).map((a) => a.itemKey);
      expect(keys).toEqual([`abhi:Something else entirely`, `edo:${retracted}`]);
    });

    it('digests any envelope still holding a body, written before ingest stopped', async () => {
      // Ingest writes digests now, so a retraction normally has nothing to reach
      // into. These two rows are what a pre-digest build left behind: a full
      // session list, and a heartbeat naming the session being sat in.
      await sync(1, { sessions: [session('shared'), session('regretted')] });
      await repo.saveDigestedEvent({
        ...(await repo.findEvent('abhi', 'abhi-device', 1))!,
        body: { sessions: [session('shared'), session('regretted')] },
      });
      await service.acceptSync(ctxFor('abhi'), {
        memberId: 'abhi',
        deviceId: 'abhi-device',
        seq: 2,
        issuedAt: new Date().toISOString(),
        payloadType: 'heartbeat',
        body: { live: { project: 'wordambush', sessionId: 'regretted', text: 'raw prompt text' } },
        contentHash: 'unused-in-these-tests',
      });
      await repo.saveDigestedEvent({
        ...(await repo.findEvent('abhi', 'abhi-device', 2))!,
        body: { live: { project: 'wordambush', sessionId: 'regretted', text: 'raw prompt text' } },
      });

      await sync(3, { sessions: [], forgetSessionIds: ['regretted'] });

      // Wholesale, not surgically: the body of a shared session is content we no
      // longer keep either, and the digest that replaces it says only how much
      // there was.
      expect(await repo.countEventsWithStoredBody('abhi')).toBe(0);
      expect((await repo.findEvent('abhi', 'abhi-device', 1))!.digest.counts.sessions).toBe(2);
      expect((await repo.findEvent('abhi', 'abhi-device', 2))!.digest.counts.live).toBe(1);
    });

    it('touches no derived data when the field is absent', async () => {
      await repo.saveDigest(digest('2026-07-20T00:00:00.000Z', ['regretted']));
      await repo.saveStory(story('abhi', '2026-07-20T00:00:00.000Z'));
      await repo.savePrep(prep('abhi', '2026-07-20T00:00:00.000Z'));

      await sync(1, { sessions: [session('regretted')], windows: windowsWith() });

      expect(await repo.getDigest('2026-07-20T00:00:00.000Z')).not.toBeNull();
      expect(await repo.getStory('abhi', '2026-07-20T00:00:00.000Z')).not.toBeNull();
      expect(await repo.getPrep('abhi', '2026-07-20T00:00:00.000Z')).not.toBeNull();
      expect((await service.getMemberSnapshot('abhi', 'abhi')).windows.today.cost).toBe(9);
      expect((await repo.findEvent('abhi', 'abhi-device', 1))!.digest.counts.sessions).toBe(1);
    });
  });

  describe('audit envelopes — content-free digest', () => {
    const accept = (seq: number, payloadType: RopePayloadType, body: Record<string, unknown>) =>
      service.acceptSync(ctxFor('abhi'), {
        memberId: 'abhi',
        deviceId: 'abhi-device',
        seq,
        issuedAt: new Date().toISOString(),
        payloadType,
        body,
        contentHash: `hash-${seq}`,
      });

    const loaded = {
      sessions: [
        {
          sessionId: 's1',
          title: 'Rewrite the JSONL parser',
          description: 'Refactored the tokenizer and fixed the dedup pass',
          project: 'wordambush',
          startedAt: '2026-07-24T10:00:00.000Z',
          endedAt: '2026-07-24T12:00:00.000Z',
          tokens: { total: 10 },
          costUsd: 0.1,
          subTasks: [{ label: 'Split the reader', summary: 'Pulled the stream reader apart' }],
        },
        {
          sessionId: 's2',
          title: 'Chase the flaky tenancy test',
          description: 'Turned out to be an unscoped read in the digest job',
          project: 'ropeteam-api',
          startedAt: '2026-07-25T10:00:00.000Z',
          endedAt: '2026-07-25T11:00:00.000Z',
          tokens: { total: 20 },
          costUsd: 0.2,
        },
      ],
      models: [{ model: 'claude-opus-4', cost: 3, tokens: 100, requests: 4 }],
      privateSessionCount: 2,
      forgetSessionIds: ['s3'],
    };

    it('keeps no trace of a title, description, project or sub-task', async () => {
      await accept(1, 'session_summaries', loaded);

      const event = (await repo.findEvent('abhi', 'abhi-device', 1))!;
      expect(event.body).toBeUndefined();
      // Not "no `sessions` key" — no content anywhere in the row, whatever shape a
      // future field arrives in. Every string in a digest is a literal from
      // DIGEST_FIELDS, so this holds by construction and this test is the guard on
      // that construction.
      const serialized = JSON.stringify(event);
      for (const secret of [
        'Rewrite the JSONL parser',
        'Refactored the tokenizer',
        'wordambush',
        'Split the reader',
        'Pulled the stream reader apart',
        'Chase the flaky tenancy test',
        'unscoped read',
      ]) {
        expect(serialized).not.toContain(secret);
      }
    });

    it('counts entries per collection, and omits fields the batch never sent', async () => {
      await accept(1, 'session_summaries', loaded);

      const { digest } = (await repo.findEvent('abhi', 'abhi-device', 1))!;
      expect(digest.counts).toEqual({
        sessions: 2,
        models: 1,
        forgetSessionIds: 1,
      });
      // `windows` absent rather than zero is the point: it separates a client with
      // nothing to report from one that stopped reporting.
      expect(digest.counts.windows).toBeUndefined();
      expect(digest.fields).toBe(4);
      expect(digest.bytes).toBe(JSON.stringify(loaded).length);
    });

    it('records an empty collection as 0, not as absent', async () => {
      await accept(1, 'session_summaries', { sessions: [], windows: {} });
      const { digest } = (await repo.findEvent('abhi', 'abhi-device', 1))!;
      expect(digest.counts.sessions).toBe(0);
      expect(digest.counts.windows).toBe(1);
    });

    it('sizes a heartbeat, a check-in batch and a story without their content', async () => {
      await accept(1, 'heartbeat', {
        live: { project: 'wordambush', sessionId: 's1', text: 'the raw opening prompt' },
        trail: [{ t: '2026-07-24T10:00:00.000Z', tok: 400 }],
        trailFull: true,
        dailyTrail: [],
      });
      await accept(2, 'checkins', {
        checkins: [
          { ts: '2026-07-24T09:00:00.000Z', type: 'doing', text: 'writing the report' },
          { ts: '2026-07-24T15:00:00.000Z', type: 'blocker', text: 'waiting on review' },
        ],
      });
      await accept(3, 'progress_story', {
        narrative: 'Spent the week on the parser rewrite.',
        windowFrom: '2026-07-20T00:00:00.000Z',
      });

      expect((await repo.findEvent('abhi', 'abhi-device', 1))!.digest.counts).toEqual({
        trail: 1,
        dailyTrail: 0,
        trailFull: 1,
        live: 1,
      });
      expect((await repo.findEvent('abhi', 'abhi-device', 2))!.digest.counts).toEqual({
        checkins: 2,
      });
      // A narrative counts its characters — a length, and nothing it said.
      const story = (await repo.findEvent('abhi', 'abhi-device', 3))!;
      expect(story.digest.counts.narrative).toBe('Spent the week on the parser rewrite.'.length);
      expect(JSON.stringify(story)).not.toContain('parser rewrite');
    });

    it('sizes a profile avatar the way the old avatarBytes field did', async () => {
      const avatarDataUrl = `data:image/png;base64,${'A'.repeat(64)}`;
      await accept(1, 'profile', { avatarDataUrl });
      const { digest } = (await repo.findEvent('abhi', 'abhi-device', 1))!;
      expect(digest.counts.avatarDataUrl).toBe(avatarDataUrl.length);
      // The image still lands on the User record — only the audit copy is a size.
      expect((await usersRepo.findById('abhi'))?.avatarDataUrl).toBe(avatarDataUrl);
    });

    it('keeps contentHash intact, so a retry is still recognised as one', async () => {
      await accept(7, 'session_summaries', loaded);
      // What DeviceSignatureGuard compares a resent envelope against. It never
      // looked at the body, which is why dropping it changes nothing here.
      const stored = (await repo.findEvent('abhi', 'abhi-device', 7))!;
      expect(stored.contentHash).toBe('hash-7');
      expect(stored.seq).toBe(7);
    });

    it('acks a duplicate without reprocessing the payload', async () => {
      await accept(1, 'session_summaries', loaded);
      const first = await repo.findEvent('abhi', 'abhi-device', 1);

      const ctx = { ...ctxFor('abhi'), duplicateOf: first! };
      const ack = await service.acceptSync(ctx, {
        memberId: 'abhi',
        deviceId: 'abhi-device',
        seq: 1,
        issuedAt: new Date().toISOString(),
        payloadType: 'session_summaries',
        body: loaded,
        contentHash: 'hash-1',
      });

      expect(ack).toEqual({ accepted: true, seq: 1 });
      expect(await repo.findEvent('abhi', 'abhi-device', 1)).toEqual(first);
    });
  });

  describe('profile sync — a rename on the desktop reaches every name copy', () => {
    const accept = (seq: number, body: Record<string, unknown>) =>
      service.acceptSync(ctxFor('abhi'), {
        memberId: 'abhi',
        deviceId: 'abhi-device',
        seq,
        issuedAt: new Date().toISOString(),
        payloadType: 'profile',
        body,
        contentHash: `hash-${seq}`,
      });

    it('updates the User record and the snapshot name copy reports read', async () => {
      await service.acceptSync(ctxFor('abhi'), {
        memberId: 'abhi',
        deviceId: 'abhi-device',
        seq: 1,
        issuedAt: new Date().toISOString(),
        payloadType: 'session_summaries',
        body: { sessions: [], windows: {} },
        contentHash: 'hash-1',
      });

      await accept(2, { name: '  Abhijith Babu  ' });

      expect((await usersRepo.findById('abhi'))?.name).toBe('Abhijith Babu');
      const snap = (await repo.getSnapshot('abhi'))!;
      expect(snap.name).toBe('Abhijith Babu');
      expect(snap.initials).toBe('AB');
    });

    it('keeps the avatar when the payload only renames', async () => {
      const avatarDataUrl = `data:image/png;base64,${'A'.repeat(64)}`;
      await accept(1, { avatarDataUrl });
      await accept(2, { name: 'Abhijith Babu' });

      const stored = await usersRepo.findById('abhi');
      expect(stored?.name).toBe('Abhijith Babu');
      expect(stored?.avatarDataUrl).toBe(avatarDataUrl);
    });

    it('rejects an empty or oversized name instead of clearing one', async () => {
      await usersRepo.update('abhi', { name: 'Abhijith' });
      await expect(accept(1, { name: '   ' })).rejects.toThrow(BadRequestException);
      await expect(accept(2, { name: 'x'.repeat(81) })).rejects.toThrow(BadRequestException);
      expect((await usersRepo.findById('abhi'))?.name).toBe('Abhijith');
    });

    it('keeps a valid rename even when a preference in the same payload is malformed', async () => {
      await usersRepo.update('abhi', { name: 'Abhijith' });
      // Name is committed before the preferences are validated, so a bad cadence
      // in the same envelope can no longer roll back the rename — the seq has
      // already advanced and the retry would ack as a duplicate, losing it.
      await expect(accept(1, { name: 'Abhijith Babu', digestCadence: 'nonsense' })).rejects.toThrow(
        BadRequestException,
      );
      expect((await usersRepo.findById('abhi'))?.name).toBe('Abhijith Babu');
    });

    it('converges a snapshot name frozen before a rename on the next batch', async () => {
      await service.acceptSync(ctxFor('abhi'), {
        memberId: 'abhi',
        deviceId: 'abhi-device',
        seq: 1,
        issuedAt: new Date().toISOString(),
        payloadType: 'session_summaries',
        body: { sessions: [], windows: {} },
        contentHash: 'hash-1',
      });
      // Renamed through a door that never touches the snapshot (web PATCH /me).
      await usersRepo.update('abhi', { name: 'Abhijith Babu' });
      expect((await repo.getSnapshot('abhi'))!.name).not.toBe('Abhijith Babu');

      await service.acceptSync(ctxFor('abhi'), {
        memberId: 'abhi',
        deviceId: 'abhi-device',
        seq: 2,
        issuedAt: new Date().toISOString(),
        payloadType: 'heartbeat',
        body: {},
        contentHash: 'hash-2',
      });

      const snap = (await repo.getSnapshot('abhi'))!;
      expect(snap.name).toBe('Abhijith Babu');
      expect(snap.initials).toBe('AB');
    });
  });

  describe('check-in merge — exact and near-duplicate collapse', () => {
    const sync = (memberId: string, seq: number, checkins: unknown[]) =>
      service.acceptSync(ctxFor(memberId), {
        memberId,
        deviceId: `${memberId}-device`,
        seq,
        issuedAt: new Date().toISOString(),
        payloadType: 'checkins',
        body: { checkins },
        contentHash: 'unused-in-these-tests',
      });

    it('collapses an exact resend (same ts, type, text)', async () => {
      const entry = { ts: '2026-07-15T09:00:00.000Z', type: 'doing', text: 'writing the report' };
      await sync('abhi', 1, [entry]);
      await sync('abhi', 2, [entry]); // the desktop app resends its whole local history every tick
      const snap = await service.getMemberSnapshot('abhi', 'abhi');
      expect(snap.checkins).toHaveLength(1);
    });

    it('collapses a near-duplicate: same type+text, timestamps a couple minutes apart', async () => {
      // The save_checkin-tool-write vs. recap-fallback race: same conversation,
      // two different timestamps a few minutes apart. A tool write only lands
      // during a live call, so mint the session the webhook would resolve —
      // that IS the contract now: no open session, no write.
      toolSessions.create({
        memberId: 'abhi',
        orgId: TEST_ORG,
        email: 'abhi@example.com',
        agentId: 'agent-abhi',
      });
      await service.toolSaveCheckin({ memberId: 'abhi', today: 'fixing the login bug' });
      const toolSnap = await service.getMemberSnapshot('abhi', 'abhi');
      const toolTs = new Date(toolSnap.checkins[0].ts);
      const fallbackTs = new Date(toolTs.getTime() + 3 * 60_000).toISOString(); // 3 min later
      await sync('abhi', 1, [{ ts: fallbackTs, type: 'doing', text: 'fixing the login bug' }]);

      const snap = await service.getMemberSnapshot('abhi', 'abhi');
      expect(snap.checkins).toHaveLength(1);
    });

    it('keeps two real check-ins with the same text a day apart (not a false-positive merge)', async () => {
      const day1 = { ts: '2026-07-14T09:00:00.000Z', type: 'doing', text: 'still on the same PR' };
      const day2 = { ts: '2026-07-15T09:00:00.000Z', type: 'doing', text: 'still on the same PR' };
      await sync('abhi', 1, [day1]);
      await sync('abhi', 2, [day2]);
      const snap = await service.getMemberSnapshot('abhi', 'abhi');
      expect(snap.checkins).toHaveLength(2);
    });
  });

  describe('usage windows and hourly trail — cost, words, and token-type breakdown', () => {
    it('accepts inputTokens/outputTokens/cacheWriteTokens/cacheReadTokens on a window', async () => {
      await service.acceptSync(ctxFor('abhi'), {
        memberId: 'abhi',
        deviceId: 'abhi-device',
        seq: 1,
        issuedAt: new Date().toISOString(),
        payloadType: 'session_summaries',
        body: {
          sessions: [],
          windows: {
            today: {
              cost: 1.5,
              tokens: 1500,
              requests: 2,
              words: 42,
              prompts: 1,
              inputTokens: 300,
              outputTokens: 1050,
              cacheWriteTokens: 75,
              cacheReadTokens: 75,
            },
          },
        },
        contentHash: 'unused-in-these-tests',
      });
      const snap = await service.getMemberSnapshot('abhi', 'abhi');
      expect(snap.windows.today.inputTokens).toBe(300);
      expect(snap.windows.today.outputTokens).toBe(1050);
      expect(snap.windows.today.cacheWriteTokens).toBe(75);
      expect(snap.windows.today.cacheReadTokens).toBe(75);
    });

    it('leaves token-type fields undefined (not 0) for an older client that omits them', async () => {
      // Undefined, not 0 — "not synced yet" must read differently from "this
      // member produced zero output tokens" (the website's "Output {X}" sub
      // on the AI-tokens tile only renders when the field is truly present).
      await service.acceptSync(ctxFor('abhi'), {
        memberId: 'abhi',
        deviceId: 'abhi-device',
        seq: 1,
        issuedAt: new Date().toISOString(),
        payloadType: 'session_summaries',
        body: {
          sessions: [],
          windows: { today: { cost: 1, tokens: 100, requests: 1, words: 5, prompts: 1 } },
        },
        contentHash: 'unused-in-these-tests',
      });
      const snap = await service.getMemberSnapshot('abhi', 'abhi');
      expect(snap.windows.today.inputTokens).toBeUndefined();
      expect(snap.windows.today.cacheReadTokens).toBeUndefined();
    });

    it('accepts cost/words on a heartbeat trail point', async () => {
      const point = { t: '2026-07-15T09:30:00.000Z', tok: 1500, cost: 0.75, words: 30 };
      await service.acceptSync(ctxFor('abhi'), {
        memberId: 'abhi',
        deviceId: 'abhi-device',
        seq: 1,
        issuedAt: new Date().toISOString(),
        payloadType: 'heartbeat',
        body: { trail: [point], trailFull: true },
        contentHash: 'unused-in-these-tests',
      });
      const snap = await service.getMemberSnapshot('abhi', 'abhi');
      expect(snap.trail).toHaveLength(1);
      expect(snap.trail[0].cost).toBe(0.75);
      expect(snap.trail[0].words).toBe(30);
    });

    it('omits cost/words on a trail point from an older client (tok only)', async () => {
      const point = { t: '2026-07-15T09:30:00.000Z', tok: 1500 };
      await service.acceptSync(ctxFor('abhi'), {
        memberId: 'abhi',
        deviceId: 'abhi-device',
        seq: 1,
        issuedAt: new Date().toISOString(),
        payloadType: 'heartbeat',
        body: { trail: [point], trailFull: true },
        contentHash: 'unused-in-these-tests',
      });
      const snap = await service.getMemberSnapshot('abhi', 'abhi');
      expect(snap.trail[0].tok).toBe(1500);
      expect(snap.trail[0].cost).toBeUndefined();
      expect(snap.trail[0].words).toBeUndefined();
    });

    it('accepts quarter/year/all windows with per-window models and projects', async () => {
      await service.acceptSync(ctxFor('abhi'), {
        memberId: 'abhi',
        deviceId: 'abhi-device',
        seq: 1,
        issuedAt: new Date().toISOString(),
        payloadType: 'session_summaries',
        body: {
          sessions: [],
          windows: {
            today: { cost: 1, tokens: 100, requests: 1, words: 5, prompts: 1 },
            quarter: {
              cost: 10,
              tokens: 10_000,
              requests: 5,
              words: 50,
              prompts: 5,
              models: [{ name: 'sonnet-5', cost: 10, tokens: 10_000, requests: 5 }],
              projects: [
                {
                  name: 'lead_new',
                  cost: 10,
                  tokens: 10_000,
                  requests: 5,
                  inputTokens: 2000,
                  outputTokens: 7000,
                  cacheWriteTokens: 500,
                  cacheReadTokens: 500,
                },
              ],
            },
            year: { cost: 20, tokens: 20_000, requests: 8, words: 80, prompts: 8 },
            all: { cost: 30, tokens: 30_000, requests: 12, words: 120, prompts: 12 },
          },
        },
        contentHash: 'unused-in-these-tests',
      });
      const snap = await service.getMemberSnapshot('abhi', 'abhi');
      expect(snap.windows.quarter?.cost).toBe(10);
      expect(snap.windows.quarter?.models).toEqual([
        { name: 'sonnet-5', cost: 10, tokens: 10_000, requests: 5 },
      ]);
      expect(snap.windows.quarter?.projects?.[0]).toMatchObject({
        name: 'lead_new',
        inputTokens: 2000,
        outputTokens: 7000,
        cacheWriteTokens: 500,
        cacheReadTokens: 500,
      });
      expect(snap.windows.year?.cost).toBe(20);
      expect(snap.windows.all?.cost).toBe(30);
    });

    it('leaves quarter/year/all undefined for an older client that omits them', async () => {
      await service.acceptSync(ctxFor('abhi'), {
        memberId: 'abhi',
        deviceId: 'abhi-device',
        seq: 1,
        issuedAt: new Date().toISOString(),
        payloadType: 'session_summaries',
        body: {
          sessions: [],
          windows: { today: { cost: 1, tokens: 100, requests: 1, words: 5, prompts: 1 } },
        },
        contentHash: 'unused-in-these-tests',
      });
      const snap = await service.getMemberSnapshot('abhi', 'abhi');
      expect(snap.windows.quarter).toBeUndefined();
      expect(snap.windows.year).toBeUndefined();
      expect(snap.windows.all).toBeUndefined();
    });

    it('derives signals.leverageRatio (tokens/words) from the widest window — `all`', async () => {
      await service.acceptSync(ctxFor('abhi'), {
        memberId: 'abhi',
        deviceId: 'abhi-device',
        seq: 1,
        issuedAt: new Date().toISOString(),
        payloadType: 'session_summaries',
        body: {
          sessions: [],
          windows: {
            today: { cost: 1, tokens: 100, requests: 1, words: 5, prompts: 1 },
            month: { cost: 5, tokens: 5_000, requests: 3, words: 50, prompts: 3 },
            all: { cost: 30, tokens: 30_000, requests: 12, words: 120, prompts: 12 },
          },
        },
        contentHash: 'unused-in-these-tests',
      });
      const snap = await service.getMemberSnapshot('abhi', 'abhi');
      // 30_000 / 120 = 250 — the lifetime `all` window wins over `month`.
      expect(snap.signals.leverageRatio).toBe(250);
    });

    it('falls back to `month` for an older client that never sends `all`', async () => {
      await service.acceptSync(ctxFor('abhi'), {
        memberId: 'abhi',
        deviceId: 'abhi-device',
        seq: 1,
        issuedAt: new Date().toISOString(),
        payloadType: 'session_summaries',
        body: {
          sessions: [],
          windows: {
            today: { cost: 1, tokens: 100, requests: 1, words: 5, prompts: 1 },
            month: { cost: 5, tokens: 8_000, requests: 3, words: 40, prompts: 3 },
          },
        },
        contentHash: 'unused-in-these-tests',
      });
      const snap = await service.getMemberSnapshot('abhi', 'abhi');
      expect(snap.windows.all).toBeUndefined();
      expect(snap.signals.leverageRatio).toBe(200); // 8_000 / 40
    });

    it('leaves leverageRatio undefined when there are no typed words to divide by', async () => {
      await service.acceptSync(ctxFor('abhi'), {
        memberId: 'abhi',
        deviceId: 'abhi-device',
        seq: 1,
        issuedAt: new Date().toISOString(),
        payloadType: 'session_summaries',
        body: {
          sessions: [],
          windows: { all: { cost: 3, tokens: 9_000, requests: 4, words: 0, prompts: 0 } },
        },
        contentHash: 'unused-in-these-tests',
      });
      const snap = await service.getMemberSnapshot('abhi', 'abhi');
      expect(snap.signals.leverageRatio).toBeUndefined();
    });

    it('accepts a dailyTrail on a heartbeat, always replacing wholesale', async () => {
      const day1 = { t: '2026-01-01T00:00:00.000Z', tok: 5000, cost: 2.5, words: 100 };
      await service.acceptSync(ctxFor('abhi'), {
        memberId: 'abhi',
        deviceId: 'abhi-device',
        seq: 1,
        issuedAt: new Date().toISOString(),
        payloadType: 'heartbeat',
        body: { trail: [], trailFull: true, dailyTrail: [day1] },
        contentHash: 'unused-in-these-tests',
      });
      let snap = await service.getMemberSnapshot('abhi', 'abhi');
      expect(snap.dailyTrail).toEqual([day1]);

      // A later heartbeat's dailyTrail replaces the stored copy wholesale —
      // it's always the device's complete series, never merged.
      const day2 = { t: '2026-01-02T00:00:00.000Z', tok: 3000, cost: 1.5, words: 60 };
      await service.acceptSync(ctxFor('abhi'), {
        memberId: 'abhi',
        deviceId: 'abhi-device',
        seq: 2,
        issuedAt: new Date().toISOString(),
        payloadType: 'heartbeat',
        body: { trail: [], trailFull: true, dailyTrail: [day2] },
        contentHash: 'unused-in-these-tests',
      });
      snap = await service.getMemberSnapshot('abhi', 'abhi');
      expect(snap.dailyTrail).toEqual([day2]);
    });
  });
});

/**
 * The member's own project→org routing, read and written from the web. Storage
 * lives on the membership (see orgs project-sync.spec.ts); this covers the
 * ropeteam reads that back the web Projects page — enumerating the projects the
 * server has seen and returning the authoritative map after a write.
 */
describe('RopeteamService — my project sync (web self-edit)', () => {
  const ORG = 'org-test';
  let repo: RopeteamRepository;
  let memberships: MembershipsRepository;
  let service: RopeteamService;

  const seedSession = (sessionId: string, project: string, endedAt: string) =>
    service.acceptSync(ctxFor('abhi'), {
      memberId: 'abhi',
      deviceId: 'abhi-device',
      seq: 1,
      issuedAt: new Date().toISOString(),
      payloadType: 'session_summaries',
      body: {
        sessions: [
          {
            sessionId,
            title: 'x',
            project,
            startedAt: new Date(Date.now() - 3600e3).toISOString(),
            endedAt,
            tokens: { total: 1 },
            costUsd: 0.01,
          },
        ],
      },
      contentHash: 'unused-in-these-tests',
    });

  const readSync = () =>
    runInOrg({ orgId: ORG, userId: 'abhi', role: 'member' }, () =>
      service.getMyProjectSync('abhi'),
    );
  const writeSync = (project: string, rule: 'sync' | 'off' | 'follow') =>
    runInOrg({ orgId: ORG, userId: 'abhi', role: 'member' }, () =>
      service.setMyProjectSync('abhi', project, rule),
    );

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
      ropeteam: { titlingApiKey: '', historyFrom: '' },
      isStoryConfigured: () => false,
    } as unknown as AppConfigService;
    repo = new RopeteamRepository();
    const orgsRepo = new OrgsRepository();
    memberships = new MembershipsRepository();
    const orgsService = new OrgsService(
      orgsRepo,
      memberships,
      {} as TokenService,
      new InvitesRepository(),
    );
    service = new RopeteamService(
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
      orgsRepo,
      orgsService,
      memberships,
      new EventEmitter2(),
    );

    await usersRepo.create(user('abhi', { role: 'member' }));
    await orgsRepo.create({
      id: ORG,
      slug: 'test',
      name: 'Test Org',
      autoJoinDomains: [],
      timezone: 'UTC',
      plan: 'free',
      seatLimit: 25,
      createdBy: 'abhi',
      createdAt: new Date().toISOString(),
    });
    await memberships.create({
      id: deriveMembershipId(ORG, 'abhi'),
      orgId: ORG,
      userId: 'abhi',
      email: 'abhi@example.com',
      role: 'member',
      status: 'active',
      joinedAt: new Date().toISOString(),
      tokenVersion: 1,
    });
  });

  it('enumerates the projects the server has seen, most recent first', async () => {
    await seedSession('s1', 'ropeteam-api', '2026-01-02T00:00:00.000Z');
    await seedSession('s2', 'ropeteam-ui', '2026-01-03T00:00:00.000Z');
    const r = await readSync();
    expect(r.projects.map((p) => p.name)).toEqual(['ropeteam-ui', 'ropeteam-api']);
    expect(r.multiOrg).toBe(false);
    expect(r.orgName).toBe('Test Org');
    expect(r.map).toEqual({});
  });

  it('a write is stored under the lowercased name and echoed back in the map', async () => {
    const r = await writeSync('Ropeteam-API', 'off');
    expect(r.map).toEqual({ 'ropeteam-api': 'off' });
    const read = await readSync();
    expect(read.map).toEqual({ 'ropeteam-api': 'off' });
  });

  it("surfaces an 'off' project even with no synced sessions, so it can be undone", async () => {
    await writeSync('ghost', 'off');
    const r = await readSync();
    const ghost = r.projects.find((p) => p.name === 'ghost');
    expect(ghost).toEqual({ name: 'ghost', sessions: 0, lastTs: null });
  });

  it("'follow' clears the row", async () => {
    await writeSync('ropeteam-api', 'sync');
    expect((await readSync()).map).toEqual({ 'ropeteam-api': 'sync' });
    await writeSync('ropeteam-api', 'follow');
    expect((await readSync()).map).toEqual({});
  });

  // The web edits the setting; the DEVICE is what enforces it, so companion-config
  // has to hand the device the caller's own map for its org (the pull half of the
  // single-source model).
  it("companion-config carries the caller's own routing for its org", async () => {
    await writeSync('ropeteam-api', 'off');
    const cfg = await service.getCompanionConfig(ctxFor('abhi'));
    expect(cfg.projectSync).toEqual({ 'ropeteam-api': 'off' });
  });

  it('companion-config returns an empty map when nothing is routed', async () => {
    const cfg = await service.getCompanionConfig(ctxFor('abhi'));
    expect(cfg.projectSync).toEqual({});
  });

  // The desktop has no JWT, only its signature — the device write is the same
  // stored setting the web PATCH writes, so the two clients never disagree.
  it('the device write is the same setting as the web edit', async () => {
    const r = await service.setMyProjectSyncForDevice(ctxFor('abhi'), {
      project: 'Ropeteam-API',
      rule: 'sync',
    });
    expect(r.map).toEqual({ 'ropeteam-api': 'sync' });
    expect((await readSync()).map).toEqual({ 'ropeteam-api': 'sync' });
  });

  it('a device write with a junk rule defaults to follow (a no-op on an absent row)', async () => {
    const r = await service.setMyProjectSyncForDevice(ctxFor('abhi'), {
      project: 'x',
      rule: 'nonsense' as unknown as 'sync',
    });
    expect(r.map).toEqual({});
  });

  // The loop this closes: server serves the map to the device (companion-config),
  // the device sends its normal sync — and if INGEST wrote the map back, a stale
  // device could overwrite a fresh web edit. Ingest must never touch it.
  it('ingest never writes the routing map — no server→device→server loop', async () => {
    await writeSync('ropeteam-api', 'off');
    await seedSession('s9', 'ropeteam-api', '2026-02-01T00:00:00.000Z');
    const m = await memberships.findByOrgAndUser(ORG, 'abhi');
    expect(m?.memberProjectSync).toEqual({ 'ropeteam-api': 'off' });
  });

  // A web 'off' must hold without the desktop's cooperation: a stale device
  // that never learned the rule keeps resending the project, and the stored
  // rows would otherwise linger until it did.
  it("a web 'off' refuses new arrivals and prunes stored sessions at ingest", async () => {
    await seedSession('s1', 'secret-client', '2026-02-01T00:00:00.000Z');
    await seedSession('s2', 'ropeteam-api', '2026-02-02T00:00:00.000Z');
    await writeSync('secret-client', 'off');
    // Any later batch from a device that still holds the old map: the new
    // arrival is refused and the stored row prunes in the same pass.
    await seedSession('s3', 'secret-client', '2026-02-03T00:00:00.000Z');
    const snap = await repo.getSnapshot('abhi');
    expect((snap?.sessions ?? []).map((s) => s.sessionId).sort()).toEqual(['s2']);
    // Reverting re-admits the project on the device's next batch.
    await writeSync('secret-client', 'follow');
    await seedSession('s4', 'secret-client', '2026-02-04T00:00:00.000Z');
    const healed = await repo.getSnapshot('abhi');
    expect((healed?.sessions ?? []).map((s) => s.sessionId).sort()).toEqual(['s2', 's4']);
  });
});
