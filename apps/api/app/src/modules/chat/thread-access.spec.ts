import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { runInOrg } from '../../common/context/org-context.js';
import type { MembershipsRepository } from '../orgs/memberships.repository.js';
import type { OrgRole } from '../orgs/orgs.types.js';
import type { TeamsService } from '../teams/teams.service.js';
import type { UsersService } from '../users/users.service.js';
import {
  channelKeyForTeam,
  managersChannelKey,
  orgChannelKey,
  ROPETEAM_AGENT,
  sessionThreadKey,
  threadKeyFor,
} from './chat.types.js';
import { ThreadAccess } from './thread-access.js';

const ORG = 'org-1';
const ACTOR = 'u-actor';
const PEER = 'u-peer';

const asMember = <T>(fn: () => Promise<T>): Promise<T> =>
  runInOrg({ orgId: ORG, userId: ACTOR, role: 'member' }, fn);
const asAdmin = <T>(fn: () => Promise<T>): Promise<T> =>
  runInOrg({ orgId: ORG, userId: ACTOR, role: 'admin' }, fn);

describe('ThreadAccess — the one door', () => {
  let users: jest.Mocked<Pick<UsersService, 'findByIdOrNull'>>;
  let teams: jest.Mocked<
    Pick<TeamsService, 'listForActor' | 'getTeam' | 'isManagerAnywhere' | 'listTeammateIds'>
  >;
  let memberships: jest.Mocked<Pick<MembershipsRepository, 'findByOrgAndUser' | 'listForOrg'>>;
  let access: ThreadAccess;

  beforeEach(() => {
    users = {
      findByIdOrNull: jest.fn(async (id: string) => ({ id, status: 'active' })),
    } as never;
    teams = {
      listForActor: jest.fn(async () => []),
      getTeam: jest.fn(async () => ({ id: 't', members: [] })),
      isManagerAnywhere: jest.fn(async () => false),
      listTeammateIds: jest.fn(async () => new Set<string>()),
    } as never;
    memberships = {
      findByOrgAndUser: jest.fn(async () => null),
      listForOrg: jest.fn(async () => []),
    } as never;
    access = new ThreadAccess(users as never, teams as never, memberships as never);
  });

  describe('DM pair rule (preserved)', () => {
    it('rejects messaging yourself', async () => {
      await expect(access.assertDmPair(ACTOR, ACTOR)).rejects.toBeInstanceOf(ConflictException);
    });

    it('rejects an unknown acting user', async () => {
      users.findByIdOrNull.mockImplementation(
        async (id) => (id === ACTOR ? null : { id, status: 'active' }) as never,
      );
      await expect(access.assertDmPair(ACTOR, PEER)).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('rejects a deactivated peer as not on the roster', async () => {
      users.findByIdOrNull.mockImplementation(
        async (id) =>
          (id === PEER ? { id, status: 'deactivated' } : { id, status: 'active' }) as never,
      );
      await expect(access.assertDmPair(ACTOR, PEER)).rejects.toBeInstanceOf(NotFoundException);
    });

    it('allows when the two share a team', async () => {
      teams.listForActor.mockResolvedValue([{ members: [{ userId: PEER }] }] as never);
      await expect(asMember(() => access.assertDmPair(ACTOR, PEER))).resolves.toBeUndefined();
    });

    it('rejects when there is no shared team and neither is staff', async () => {
      teams.listForActor.mockResolvedValue([]);
      await expect(asMember(() => access.assertDmPair(ACTOR, PEER))).rejects.toBeInstanceOf(
        ForbiddenException,
      );
    });

    it('allows a staff caller with no shared team (ambient role)', async () => {
      teams.listForActor.mockResolvedValue([]);
      await expect(asAdmin(() => access.assertDmPair(ACTOR, PEER))).resolves.toBeUndefined();
    });

    it('allows anyone to message an org-staff peer', async () => {
      teams.listForActor.mockResolvedValue([]);
      memberships.findByOrgAndUser.mockResolvedValue({ status: 'active', role: 'admin' } as never);
      await expect(asMember(() => access.assertDmPair(ACTOR, PEER))).resolves.toBeUndefined();
    });
  });

  describe('kind dispatch via assertCanAccess', () => {
    it('routes a pair key to the DM rule and allows a shared team', async () => {
      teams.listForActor.mockResolvedValue([{ members: [{ userId: PEER }] }] as never);
      await expect(
        asMember(() => access.assertCanAccess(ACTOR, threadKeyFor(ACTOR, PEER))),
      ).resolves.toBeUndefined();
    });

    it('rejects a pair key the actor is not part of', async () => {
      await expect(access.assertCanAccess(ACTOR, threadKeyFor('x', 'y'))).rejects.toBeInstanceOf(
        ForbiddenException,
      );
    });

    it('lets a member open their own agent DM without a roster lookup', async () => {
      // The agent is the far side, has no user row, and is not on any team —
      // the pair-shares-a-team rule cannot resolve it, so the member (the only
      // human party, and the one it is for) is admitted directly.
      teams.listForActor.mockResolvedValue([]);
      await expect(
        asMember(() => access.assertCanAccess(ACTOR, threadKeyFor(ROPETEAM_AGENT, ACTOR))),
      ).resolves.toBeUndefined();
      expect(users.findByIdOrNull).not.toHaveBeenCalled();
    });

    const inOrg = <T>(fn: () => Promise<T>, orgId = ORG): Promise<T> =>
      runInOrg({ orgId, userId: ACTOR, role: 'member' as OrgRole }, fn);

    it('allows any known member into #general', async () => {
      await expect(
        inOrg(() => access.assertCanAccess(ACTOR, orgChannelKey(ORG))),
      ).resolves.toBeUndefined();
    });

    it('allows a manager into the managers channel', async () => {
      teams.isManagerAnywhere.mockResolvedValue(true);
      await expect(
        inOrg(() => access.assertCanAccess(ACTOR, managersChannelKey(ORG))),
      ).resolves.toBeUndefined();
    });

    it('allows staff into the managers channel by explicit role', async () => {
      await expect(
        inOrg(() => access.assertCanAccess(ACTOR, managersChannelKey(ORG), 'admin' as OrgRole)),
      ).resolves.toBeUndefined();
    });

    it('rejects a plain member from the managers channel', async () => {
      teams.isManagerAnywhere.mockResolvedValue(false);
      await expect(
        inOrg(() => access.assertCanAccess(ACTOR, managersChannelKey(ORG))),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it("REFUSES another org's #general even though the key is well-formed", async () => {
      // The whole point of namespacing the key. Before this, #general was the
      // global string `channel:org` and the door checked only that the acting
      // user existed — and USER is a global doc type, so a member of ANY org
      // passed. Tenancy rested entirely on the repository's org filter.
      await expect(
        inOrg(() => access.assertCanAccess(ACTOR, orgChannelKey('some-other-org'))),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it("REFUSES another org's managers channel", async () => {
      teams.isManagerAnywhere.mockResolvedValue(true);
      await expect(
        inOrg(() =>
          access.assertCanAccess(ACTOR, managersChannelKey('some-other-org'), 'admin' as OrgRole),
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('allows a team channel when getTeam resolves', async () => {
      await expect(
        access.assertCanAccess(ACTOR, channelKeyForTeam('t-1')),
      ).resolves.toBeUndefined();
      expect(teams.getTeam).toHaveBeenCalledWith(ACTOR, 't-1', undefined);
    });

    it('rejects a team channel when getTeam refuses', async () => {
      teams.getTeam.mockRejectedValue(new ForbiddenException('You are not on this team'));
      await expect(access.assertCanAccess(ACTOR, channelKeyForTeam('t-1'))).rejects.toBeInstanceOf(
        ForbiddenException,
      );
    });

    it('project channels answer to the roster, teammates of it, and memberships', async () => {
      const repo = {
        findChannelProject: jest.fn(async () => ({
          key: 'atlas-api',
          name: 'atlas-api',
          members: [{ memberId: 'owner-1', lastActiveAt: '2026-08-12T10:00:00.000Z' }],
        })),
        findMembership: jest.fn(async () => null),
        // No Collab grant: every roster member here is native, which is
        // what this suite has always been asserting about.
        findProjectAccessStatus: jest.fn(async () => null),
        listChannelProjects: jest.fn(async () => []),
      };
      const withRepo = new ThreadAccess(
        users as never,
        teams as never,
        memberships as never,
        repo as never,
      );
      const key = `channel:project:${ORG}:atlas-api`;
      // A roster member walks in.
      await expect(
        asMember(() => withRepo.assertCanAccess('owner-1', key)),
      ).resolves.toBeUndefined();
      // A teammate of a roster member walks in — the manual-join door.
      teams.listTeammateIds.mockResolvedValue(new Set(['owner-1']));
      await expect(asMember(() => withRepo.assertCanAccess(ACTOR, key))).resolves.toBeUndefined();
      // A stranger does not.
      teams.listTeammateIds.mockResolvedValue(new Set<string>());
      await expect(asMember(() => withRepo.assertCanAccess(ACTOR, key))).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      // ...unless they ever belonged: a membership row never evicts.
      repo.findMembership.mockResolvedValue({ userId: ACTOR, threadKey: key } as never);
      await expect(asMember(() => withRepo.assertCanAccess(ACTOR, key))).resolves.toBeUndefined();
      // Another org's key refuses whatever the roster says.
      await expect(
        asMember(() => withRepo.assertCanAccess('owner-1', 'channel:project:other-org:atlas-api')),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('without a project directory every project channel refuses — the safe default', async () => {
      await expect(
        asMember(() => access.assertCanAccess(ACTOR, `channel:project:${ORG}:atlas-api`)),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('a member the actor cannot see neither spawns a room nor moves its clock', async () => {
      // hideFromPeers lands here as absence from listTeammateIds. The roster
      // itself stays complete — managers and staff still see the true picture
      // — but for THIS actor the room must behave as if the hidden person
      // were not on it: no room from their activity, no recency from it.
      const hourAgo = new Date(Date.now() - 3600e3).toISOString();
      const justNow = new Date(Date.now() - 60e3).toISOString();
      const repo = {
        findChannelProject: jest.fn(async () => null),
        findMembership: jest.fn(async () => null),
        // No Collab grant: every roster member here is native, which is
        // what this suite has always been asserting about.
        findProjectAccessStatus: jest.fn(async () => null),
        listChannelProjects: jest.fn(async () => [
          {
            key: 'atlas-api',
            name: 'atlas-api',
            members: [
              { memberId: ACTOR, lastActiveAt: hourAgo },
              { memberId: 'hidden-1', lastActiveAt: justNow },
            ],
          },
        ]),
      };
      const withRepo = new ThreadAccess(
        users as never,
        teams as never,
        memberships as never,
        repo as never,
      );
      // Invisible colleague: only the actor is visible-active, so no room.
      teams.listTeammateIds.mockResolvedValue(new Set<string>());
      const closed = await asMember(() => withRepo.listChannelsFor(ACTOR));
      expect(closed.some((c) => c.threadKey.startsWith('channel:project:'))).toBe(false);
      // The same colleague visible: the room appears, and its lastWorkAt is
      // their newest instant, hour-quantized.
      teams.listTeammateIds.mockResolvedValue(new Set(['hidden-1']));
      const open = await asMember(() => withRepo.listChannelsFor(ACTOR));
      const room = open.find((c) => c.threadKey === `channel:project:${ORG}:atlas-api`);
      expect(room).toBeDefined();
      expect(Date.parse(room!.lastWorkAt!) % 3600e3).toBe(0);
      // Staff sees every roster whatever the teammate graph says.
      const admin = await runInOrg({ orgId: ORG, userId: ACTOR, role: 'admin' }, () =>
        withRepo.listChannelsFor(ACTOR, 'admin' as OrgRole),
      );
      expect(admin.some((c) => c.threadKey === `channel:project:${ORG}:atlas-api`)).toBe(true);
    });

    it('lastWorkByMember carries only people the actor may see', async () => {
      const at = new Date(Date.now() - 3600e3).toISOString();
      const repo = {
        findChannelProject: jest.fn(async () => null),
        findMembership: jest.fn(async () => null),
        // No Collab grant: every roster member here is native, which is
        // what this suite has always been asserting about.
        findProjectAccessStatus: jest.fn(async () => null),
        listChannelProjects: jest.fn(async () => [
          {
            key: 'atlas-api',
            name: 'atlas-api',
            members: [
              { memberId: ACTOR, lastActiveAt: at },
              { memberId: 'vis-1', lastActiveAt: at },
              { memberId: 'hidden-1', lastActiveAt: at },
            ],
          },
        ]),
      };
      const withRepo = new ThreadAccess(
        users as never,
        teams as never,
        memberships as never,
        repo as never,
      );
      teams.listTeammateIds.mockResolvedValue(new Set(['vis-1']));
      const map = await asMember(() => withRepo.lastWorkByMember(ACTOR));
      expect(map.has(ACTOR)).toBe(true);
      expect(map.has('vis-1')).toBe(true);
      expect(map.has('hidden-1')).toBe(false);
    });

    it('opens a teammate-owned session thread — the work-visibility rule', async () => {
      teams.listTeammateIds.mockResolvedValue(new Set(['owner-1']));
      await expect(
        access.assertCanAccess(ACTOR, sessionThreadKey('owner-1', 's-1')),
      ).resolves.toBeUndefined();
    });

    it('the owner always reaches their own session thread', async () => {
      await expect(
        access.assertCanAccess(ACTOR, sessionThreadKey(ACTOR, 's-1')),
      ).resolves.toBeUndefined();
    });

    it("refuses a stranger's session thread and a malformed key uniformly", async () => {
      // Denial never depends on the session existing — a probe learns nothing.
      await expect(
        access.assertCanAccess(ACTOR, sessionThreadKey('stranger', 's-1')),
      ).rejects.toBeInstanceOf(ForbiddenException);
      await expect(access.assertCanAccess(ACTOR, 'session:s-1')).rejects.toBeInstanceOf(
        ForbiddenException,
      );
    });
  });

  describe('listChannelMemberIds — the members panel', () => {
    const roster = [
      { userId: ACTOR, role: 'member' as OrgRole },
      { userId: 'lead-1', role: 'admin' as OrgRole },
      { userId: 'owner-1', role: 'owner' as OrgRole },
      { userId: 'peer-1', role: 'member' as OrgRole },
      { userId: 'stranger-1', role: 'member' as OrgRole },
    ];
    const withRoster = () => memberships.listForOrg.mockResolvedValue(roster as never);

    it('project channel: only project members the actor can see, tagged with org role', async () => {
      withRoster();
      const repo = {
        findChannelProject: jest.fn(async () => ({
          key: 'atlas-api',
          name: 'atlas-api',
          members: [
            { memberId: 'owner-1', lastActiveAt: '2026-08-12T10:00:00.000Z' },
            { memberId: 'stranger-1', lastActiveAt: '2026-08-12T10:00:00.000Z' },
          ],
        })),
        findMembership: jest.fn(async () => null),
        // No Collab grant: every roster member here is native, which is
        // what this suite has always been asserting about.
        findProjectAccessStatus: jest.fn(async () => null),
        listChannelProjects: jest.fn(async () => []),
      };
      const withRepo = new ThreadAccess(
        users as never,
        teams as never,
        memberships as never,
        repo as never,
      );
      // Shares the room with owner-1 only; stranger-1 is invisible to the actor.
      teams.listTeammateIds.mockResolvedValue(new Set([ACTOR, 'owner-1']));
      const rows = await asMember(() =>
        withRepo.listChannelMemberIds(ACTOR, `channel:project:${ORG}:atlas-api`),
      );
      expect(rows.map((r) => r.userId)).toEqual(['owner-1']);
      expect(rows[0].role).toBe('owner');
    });

    it('#general: staff see the whole roster, a plain member sees only teammates', async () => {
      withRoster();
      const all = await asAdmin(() => access.listChannelMemberIds(ACTOR, orgChannelKey(ORG)));
      expect(all.map((r) => r.userId).sort()).toEqual(
        [ACTOR, 'lead-1', 'owner-1', 'peer-1', 'stranger-1'].sort(),
      );
      expect(all.find((r) => r.userId === 'lead-1')?.role).toBe('admin');

      teams.listTeammateIds.mockResolvedValue(new Set([ACTOR, 'peer-1']));
      const mine = await asMember(() => access.listChannelMemberIds(ACTOR, orgChannelKey(ORG)));
      expect(mine.map((r) => r.userId).sort()).toEqual([ACTOR, 'peer-1'].sort());
    });

    it('managers channel: org staff plus every team-manager', async () => {
      withRoster();
      teams.listForActor.mockResolvedValue([
        {
          id: 't',
          members: [
            { userId: 'peer-1', role: 'manager' },
            { userId: ACTOR, role: 'member' },
          ],
        },
      ] as never);
      const rows = await asAdmin(() => access.listChannelMemberIds(ACTOR, managersChannelKey(ORG)));
      // owner-1 and lead-1 are org staff; peer-1 is a team manager.
      expect(rows.map((r) => r.userId).sort()).toEqual(['lead-1', 'owner-1', 'peer-1'].sort());
    });

    it('a hidden member never leaks — absent from teammates, absent from the list', async () => {
      withRoster();
      teams.listTeammateIds.mockResolvedValue(new Set([ACTOR]));
      const rows = await asMember(() => access.listChannelMemberIds(ACTOR, orgChannelKey(ORG)));
      expect(rows.map((r) => r.userId)).toEqual([ACTOR]);
    });
  });
});
