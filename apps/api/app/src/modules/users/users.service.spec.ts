import { beforeEach, describe, expect, it } from '@jest/globals';
import type { AppConfigService } from '../config/config.service.js';
import { UsersRepository } from './users.repository.js';
import { UsersService } from './users.service.js';
import type { User } from './users.types.js';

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
