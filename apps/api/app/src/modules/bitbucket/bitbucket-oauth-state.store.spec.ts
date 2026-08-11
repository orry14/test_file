import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { BitbucketOAuthStateStore } from './bitbucket-oauth-state.store.js';

describe('BitbucketOAuthStateStore', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('issues an opaque token and resolves it back to the userId', async () => {
    const store = new BitbucketOAuthStateStore();
    const state = await store.issue('user-1');
    expect(state).toMatch(/^[0-9a-f]{32}$/);
    expect(await store.consume(state)).toBe('user-1');
  });

  it('is single-use — a second consume returns null', async () => {
    const store = new BitbucketOAuthStateStore();
    const state = await store.issue('user-1');
    expect(await store.consume(state)).toBe('user-1');
    expect(await store.consume(state)).toBeNull();
  });

  it('returns null for unknown or missing state', async () => {
    const store = new BitbucketOAuthStateStore();
    expect(await store.consume('deadbeef')).toBeNull();
    expect(await store.consume(undefined)).toBeNull();
  });

  it('expires state after the TTL', async () => {
    const store = new BitbucketOAuthStateStore();
    const now = 1_000_000;
    jest.spyOn(Date, 'now').mockReturnValue(now);
    const state = await store.issue('user-1');
    jest.spyOn(Date, 'now').mockReturnValue(now + 11 * 60 * 1000);
    expect(await store.consume(state)).toBeNull();
  });
});
