import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { AppConfigService } from '../config/config.service.js';
import { AccountsStore } from './accounts.store.js';
import { GoogleOAuthService } from './google-oauth.service.js';
import { TokenCryptoService } from './token-crypto.service.js';

const HEX_KEY = '0'.repeat(64);

function configService(over: Partial<Record<string, unknown>> = {}): AppConfigService {
  const google = {
    clientId: 'client-abc',
    clientSecret: 'secret-xyz',
    redirectUri: 'http://localhost:3000/api/gmail/oauth/callback',
    frontendOrigin: 'http://localhost:5173',
    scopes: ['https://www.googleapis.com/auth/gmail.readonly'],
    tokenEncryptionKey: HEX_KEY,
    ...over,
  };
  return {
    google,
    isGoogleConfigured: () =>
      Boolean(
        google.clientId && google.clientSecret && google.redirectUri && google.tokenEncryptionKey,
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

describe('GoogleOAuthService', () => {
  let accounts: AccountsStore;
  let crypto: TokenCryptoService;

  beforeEach(() => {
    accounts = new AccountsStore();
    crypto = new TokenCryptoService(configService());
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('builds an auth URL with offline access + consent and the configured scope/state', () => {
    const svc = new GoogleOAuthService(configService(), accounts, crypto);
    const url = new URL(svc.buildAuthUrl('state-123'));
    expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(url.searchParams.get('client_id')).toBe('client-abc');
    expect(url.searchParams.get('access_type')).toBe('offline');
    expect(url.searchParams.get('prompt')).toBe('select_account consent');
    expect(url.searchParams.get('scope')).toBe('https://www.googleapis.com/auth/gmail.readonly');
    expect(url.searchParams.get('state')).toBe('state-123');
  });

  it('throws 503 when the integration is unconfigured', () => {
    const svc = new GoogleOAuthService(configService({ clientId: '' }), accounts, crypto);
    expect(() => svc.buildAuthUrl('s')).toThrow(ServiceUnavailableException);
  });

  it('reports an unconfigured snapshot without leaking secrets', () => {
    const svc = new GoogleOAuthService(configService({ clientSecret: '' }), accounts, crypto);
    const snap = svc.getConfigSnapshot();
    expect(snap.isConfigured).toBe(false);
    expect(snap.clientSecretSet).toBe(false);
    expect(snap.clientId).not.toContain('secret');
  });

  it('stores the refresh token encrypted, never in plaintext', async () => {
    const svc = new GoogleOAuthService(configService(), accounts, crypto);
    await svc.saveAccount({
      email: 'jane@gmail.com',
      userId: 'u1',
      refreshToken: 'plaintext-refresh',
      accessToken: 'at',
      accessTokenExpiresAt: Date.now() + 60_000,
      scope: 'scope',
    });
    const row = await accounts.findByUserAndEmail('u1', 'jane@gmail.com');
    expect(row?.refreshTokenEnc).not.toContain('plaintext-refresh');
    expect(crypto.decrypt(row!.refreshTokenEnc)).toBe('plaintext-refresh');
  });

  it('retires the account row when refresh returns invalid_grant', async () => {
    const svc = new GoogleOAuthService(configService(), accounts, crypto);
    await svc.saveAccount({
      email: 'jane@gmail.com',
      userId: 'u1',
      refreshToken: 'dead-token',
      accessToken: 'at',
      accessTokenExpiresAt: Date.now() - 1,
      scope: 'scope',
    });
    mockFetchOnce(400, 'invalid_grant: token revoked');
    await expect(svc.refreshAccessToken('u1', 'jane@gmail.com')).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(await accounts.findByUserAndEmail('u1', 'jane@gmail.com')).toBeNull();
  });

  it('refreshes and persists a new access token on success', async () => {
    const svc = new GoogleOAuthService(configService(), accounts, crypto);
    await svc.saveAccount({
      email: 'jane@gmail.com',
      userId: 'u1',
      refreshToken: 'good-token',
      accessToken: 'old-at',
      accessTokenExpiresAt: Date.now() - 1,
      scope: 'scope',
    });
    mockFetchOnce(200, { access_token: 'new-at', expires_in: 3600 });
    const token = await svc.getValidAccessToken('u1', 'jane@gmail.com');
    expect(token).toBe('new-at');
    expect((await accounts.findByUserAndEmail('u1', 'jane@gmail.com'))?.accessToken).toBe('new-at');
  });
});
