import { beforeEach, describe, expect, it } from '@jest/globals';
import { AccountsStore } from './accounts.store.js';
import type { ConnectedAccount } from './gmail.types.js';

function account(over: Partial<ConnectedAccount> = {}): ConnectedAccount {
  return {
    email: 'jane@gmail.com',
    userId: 'user-1',
    refreshTokenEnc: 'enc',
    accessToken: 'at',
    accessTokenExpiresAt: Date.now() + 60_000,
    scope: 'scope',
    ...over,
  };
}

describe('AccountsStore', () => {
  let store: AccountsStore;

  beforeEach(() => {
    store = new AccountsStore();
  });

  it('upserts and finds by email, case-insensitively', async () => {
    await store.upsert(account({ email: 'Jane@Gmail.com' }));
    expect((await store.findByEmail('jane@gmail.com'))?.userId).toBe('user-1');
    expect(await store.findByEmail('JANE@GMAIL.COM')).not.toBeNull();
  });

  it('overwrites tokens on re-upsert of the same (email, userId)', async () => {
    await store.upsert(account({ accessToken: 'old' }));
    await store.upsert(account({ accessToken: 'new' }));
    expect((await store.findByEmail('jane@gmail.com'))?.accessToken).toBe('new');
  });

  it('keeps separate rows when two users connect the same email', async () => {
    await store.upsert(account({ userId: 'u1', accessToken: 'a' }));
    await store.upsert(account({ userId: 'u2', accessToken: 'b' }));
    expect((await store.findByUserAndEmail('u1', 'jane@gmail.com'))?.accessToken).toBe('a');
    expect((await store.findByUserAndEmail('u2', 'jane@gmail.com'))?.accessToken).toBe('b');
    expect((await store.findByUser('u1')).length).toBe(1);
    expect((await store.findByUser('u2')).length).toBe(1);
  });

  it('lists and counts accounts by user', async () => {
    await store.upsert(account({ email: 'a@gmail.com', userId: 'u1' }));
    await store.upsert(account({ email: 'b@gmail.com', userId: 'u1' }));
    await store.upsert(account({ email: 'c@gmail.com', userId: 'u2' }));
    expect((await store.findByUser('u1')).map((a) => a.email).sort()).toEqual([
      'a@gmail.com',
      'b@gmail.com',
    ]);
    expect(await store.countByUser('u1')).toBe(2);
    expect(await store.countByUser('u2')).toBe(1);
  });

  it('deletes only the targeted user-scoped row', async () => {
    await store.upsert(account({ userId: 'u1' }));
    await store.upsert(account({ userId: 'u2' }));
    await store.delete('jane@gmail.com', 'u1');
    expect(await store.findByUserAndEmail('u1', 'jane@gmail.com')).toBeNull();
    expect(await store.findByUserAndEmail('u2', 'jane@gmail.com')).not.toBeNull();
  });

  it('returns null/0 for unknown lookups', async () => {
    expect(await store.findByEmail('nobody@gmail.com')).toBeNull();
    expect(await store.findByUserAndEmail('u1', 'nobody@gmail.com')).toBeNull();
    expect(await store.findByUser('ghost')).toEqual([]);
    expect(await store.countByUser('ghost')).toBe(0);
  });

  it('listAllUserIds returns each connected user once, even with multiple accounts', async () => {
    expect(await store.listAllUserIds()).toEqual([]);
    await store.upsert(account({ email: 'a@gmail.com', userId: 'u1' }));
    await store.upsert(account({ email: 'b@gmail.com', userId: 'u1' }));
    await store.upsert(account({ email: 'c@gmail.com', userId: 'u2' }));
    expect((await store.listAllUserIds()).sort()).toEqual(['u1', 'u2']);
  });
});
