import { beforeEach, describe, expect, it } from '@jest/globals';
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
import { ToolSessionStore } from './tool-session.store.js';
import type { RopeDevice } from './ropeteam.types.js';

function user(id: string, over: Partial<User> = {}): User {
  return {
    id,
    email: `${id}@napster.com`,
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
  let toolSessions: ToolSessionStore;

  beforeEach(async () => {
    usersRepo = new UsersRepository();
    users = new UsersService(usersRepo, {} as AppConfigService);
    const teams = new TeamsService(new TeamsRepository(), users);
    teamsService = teams;
    const mail = new MailService({} as AppConfigService);
    // KB sync is a no-op in these tests — only scheduleMemberSync is reachable
    // (via checkin_calls ingestion), and it exits immediately when unconfigured.
    const kbSync = { scheduleMemberSync: () => undefined } as unknown as NapsterKbSyncService;
    // Napster/config are only touched by getCompanionConfig, not under test here.
    const napster = {
      env: () => ({ apiKey: '', companionId: '', voiceId: '', provider: '', functionIds: [] }),
    } as unknown as NapsterClient;
    const cfg = { ropeteam: { titlingApiKey: '', historyFrom: '' } } as unknown as AppConfigService;
    toolSessions = new ToolSessionStore();
    service = new RopeteamService(
      new RopeteamRepository(),
      users,
      teams,
      mail,
      kbSync,
      napster,
      cfg,
      toolSessions,
    );

    await usersRepo.create(user('edo', { role: 'admin' }));
    await usersRepo.create(user('abhi', { role: 'member' }));
  });

  /** Promote abhi to manager of a fresh team, using edo's admin powers. */
  const makeAbhiATeamManager = async () => {
    const t = await teamsService.createTeam('edo', { name: 'Platform', memberIds: ['abhi'] });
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
      expect(result).toEqual({ isManager: true, isAdmin: true });
    });

    it('reports both flags false for a plain member device', async () => {
      const result = await service.getMyRole(ctxFor('abhi'));
      expect(result).toEqual({ isManager: false, isAdmin: false });
    });

    it('promotes to isManager — but NOT isAdmin — once the member becomes a TEAM manager on the web', async () => {
      // The whole point of the API-driven role model: a promotion made on the
      // web Roles page flips the desktop's manager view on its next poll,
      // with no role logic hardcoded client-side. A team-level promotion must
      // not confer platform admin.
      await makeAbhiATeamManager();
      const result = await service.getMyRole(ctxFor('abhi'));
      expect(result).toEqual({ isManager: true, isAdmin: false });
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

    it('blocks a manager from drilling into a member outside their teams', async () => {
      await usersRepo.create(user('mia', { role: 'member' }));
      await makeAbhiATeamManager();
      await expect(service.getMemberSnapshot('abhi', 'mia')).rejects.toThrow('team manager');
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
      const beta = await teamsService.createTeam('edo', {
        name: 'Beta',
        memberIds: ['abhi', 'mia'],
      });
      await teamsService.setMemberRole('edo', beta.id, 'mia', 'manager');
      const { teams } = await service.getTeamsForDevice(ctxFor('abhi'));
      const byName = Object.fromEntries(teams.map((t) => [t.name, t.myRole]));
      expect(byName).toEqual({ Platform: 'manager', Beta: 'member' });
    });

    it('a plain member with one team can switch to it (and sees myRole member)', async () => {
      await makeAbhiATeamManager();
      await usersRepo.create(user('mia', { role: 'member' }));
      await teamsService.createTeam('edo', { name: 'Beta', memberIds: ['mia'] });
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
        email: 'abhi@napster.com',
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
