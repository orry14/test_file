import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { AppConfigService } from '../config/config.service.js';
import { JiraAccountsStore } from './jira-accounts.store.js';
import { JiraOAuthService } from './jira-oauth.service.js';
import { JiraTokenCryptoService } from './jira-token-crypto.service.js';
import type { JiraResource } from './jira.types.js';

const HEX_KEY = '0'.repeat(64);

function configService(over: Partial<Record<string, unknown>> = {}): AppConfigService {
  const jira = {
    clientId: 'client-abc',
    clientSecret: 'secret-xyz',
    redirectUri: 'http://localhost:3000/api/jira/oauth/callback',
    frontendOrigin: 'http://localhost:5173',
    scopes: ['read:jira-work', 'write:jira-work', 'read:jira-user', 'offline_access'],
    tokenEncryptionKey: HEX_KEY,
    ...over,
  };
  return {
    jira,
    isJiraConfigured: () =>
      Boolean(jira.clientId && jira.clientSecret && jira.redirectUri && jira.tokenEncryptionKey),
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

const RESOURCES: JiraResource[] = [
  { id: 'cloud-1', name: 'acme', url: 'https://acme.atlassian.net', scopes: [] },
];

describe('JiraOAuthService', () => {
  let accounts: JiraAccountsStore;
  let crypto: JiraTokenCryptoService;

  beforeEach(() => {
    accounts = new JiraAccountsStore();
    crypto = new JiraTokenCryptoService(configService());
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('builds an auth URL with audience, consent, and the configured scope/state', () => {
    const svc = new JiraOAuthService(configService(), accounts, crypto);
    const url = new URL(svc.buildAuthUrl('state-123'));
    expect(url.origin + url.pathname).toBe('https://auth.atlassian.com/authorize');
    expect(url.searchParams.get('audience')).toBe('api.atlassian.com');
    expect(url.searchParams.get('prompt')).toBe('consent');
    expect(url.searchParams.get('client_id')).toBe('client-abc');
    expect(url.searchParams.get('scope')).toContain('read:jira-work');
    expect(url.searchParams.get('state')).toBe('state-123');
  });

  it('throws 503 when the integration is unconfigured', () => {
    const svc = new JiraOAuthService(configService({ clientId: '' }), accounts, crypto);
    expect(() => svc.buildAuthUrl('s')).toThrow(ServiceUnavailableException);
  });

  it('stores the refresh token encrypted, never in plaintext', async () => {
    const svc = new JiraOAuthService(configService(), accounts, crypto);
    await svc.saveAccount({
      accountId: 'acc-1',
      userId: 'u1',
      email: 'jane@acme.com',
      name: 'Jane',
      resources: RESOURCES,
      refreshToken: 'plaintext-refresh',
      accessToken: 'at',
      accessTokenExpiresAt: Date.now() + 60_000,
      scope: 'read:jira-work',
    });
    const row = await accounts.findByAccountId('acc-1');
    expect(row?.refreshTokenEnc).not.toContain('plaintext-refresh');
    expect(crypto.decrypt(row!.refreshTokenEnc)).toBe('plaintext-refresh');
  });

  it('persists a rotated refresh token when Atlassian returns one', async () => {
    const svc = new JiraOAuthService(configService(), accounts, crypto);
    await svc.saveAccount({
      accountId: 'acc-1',
      userId: 'u1',
      email: 'jane@acme.com',
      name: 'Jane',
      resources: RESOURCES,
      refreshToken: 'old-refresh',
      accessToken: 'old-at',
      accessTokenExpiresAt: Date.now() - 1,
      scope: 'read:jira-work',
    });
    mockFetchOnce(200, {
      access_token: 'new-at',
      expires_in: 3600,
      refresh_token: 'rotated-refresh',
    });
    const token = await svc.refreshAccessToken('acc-1');
    expect(token).toBe('new-at');
    const row = await accounts.findByAccountId('acc-1');
    expect(crypto.decrypt(row!.refreshTokenEnc)).toBe('rotated-refresh');
  });

  it('resolves the account owning a given cloudId, and rejects unknown sites', async () => {
    const svc = new JiraOAuthService(configService(), accounts, crypto);
    await svc.saveAccount({
      accountId: 'acc-1',
      userId: 'u1',
      email: 'jane@acme.com',
      name: 'Jane',
      resources: RESOURCES,
      refreshToken: 'r',
      accessToken: 'at',
      accessTokenExpiresAt: Date.now() + 60_000,
      scope: 'read:jira-work',
    });
    expect((await svc.getAccountForCloudId('u1', 'cloud-1'))?.accountId).toBe('acc-1');
    expect(await svc.getAccountForCloudId('u1', 'cloud-unknown')).toBeNull();
    expect(await svc.getAccountForCloudId('other-user', 'cloud-1')).toBeNull();
  });

  it('throws when refreshing an unknown account', async () => {
    const svc = new JiraOAuthService(configService(), accounts, crypto);
    await expect(svc.refreshAccessToken('nope')).rejects.toBeInstanceOf(UnauthorizedException);
  });
});
