import {
  Injectable,
  Logger,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { AppConfigService } from '../config/config.service.js';
import { BitbucketAccountsStore } from './bitbucket-accounts.store.js';
import { BitbucketTokenCryptoService } from './bitbucket-token-crypto.service.js';
import type {
  BitbucketAccount,
  BitbucketRawPage,
  BitbucketRawUser,
  BitbucketRawWorkspace,
  BitbucketTokenResponse,
  BitbucketWorkspace,
} from './bitbucket.types.js';

/** Refresh a token this many ms before its real expiry, to absorb clock skew. */
const EXPIRY_SKEW_MS = 30_000;

const BITBUCKET_AUTHORIZE_URL = 'https://bitbucket.org/site/oauth2/authorize';
const BITBUCKET_TOKEN_URL = 'https://bitbucket.org/site/oauth2/access_token';
const BITBUCKET_API_BASE = 'https://api.bitbucket.org/2.0';

interface BitbucketConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  frontendOrigin: string;
  scopes: string[];
}

function maskMiddle(s: string): string {
  if (!s) return '';
  if (s.length <= 12) return s;
  return `${s.slice(0, 6)}…${s.slice(-6)}`;
}

/**
 * Bitbucket Cloud OAuth 2.0 + connected-account management. Bitbucket uses its
 * own OAuth (bitbucket.org/site/oauth2), distinct from Atlassian's Jira 3LO:
 * tokens are exchanged form-encoded with HTTP Basic auth (consumer key/secret),
 * and there's no cloudId — the API is addressed by workspace slug.
 *
 * Identity flow:
 *   1. `/authorize` returns an authorization code.
 *   2. `exchangeCode` swaps it for access + refresh tokens.
 *   3. `fetchUser` returns the Atlassian accountId (our row key) + username/name.
 *   4. `fetchWorkspaces` lists the workspaces the account can reach.
 *
 * Config is resolved lazily: the app boots without Bitbucket configured, and
 * endpoints return 503 until `bitbucket.*` is filled in.
 */
@Injectable()
export class BitbucketOAuthService {
  private readonly logger = new Logger(BitbucketOAuthService.name);

  constructor(
    private readonly cfg: AppConfigService,
    private readonly accounts: BitbucketAccountsStore,
    private readonly crypto: BitbucketTokenCryptoService,
  ) {}

  getFrontendOrigin(): string {
    return this.config().frontendOrigin;
  }

  /** Non-secret diagnostic snapshot of the loaded config, for GET /bitbucket/connect. */
  getConfigSnapshot(): {
    isConfigured: boolean;
    clientId: string;
    clientSecretSet: boolean;
    redirectUri: string;
    frontendOrigin: string;
    tokenEncryptionKeySet: boolean;
  } {
    const b = this.cfg.bitbucket;
    return {
      isConfigured: this.cfg.isBitbucketConfigured(),
      clientId: maskMiddle(b.clientId),
      clientSecretSet: Boolean(b.clientSecret),
      redirectUri: b.redirectUri,
      frontendOrigin: b.frontendOrigin,
      tokenEncryptionKeySet: Boolean(b.tokenEncryptionKey),
    };
  }

  /**
   * Build the URL that kicks off Bitbucket's OAuth code flow. Bitbucket derives
   * granted scopes from the OAuth consumer config; we still pass `scope` to
   * request the read-only subset explicitly. `redirect_uri` is taken from the
   * consumer when omitted, but we send it for an exact match.
   */
  buildAuthUrl(state: string): string {
    const cfg = this.config();
    const params = new URLSearchParams({
      client_id: cfg.clientId,
      response_type: 'code',
      redirect_uri: cfg.redirectUri,
      scope: cfg.scopes.join(' '),
      state,
    });
    return `${BITBUCKET_AUTHORIZE_URL}?${params.toString()}`;
  }

  /** Exchange an authorization code for tokens (form-encoded + Basic auth). */
  async exchangeCode(code: string): Promise<BitbucketTokenResponse> {
    const cfg = this.config();
    const res = await fetch(BITBUCKET_TOKEN_URL, {
      method: 'POST',
      headers: {
        Authorization: this.basicAuth(cfg),
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: cfg.redirectUri,
      }).toString(),
    });
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`Token exchange failed (${res.status}): ${text}`);
    }
    return res.json() as Promise<BitbucketTokenResponse>;
  }

  /** Fetch the connected user's identity via /2.0/user (requires the `account` scope). */
  async fetchUser(accessToken: string): Promise<BitbucketRawUser> {
    const res = await fetch(`${BITBUCKET_API_BASE}/user`, {
      headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
    });
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`/user failed (${res.status}): ${text}`);
    }
    return res.json() as Promise<BitbucketRawUser>;
  }

  /**
   * List the workspaces the user is a member of. Paginated — we walk `next`
   * until exhausted so the account row captures every reachable workspace.
   */
  async fetchWorkspaces(accessToken: string): Promise<BitbucketWorkspace[]> {
    const out: BitbucketWorkspace[] = [];
    let url: string | undefined = `${BITBUCKET_API_BASE}/workspaces?pagelen=100`;
    while (url) {
      const res = await fetch(url, {
        headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
      });
      if (!res.ok) {
        const text = await res.text();
        throw new Error(`/workspaces failed (${res.status}): ${text}`);
      }
      const page = (await res.json()) as BitbucketRawPage<BitbucketRawWorkspace>;
      for (const w of page.values ?? []) {
        out.push({ slug: w.slug, name: w.name, uuid: w.uuid });
      }
      url = page.next;
    }
    return out;
  }

  // ---- Accounts ----------------------------------------------------------

  findAccount(accountId: string): Promise<BitbucketAccount | null> {
    return this.accounts.findByAccountId(accountId);
  }

  getAccountsForUser(userId: string): Promise<BitbucketAccount[]> {
    return this.accounts.findByUser(userId);
  }

  /**
   * Resolve the user's connected account that has access to the given workspace
   * slug. Returns null if the user has no such workspace — used by the read API
   * to authorise per-workspace access without trusting a caller-supplied
   * accountId.
   */
  async getAccountForWorkspace(userId: string, slug: string): Promise<BitbucketAccount | null> {
    const accounts = await this.getAccountsForUser(userId);
    return accounts.find((a) => a.workspaces.some((w) => w.slug === slug)) ?? null;
  }

  /** Persist/refresh a connected account, linked to a user. */
  async saveAccount(args: {
    accountId: string;
    userId: string;
    username: string;
    displayName: string;
    workspaces: BitbucketWorkspace[];
    refreshToken: string;
    accessToken: string;
    accessTokenExpiresAt: number;
    scope: string;
  }): Promise<BitbucketAccount> {
    const existing = await this.accounts.findByAccountId(args.accountId);
    return this.accounts.upsert({
      accountId: args.accountId,
      userId: args.userId,
      username: args.username,
      displayName: args.displayName,
      workspaces: args.workspaces,
      refreshTokenEnc: this.crypto.encrypt(args.refreshToken),
      accessToken: args.accessToken,
      accessTokenExpiresAt: args.accessTokenExpiresAt,
      scope: args.scope,
      connectedAt: existing?.connectedAt ?? new Date().toISOString(),
    });
  }

  /**
   * Use a stored refresh token to mint a new access token. Bitbucket refresh
   * tokens are reusable and usually not rotated, but we persist a new one when
   * the response happens to carry it.
   */
  async refreshAccessToken(accountId: string): Promise<string> {
    const cfg = this.config();
    const acct = await this.accounts.findByAccountId(accountId);
    if (!acct) throw new UnauthorizedException('Account not connected');
    const refreshToken = this.crypto.decrypt(acct.refreshTokenEnc);

    const res = await fetch(BITBUCKET_TOKEN_URL, {
      method: 'POST',
      headers: {
        Authorization: this.basicAuth(cfg),
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: refreshToken,
      }).toString(),
    });
    if (!res.ok) {
      const text = await res.text();
      throw new UnauthorizedException(`Refresh failed (${res.status}): ${text}`);
    }
    const data = (await res.json()) as BitbucketTokenResponse;
    await this.accounts.upsert({
      ...acct,
      accessToken: data.access_token,
      accessTokenExpiresAt: Date.now() + data.expires_in * 1000 - EXPIRY_SKEW_MS,
      refreshTokenEnc: data.refresh_token
        ? this.crypto.encrypt(data.refresh_token)
        : acct.refreshTokenEnc,
      scope: data.scopes ?? acct.scope,
    });
    return data.access_token;
  }

  /** Returns a valid (refreshed-if-needed) access token for the connected account. */
  async getValidAccessToken(accountId: string): Promise<string> {
    const acct = await this.accounts.findByAccountId(accountId);
    if (!acct) throw new UnauthorizedException('Account not connected');
    if (acct.accessToken && acct.accessTokenExpiresAt > Date.now()) {
      return acct.accessToken;
    }
    return this.refreshAccessToken(accountId);
  }

  /**
   * Forget a connected account. Bitbucket has no programmatic revocation
   * endpoint for OAuth tokens; the user can revoke access from their Atlassian
   * account settings. Returns the user's remaining account count.
   */
  async disconnectAccount(userId: string, accountId: string): Promise<number> {
    const acct = await this.accounts.findByAccountId(accountId);
    if (acct && acct.userId === userId) {
      await this.accounts.delete(accountId);
    }
    return this.accounts.countByUser(userId);
  }

  /** HTTP Basic auth header from the consumer key/secret. */
  private basicAuth(cfg: BitbucketConfig): string {
    const encoded = Buffer.from(`${cfg.clientId}:${cfg.clientSecret}`).toString('base64');
    return `Basic ${encoded}`;
  }

  /** Resolve the validated Bitbucket config, or 503 if the integration is unconfigured. */
  private config(): BitbucketConfig {
    if (!this.cfg.isBitbucketConfigured()) {
      throw new ServiceUnavailableException('Bitbucket integration is not configured');
    }
    const b = this.cfg.bitbucket;
    return {
      clientId: b.clientId,
      clientSecret: b.clientSecret,
      redirectUri: b.redirectUri,
      frontendOrigin: b.frontendOrigin,
      scopes: b.scopes,
    };
  }
}
