import { beforeEach, describe, expect, it } from '@jest/globals';
import { JiraAccountsStore } from './jira-accounts.store.js';
import type { JiraAccount } from './jira.types.js';

function account(over: Partial<JiraAccount> = {}): JiraAccount {
  return {
    accountId: 'acc-1',
    userId: 'user-1',
    email: 'jane@acme.com',
    name: 'Jane',
    resources: [{ id: 'cloud-1', name: 'acme', url: 'https://acme.atlassian.net', scopes: [] }],
    refreshTokenEnc: 'enc',
    accessToken: 'at',
    accessTokenExpiresAt: Date.now() + 60_000,
    scope: 'read:jira-work',
    connectedAt: '2026-01-01T00:00:00.000Z',
    ...over,
  };
}

describe('JiraAccountsStore', () => {
  let store: JiraAccountsStore;

  beforeEach(() => {
    store = new JiraAccountsStore();
  });

  it('upserts and finds by accountId', async () => {
    await store.upsert(account());
    expect((await store.findByAccountId('acc-1'))?.email).toBe('jane@acme.com');
    expect(await store.findByAccountId('missing')).toBeNull();
  });

  it('overwrites tokens + resources on re-upsert of the same accountId', async () => {
    await store.upsert(account({ accessToken: 'old' }));
    await store.upsert(account({ accessToken: 'new' }));
    expect((await store.findByAccountId('acc-1'))?.accessToken).toBe('new');
  });

  it('lists and counts accounts by user', async () => {
    await store.upsert(account({ accountId: 'a', userId: 'u1' }));
    await store.upsert(account({ accountId: 'b', userId: 'u1' }));
    await store.upsert(account({ accountId: 'c', userId: 'u2' }));
    expect((await store.findByUser('u1')).map((a) => a.accountId).sort()).toEqual(['a', 'b']);
    expect(await store.countByUser('u1')).toBe(2);
    expect(await store.countByUser('u2')).toBe(1);
  });

  it('deletes by accountId', async () => {
    await store.upsert(account());
    await store.delete('acc-1');
    expect(await store.findByAccountId('acc-1')).toBeNull();
  });

  it('listAllUserIds returns each connected user once', async () => {
    expect(await store.listAllUserIds()).toEqual([]);
    await store.upsert(account({ accountId: 'a', userId: 'u1' }));
    await store.upsert(account({ accountId: 'b', userId: 'u1' }));
    await store.upsert(account({ accountId: 'c', userId: 'u2' }));
    expect((await store.listAllUserIds()).sort()).toEqual(['u1', 'u2']);
  });
});
