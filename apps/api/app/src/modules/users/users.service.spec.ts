import { beforeEach, describe, expect, it } from '@jest/globals';
import { runInOrg } from '../../common/context/org-context.js';
import type { AppConfigService } from '../config/config.service.js';
import type { MembershipsRepository } from '../orgs/memberships.repository.js';
import type { OrgRole } from '../orgs/orgs.types.js';
import { UsersRepository } from './users.repository.js';
import { UsersService } from './users.service.js';
import type { User } from './users.types.js';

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

describe('UsersService — reporting hierarchy', () => {
  let repo: UsersRepository;
  let service: UsersService;

  beforeEach(async () => {
    repo = new UsersRepository();
    // Not exercised by any of the methods under test — cast rather than build a full fake.
    service = new UsersService(repo, {} as AppConfigService);
    await repo.create(user('edo'));
    await repo.create(user('abhi'));
    await repo.create(user('rj'));
    await repo.create(user('intern'));
  });

  it('assigns a manager', async () => {
    const updated = await service.setManager('abhi', 'edo');
    expect(updated.managerId).toBe('edo');
  });

  it('clears a manager with null', async () => {
    await service.setManager('abhi', 'edo');
    const updated = await service.setManager('abhi', null);
    expect(updated.managerId).toBeNull();
  });

  it('rejects self-assignment', async () => {
    await expect(service.setManager('abhi', 'abhi')).rejects.toThrow(
      'A user cannot be their own manager',
    );
  });

  it('rejects a direct cycle (A manages B, B manages A)', async () => {
    await service.setManager('rj', 'abhi'); // rj reports to abhi
    await expect(service.setManager('abhi', 'rj')).rejects.toThrow(/reporting cycle/);
  });

  it('rejects an indirect cycle several levels deep', async () => {
    await service.setManager('abhi', 'edo'); // abhi -> edo
    await service.setManager('rj', 'abhi'); // rj -> abhi -> edo
    await service.setManager('intern', 'rj'); // intern -> rj -> abhi -> edo
    // Making edo report (even indirectly) into someone under them is a cycle.
    await expect(service.setManager('edo', 'intern')).rejects.toThrow(/reporting cycle/);
  });

  it('404s when the target user does not exist', async () => {
    await expect(service.setManager('ghost', 'edo')).rejects.toThrow('User ghost not found');
  });

  it('404s when the proposed manager does not exist', async () => {
    await expect(service.setManager('abhi', 'ghost')).rejects.toThrow('User ghost not found');
  });

  it('lists direct reports — one level down only', async () => {
    await service.setManager('abhi', 'edo');
    await service.setManager('rj', 'abhi');
    await service.setManager('intern', 'rj');

    const edoReports = await service.listDirectReports('edo');
    expect(edoReports.map((u) => u.id)).toEqual(['abhi']);

    const abhiReports = await service.listDirectReports('abhi');
    expect(abhiReports.map((u) => u.id)).toEqual(['rj']);
  });

  it('counts the whole subtree, not just direct reports', async () => {
    await service.setManager('abhi', 'edo');
    await service.setManager('rj', 'abhi');
    await service.setManager('intern', 'rj');

    expect(await service.getSubtreeCount('edo')).toBe(3); // abhi, rj, intern
    expect(await service.getSubtreeCount('abhi')).toBe(2); // rj, intern
    expect(await service.getSubtreeCount('rj')).toBe(1); // intern
    expect(await service.getSubtreeCount('intern')).toBe(0); // leaf
  });

  it('a reassignment away from an old manager updates direct-reports both ways', async () => {
    await service.setManager('rj', 'abhi');
    expect((await service.listDirectReports('abhi')).map((u) => u.id)).toEqual(['rj']);

    await service.setManager('rj', 'edo'); // rj moves from abhi to edo
    expect((await service.listDirectReports('abhi')).map((u) => u.id)).toEqual([]);
    expect((await service.listDirectReports('edo')).map((u) => u.id)).toEqual(['rj']);
  });
});

describe('UsersService — hideFromPeers must not fail open', () => {
  it('asks the store for hidden users instead of scanning the roster', async () => {
    // The old shape listed every user and filtered in JS. queryDocs is capped
    // at DEFAULT_PAGE_SIZE, so past that many users the tail was absent and
    // anyone in it silently became VISIBLE to their teammates again — a
    // privacy control failing in the unsafe direction. It must be a filtered
    // read, so the page cap can never truncate the answer.
    const repo = new UsersRepository();
    const service = new UsersService(repo, {} as AppConfigService);
    let scannedWholeRoster = false;
    repo.listForAdmin = async () => {
      scannedWholeRoster = true;
      return [];
    };
    repo.listHiddenFromPeerIds = async () => new Set(['hidden-1', 'hidden-2']);

    const hidden = await service.listHiddenFromPeers();

    expect([...hidden].sort()).toEqual(['hidden-1', 'hidden-2']);
    expect(scannedWholeRoster).toBe(false);
  });

  it('reads many users in one call rather than one at a time', async () => {
    const repo = new UsersRepository();
    const service = new UsersService(repo, {} as AppConfigService);
    let calls = 0;
    repo.findByIds = async (ids: string[]) => {
      calls++;
      return ids.map((id) => ({ id, email: `${id}@x.com` }) as never);
    };

    const found = await service.findManyByIds(['a', 'b', 'c']);

    expect(calls).toBe(1);
    expect(found.size).toBe(3);
    expect(found.get('b')?.email).toBe('b@x.com');
  });
});

/**
 * The admin roster badge must follow the per-org MEMBERSHIP role — the thing
 * authorization actually reads — not the legacy global `User.role` that the
 * dropdown used to write and nothing consults. Same person can be an admin in
 * one org and a plain member in another, so the display is org-scoped.
 */
describe('UsersService — roster reports the membership role, not legacy User.role', () => {
  const inOrg = <T>(fn: () => Promise<T>): Promise<T> =>
    runInOrg({ orgId: 'org-1', userId: 'admin', role: 'owner' }, fn);

  const memberships = (roleByUser: Record<string, OrgRole>): MembershipsRepository =>
    ({
      listForOrg: async () =>
        Object.entries(roleByUser).map(([userId, role]) => ({
          id: `m-${userId}`,
          orgId: 'org-1',
          userId,
          email: `${userId}@example.com`,
          role,
          status: 'active',
          joinedAt: '2026-01-01T00:00:00.000Z',
        })),
    }) as unknown as MembershipsRepository;

  it('an owner or admin membership reads as admin; a member wins over a stale legacy admin', async () => {
    const repo = new UsersRepository();
    await repo.create(user('boss', { role: 'member' })); // legacy member, but org owner
    await repo.create(user('lead', { role: 'member' })); // legacy member, but org admin
    await repo.create(user('plain', { role: 'admin' })); // stale legacy admin, org member
    const service = new UsersService(
      repo,
      {} as AppConfigService,
      memberships({ boss: 'owner', lead: 'admin', plain: 'member' }),
    );

    for (const roster of [
      await inOrg(() => service.listAssignable()),
      await inOrg(() => service.listForAdmin()),
    ]) {
      const byId = new Map(roster.map((u) => [u.id, u.role]));
      expect(byId.get('boss')).toBe('admin');
      expect(byId.get('lead')).toBe('admin');
      expect(byId.get('plain')).toBe('member');
    }
  });
});
