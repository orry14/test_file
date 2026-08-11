import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { AppConfigService } from '../config/config.service.js';
import { BitbucketAccountsStore } from './bitbucket-accounts.store.js';
import { BitbucketOAuthService } from './bitbucket-oauth.service.js';
import { BitbucketTokenCryptoService } from './bitbucket-token-crypto.service.js';
import type { BitbucketWorkspace } from './bitbucket.types.js';

const HEX_KEY = '0'.repeat(64);

function configService(over: Partial<Record<string, unknown>> = {}): AppConfigService {
  const bitbucket = {
    clientId: 'consumer-key',
    clientSecret: 'consumer-secret',
    redirectUri: 'http://localhost:3000/api/bitbucket/oauth/callback',
    frontendOrigin: 'http://localhost:5173',
    scopes: ['account', 'repository', 'pullrequest'],
    tokenEncryptionKey: HEX_KEY,
    ...over,
  };
  return {
    bitbucket,
    isBitbucketConfigured: () =>
      Boolean(
        bitbucket.clientId &&
        bitbucket.clientSecret &&
        bitbucket.redirectUri &&
        bitbucket.tokenEncryptionKey,
      ),
  } as unknown as AppConfigService;
}

function mockFetchOnce(status: number, body: unknown): void {
  global.fetch = jest.fn(async () => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  })) as unknown as typeof fetch;
}

const WORKSPACES: BitbucketWorkspace[] = [{ slug: 'acme', name: 'Acme', uuid: '{ws-1}' }];

describe('BitbucketOAuthService', () => {
  let accounts: BitbucketAccountsStore;
  let crypto: BitbucketTokenCryptoService;

  beforeEach(() => {
    accounts = new BitbucketAccountsStore();
    crypto = new BitbucketTokenCryptoService(configService());
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('builds an auth URL with the configured scope, redirect, and state', () => {
    const svc = new BitbucketOAuthService(configService(), accounts, crypto);
    const url = new URL(svc.buildAuthUrl('state-123'));
    expect(url.origin + url.pathname).toBe('https://bitbucket.org/site/oauth2/authorize');
    expect(url.searchParams.get('client_id')).toBe('consumer-key');
    expect(url.searchParams.get('response_type')).toBe('code');
    expect(url.searchParams.get('scope')).toContain('repository');
    expect(url.searchParams.get('state')).toBe('state-123');
  });

  it('throws 503 when the integration is unconfigured', () => {
    const svc = new BitbucketOAuthService(configService({ clientId: '' }), accounts, crypto);
    expect(() => svc.buildAuthUrl('s')).toThrow(ServiceUnavailableException);
  });

  it('stores the refresh token encrypted, never in plaintext', async () => {
    const svc = new BitbucketOAuthService(configService(), accounts, crypto);
    await svc.saveAccount({
      accountId: 'acc-1',
      userId: 'u1',
      username: 'jsmith',
      displayName: 'Jane Smith',
      workspaces: WORKSPACES,
      refreshToken: 'plaintext-refresh',
      accessToken: 'at',
      accessTokenExpiresAt: Date.now() + 60_000,
      scope: 'repository',
    });
    const row = await accounts.findByAccountId('acc-1');
    expect(row?.refreshTokenEnc).not.toContain('plaintext-refresh');
    expect(crypto.decrypt(row!.refreshTokenEnc)).toBe('plaintext-refresh');
  });

  it('refreshes and persists a new access token, keeping the old refresh token when none returned', async () => {
    const svc = new BitbucketOAuthService(configService(), accounts, crypto);
    await svc.saveAccount({
      accountId: 'acc-1',
      userId: 'u1',
      username: 'jsmith',
      displayName: 'Jane Smith',
      workspaces: WORKSPACES,
      refreshToken: 'keep-me',
      accessToken: 'old-at',
      accessTokenExpiresAt: Date.now() - 1,
      scope: 'repository',
    });
    mockFetchOnce(200, { access_token: 'new-at', expires_in: 7200 });
    const token = await svc.getValidAccessToken('acc-1');
    expect(token).toBe('new-at');
    const row = await accounts.findByAccountId('acc-1');
    expect(row?.accessToken).toBe('new-at');
    // No refresh_token in the response → the stored one is preserved.
    expect(crypto.decrypt(row!.refreshTokenEnc)).toBe('keep-me');
  });

  it('resolves the account owning a given workspace, and rejects unknown ones', async () => {
    const svc = new BitbucketOAuthService(configService(), accounts, crypto);
    await svc.saveAccount({
      accountId: 'acc-1',
      userId: 'u1',
      username: 'jsmith',
      displayName: 'Jane Smith',
      workspaces: WORKSPACES,
      refreshToken: 'r',
      accessToken: 'at',
      accessTokenExpiresAt: Date.now() + 60_000,
      scope: 'repository',
    });
    expect((await svc.getAccountForWorkspace('u1', 'acme'))?.accountId).toBe('acc-1');
    expect(await svc.getAccountForWorkspace('u1', 'other')).toBeNull();
    expect(await svc.getAccountForWorkspace('other-user', 'acme')).toBeNull();
  });

  it('throws when refreshing an unknown account', async () => {
    const svc = new BitbucketOAuthService(configService(), accounts, crypto);
    await expect(svc.refreshAccessToken('nope')).rejects.toBeInstanceOf(UnauthorizedException);
  });
});
