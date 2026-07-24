import {
  Injectable,
  Logger,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { AppConfigService } from '../config/config.service.js';
import { JiraAccountsStore } from './jira-accounts.store.js';
import { JiraTokenCryptoService } from './jira-token-crypto.service.js';
import type {
  JiraAccessibleResource,
  JiraAccount,
  JiraMe,
  JiraResource,
  JiraTokenResponse,
} from './jira.types.js';

/** Refresh a token this many ms before its real expiry, to absorb clock skew. */
const EXPIRY_SKEW_MS = 30_000;

const JIRA_AUTHORIZE_URL = 'https://auth.atlassian.com/authorize';
const JIRA_TOKEN_URL = 'https://auth.atlassian.com/oauth/token';
const JIRA_ACCESSIBLE_RESOURCES_URL = 'https://api.atlassian.com/oauth/token/accessible-resources';
const JIRA_API_BASE = 'https://api.atlassian.com/ex/jira';

interface JiraConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  frontendOrigin: string;
  scopes: string[];
}

/**
 * Mask middle characters of an identifier — first 6 + "…" + last 6.
 * Used for diagnostic responses so a running pod can confirm which config it
 * loaded without printing the full clientId.
 */
function maskMiddle(s: string): string {
  if (!s) return '';
  if (s.length <= 12) return s;
  return `${s.slice(0, 6)}…${s.slice(-6)}`;
}

/**
 * Jira Cloud OAuth 2.0 (3LO) + connected-account management. Confidential
 * client — Atlassian requires the client_secret on every token exchange, so
 * there is no PKCE.
 *
 * Identity flow:
 *   1. `/authorize` returns an authorization code.
 *   2. `exchangeCode` swaps it for access + refresh tokens.
 *   3. `fetchAccessibleResources` lists the Jira sites the user granted access to.
 *   4. `fetchMyself` returns the Atlassian accountId (our row key) + email + name.
 *
 * Config is resolved lazily: the app boots without Jira configured, and
 * endpoints return 503 until `jira.*` is filled in.
 */
@Injectable()
export class JiraOAuthService {
  private readonly logger = new Logger(JiraOAuthService.name);

  constructor(
    private readonly cfg: AppConfigService,
    private readonly accounts: JiraAccountsStore,
    private readonly crypto: JiraTokenCryptoService,
  ) {}

  getFrontendOrigin(): string {
    return this.config().frontendOrigin;
  }

  /**
   * Diagnostic snapshot of the Jira config the running pod loaded. Surfaced in
   * `GET /api/jira/connect` so the UI can confirm (without revealing secrets)
   * that the deployment is reading the right values.
   */
  getConfigSnapshot(): {
    isConfigured: boolean;
    clientId: string;
    clientSecretSet: boolean;
    redirectUri: string;
    frontendOrigin: string;
    tokenEncryptionKeySet: boolean;
  } {
    const j = this.cfg.jira;
    return {
      isConfigured: this.cfg.isJiraConfigured(),
      clientId: maskMiddle(j.clientId),
      clientSecretSet: Boolean(j.clientSecret),
      redirectUri: j.redirectUri,
      frontendOrigin: j.frontendOrigin,
      tokenEncryptionKeySet: Boolean(j.tokenEncryptionKey),
    };
  }

  /**
   * Build the URL that kicks off Atlassian's OAuth 3LO flow. `audience` and
   * `prompt=consent` are Atlassian-specific and required: without `audience`
   * the access token won't work against api.atlassian.com, and without
   * `prompt=consent` the user won't be re-asked for scopes on re-link.
   */
  buildAuthUrl(state: string): string {
    const cfg = this.config();
    const params = new URLSearchParams({
      audience: 'api.atlassian.com',
      client_id: cfg.clientId,
      scope: cfg.scopes.join(' '),
      redirect_uri: cfg.redirectUri,
      state,
      response_type: 'code',
      prompt: 'consent',
    });
    return `${JIRA_AUTHORIZE_URL}?${params.toString()}`;
  }

  /** Exchange an authorization code for tokens (confidential client). */
  async exchangeCode(code: string): Promise<JiraTokenResponse> {
    const cfg = this.config();
    const res = await fetch(JIRA_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        grant_type: 'authorization_code',
        client_id: cfg.clientId,
        client_secret: cfg.clientSecret,
        code,
        redirect_uri: cfg.redirectUri,
      }),
    });
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`Token exchange failed (${res.status}): ${text}`);
    }
    return res.json() as Promise<JiraTokenResponse>;
  }

  /** Fetch the sites the user granted access to (one access token can cover several). */
  async fetchAccessibleResources(accessToken: string): Promise<JiraResource[]> {
    const res = await fetch(JIRA_ACCESSIBLE_RESOURCES_URL, {
      headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
    });
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`accessible-resources failed (${res.status}): ${text}`);
    }
    const list = (await res.json()) as JiraAccessibleResource[];
    return list.map((r) => ({
      id: r.id,
      name: r.name,
      url: r.url,
      scopes: r.scopes,
      avatarUrl: r.avatarUrl,
    }));
  }

  /**
   * Fetch the Atlassian user identity (accountId + email + displayName) for the
   * access token. We use Jira's per-cloudId `/rest/api/3/myself` rather than the
   * account-level `https://api.atlassian.com/me` because the latter requires
   * the `read:me` scope, which is not in the Jira classic scope set we request.
   * `/myself` is covered by `read:jira-user`, which we already have.
   *
   * Note: Jira's user-privacy controls may suppress `emailAddress` even for
   * fully-authenticated users — fall back to empty string rather than failing.
   */
  async fetchMyself(accessToken: string, cloudId: string): Promise<JiraMe> {
    const res = await fetch(`${JIRA_API_BASE}/${cloudId}/rest/api/3/myself`, {
      headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
    });
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`/myself failed (${res.status}): ${text}`);
    }
    const data = (await res.json()) as {
      accountId: string;
      emailAddress?: string;
      displayName: string;
    };
    return {
      account_id: data.accountId,
      email: data.emailAddress ?? '',
      name: data.displayName,
    };
  }

  // ---- Accounts ----------------------------------------------------------

  findAccount(accountId: string): Promise<JiraAccount | null> {
    return this.accounts.findByAccountId(accountId);
  }

  getAccountsForUser(userId: string): Promise<JiraAccount[]> {
    return this.accounts.findByUser(userId);
  }

  /**
   * Resolve the user's connected account that has access to the given Jira
   * cloudId. Returns null if the user has no such site — used by the read API
   * to authorise per-cloudId access without trusting a caller-supplied
   * accountId.
   */
  async getAccountForCloudId(userId: string, cloudId: string): Promise<JiraAccount | null> {
    const accounts = await this.getAccountsForUser(userId);
    return accounts.find((a) => a.resources.some((r) => r.id === cloudId)) ?? null;
  }

  /** Persist/refresh a connected account, linked to a user. */
  async saveAccount(args: {
    accountId: string;
    userId: string;
    email: string;
    name: string;
    resources: JiraResource[];
    refreshToken: string;
    accessToken: string;
    accessTokenExpiresAt: number;
    scope: string;
  }): Promise<JiraAccount> {
    const existing = await this.accounts.findByAccountId(args.accountId);
    return this.accounts.upsert({
      accountId: args.accountId,
      userId: args.userId,
      email: args.email,
      name: args.name,
      resources: args.resources,
      refreshTokenEnc: this.crypto.encrypt(args.refreshToken),
      accessToken: args.accessToken,
      accessTokenExpiresAt: args.accessTokenExpiresAt,
      scope: args.scope,
      connectedAt: existing?.connectedAt ?? new Date().toISOString(),
    });
  }

  /**
   * Use a stored refresh token to mint a new access token. Atlassian rotates
   * refresh tokens, so when the response carries a new one we re-encrypt and
   * persist it — otherwise the next refresh would fail.
   */
  async refreshAccessToken(accountId: string): Promise<string> {
    const cfg = this.config();
    const acct = await this.accounts.findByAccountId(accountId);
    if (!acct) throw new UnauthorizedException('Account not connected');
    const refreshToken = this.crypto.decrypt(acct.refreshTokenEnc);

    const res = await fetch(JIRA_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        grant_type: 'refresh_token',
        client_id: cfg.clientId,
        client_secret: cfg.clientSecret,
        refresh_token: refreshToken,
      }),
    });
    if (!res.ok) {
      const text = await res.text();
      throw new UnauthorizedException(`Refresh failed (${res.status}): ${text}`);
    }
    const data = (await res.json()) as JiraTokenResponse;
    await this.accounts.upsert({
      ...acct,
      accessToken: data.access_token,
      accessTokenExpiresAt: Date.now() + data.expires_in * 1000 - EXPIRY_SKEW_MS,
      // Persist the rotated refresh token when Atlassian returns one.
      refreshTokenEnc: data.refresh_token
        ? this.crypto.encrypt(data.refresh_token)
        : acct.refreshTokenEnc,
      scope: data.scope ?? acct.scope,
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
   * Forget a connected account. Atlassian has no programmatic revocation
   * endpoint for 3LO refresh tokens; the user can fully revoke from
   * https://id.atlassian.com/manage-profile/security/connected-apps.
   * Returns the user's remaining account count.
   */
  async disconnectAccount(userId: string, accountId: string): Promise<number> {
    const acct = await this.accounts.findByAccountId(accountId);
    if (acct && acct.userId === userId) {
      await this.accounts.delete(accountId);
    }
    return this.accounts.countByUser(userId);
  }

  /** Resolve the validated Jira config, or 503 if the integration is unconfigured. */
  private config(): JiraConfig {
    if (!this.cfg.isJiraConfigured()) {
      throw new ServiceUnavailableException('Jira integration is not configured');
    }
    const j = this.cfg.jira;
    return {
      clientId: j.clientId,
      clientSecret: j.clientSecret,
      redirectUri: j.redirectUri,
      frontendOrigin: j.frontendOrigin,
      scopes: j.scopes,
    };
  }
}
