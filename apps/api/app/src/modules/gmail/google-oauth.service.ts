import {
  Injectable,
  Logger,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { AppConfigService } from '../config/config.service.js';
import { AccountsStore } from './accounts.store.js';
import { TokenCryptoService } from './token-crypto.service.js';
import type { ConnectedAccount, GoogleTokenResponse } from './gmail.types.js';

const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GOOGLE_REVOKE_URL = 'https://oauth2.googleapis.com/revoke';
const GMAIL_PROFILE_URL = 'https://gmail.googleapis.com/gmail/v1/users/me/profile';

/** Refresh a token this many ms before its real expiry, to absorb clock skew. */
const EXPIRY_SKEW_MS = 30_000;

/**
 * Mask middle characters of an identifier — first 6 + "…" + last 6.
 * Used for diagnostic responses: confirms which config a running pod loaded
 * without printing the full clientId in logs / browser tabs / screenshots.
 */
function maskMiddle(s: string): string {
  if (!s) return '';
  if (s.length <= 12) return s;
  return `${s.slice(0, 6)}…${s.slice(-6)}`;
}

interface GoogleConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  frontendOrigin: string;
  scopes: string[];
}

/**
 * Google OAuth + connected-account management for Gmail. Callers are already
 * JWT-authenticated users; persistence lives behind {@link AccountsStore}.
 *
 * Config is resolved lazily: the app boots without Google configured, and
 * endpoints return 503 until `google.*` is filled in.
 */
@Injectable()
export class GoogleOAuthService {
  private readonly logger = new Logger(GoogleOAuthService.name);

  constructor(
    private readonly cfg: AppConfigService,
    private readonly accounts: AccountsStore,
    private readonly crypto: TokenCryptoService,
  ) {}

  getFrontendOrigin(): string {
    return this.config().frontendOrigin;
  }

  /**
   * Diagnostic snapshot of the Google config the running pod actually loaded.
   * Surfaced in `GET /api/gmail/connect`'s response so the UI can confirm
   * (without revealing secrets) that the deployment is reading the right
   * values. Mask middle of clientId; report presence for clientSecret +
   * tokenEncryptionKey; emit redirectUri + frontendOrigin in full (non-secret).
   */
  getConfigSnapshot(): {
    isConfigured: boolean;
    clientId: string;
    clientSecretSet: boolean;
    redirectUri: string;
    frontendOrigin: string;
    tokenEncryptionKeySet: boolean;
  } {
    const g = this.cfg.google;
    return {
      isConfigured: this.cfg.isGoogleConfigured(),
      clientId: maskMiddle(g.clientId),
      clientSecretSet: Boolean(g.clientSecret),
      redirectUri: g.redirectUri,
      frontendOrigin: g.frontendOrigin,
      tokenEncryptionKeySet: Boolean(g.tokenEncryptionKey),
    };
  }

  /** Build the URL that kicks off Google's OAuth code flow. */
  buildAuthUrl(state: string): string {
    const cfg = this.config();
    const params = new URLSearchParams({
      client_id: cfg.clientId,
      redirect_uri: cfg.redirectUri,
      response_type: 'code',
      scope: cfg.scopes.join(' '),
      access_type: 'offline', // critical — without this, no refresh_token
      // select_account lets the user add a *different* Gmail; consent forces a
      // refresh_token to be re-issued each time.
      prompt: 'select_account consent',
      include_granted_scopes: 'true',
      state,
    });
    return `${GOOGLE_AUTH_URL}?${params.toString()}`;
  }

  /** Exchange an authorization code for tokens. */
  async exchangeCode(code: string): Promise<GoogleTokenResponse> {
    const cfg = this.config();
    const res = await fetch(GOOGLE_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: cfg.clientId,
        client_secret: cfg.clientSecret,
        redirect_uri: cfg.redirectUri,
        grant_type: 'authorization_code',
      }).toString(),
    });
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`Token exchange failed (${res.status}): ${text}`);
    }
    return res.json() as Promise<GoogleTokenResponse>;
  }

  /** Fetch the connected account's email via the Gmail profile endpoint. */
  async fetchEmail(accessToken: string): Promise<string> {
    const res = await fetch(GMAIL_PROFILE_URL, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!res.ok) {
      throw new Error(`Failed to fetch profile (${res.status})`);
    }
    const data = (await res.json()) as { emailAddress?: string };
    if (!data.emailAddress) throw new Error('Profile returned no email');
    return data.emailAddress;
  }

  // ---- Accounts ----------------------------------------------------------

  findAccount(email: string): Promise<ConnectedAccount | null> {
    return this.accounts.findByEmail(email);
  }

  getAccountsForUser(userId: string): Promise<ConnectedAccount[]> {
    return this.accounts.findByUser(userId);
  }

  /** Persist/refresh a connected account, linked to a user. */
  saveAccount(args: {
    email: string;
    userId: string;
    refreshToken: string;
    accessToken: string;
    accessTokenExpiresAt: number;
    scope: string;
  }): Promise<ConnectedAccount> {
    return this.accounts.upsert({
      email: args.email,
      userId: args.userId,
      refreshTokenEnc: this.crypto.encrypt(args.refreshToken),
      accessToken: args.accessToken,
      accessTokenExpiresAt: args.accessTokenExpiresAt,
      scope: args.scope,
    });
  }

  /**
   * Use a stored refresh token to mint a new access token. Scoped by
   * (userId, email) — multiple users can OAuth the same Gmail address, and the
   * cross-partition `findByEmail` would otherwise return whichever of their
   * rows Cosmos hands back first, using the wrong user's refresh token and
   * getting `invalid_grant` from Google.
   */
  async refreshAccessToken(userId: string, email: string): Promise<string> {
    const cfg = this.config();
    const acct = await this.accounts.findByUserAndEmail(userId, email);
    if (!acct) throw new UnauthorizedException('Account not connected');
    const refreshToken = this.crypto.decrypt(acct.refreshTokenEnc);

    const res = await fetch(GOOGLE_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: cfg.clientId,
        client_secret: cfg.clientSecret,
        refresh_token: refreshToken,
        grant_type: 'refresh_token',
      }).toString(),
    });
    if (!res.ok) {
      const text = await res.text();
      // A permanently-invalid refresh token (revoked by the user, or expired
      // after long inactivity) returns 400 `invalid_grant`. The connection is
      // dead and can only be fixed by reconnecting — so retire the account row
      // instead of leaving it to fail on every call forever.
      if (res.status === 400 && text.includes('invalid_grant')) {
        await this.accounts.delete(email, userId);
        this.logger.warn(
          `Retired Gmail account ${email} (user ${userId}) — refresh returned invalid_grant ` +
            `(token revoked/expired). Reconnect to re-enable.`,
        );
      }
      throw new UnauthorizedException(`Refresh failed (${res.status}): ${text}`);
    }
    const data = (await res.json()) as { access_token: string; expires_in: number };
    await this.accounts.upsert({
      ...acct,
      accessToken: data.access_token,
      accessTokenExpiresAt: Date.now() + data.expires_in * 1000 - EXPIRY_SKEW_MS,
    });
    return data.access_token;
  }

  /**
   * Returns a valid (refreshed-if-needed) access token for the email.
   * Scoped to (userId, email) for the same reason as
   * {@link refreshAccessToken} — see that comment.
   */
  async getValidAccessToken(userId: string, email: string): Promise<string> {
    const acct = await this.accounts.findByUserAndEmail(userId, email);
    if (!acct) throw new UnauthorizedException('Account not connected');
    if (acct.accessToken && acct.accessTokenExpiresAt > Date.now()) {
      return acct.accessToken;
    }
    return this.refreshAccessToken(userId, email);
  }

  /**
   * Revoke a single account at Google and delete it locally. Returns the
   * emails of the user's remaining connected accounts (sorted) so the UI can
   * re-render the list without a follow-up GET.
   *
   * Uses partition-scoped `findByUserAndEmail` rather than `findByEmail` — the
   * latter is cross-partition, so when two users have connected the same Gmail
   * address it can return the wrong user's row, and the delete is then skipped.
   */
  async disconnectAccount(userId: string, email: string): Promise<string[]> {
    const acct = await this.accounts.findByUserAndEmail(userId, email);
    if (acct) {
      try {
        const refreshToken = this.crypto.decrypt(acct.refreshTokenEnc);
        await fetch(`${GOOGLE_REVOKE_URL}?token=${encodeURIComponent(refreshToken)}`, {
          method: 'POST',
        });
      } catch (e) {
        // Best-effort — revoke failures shouldn't block local disconnect.
        this.logger.warn(
          `Revoke failed for ${email}: ${e instanceof Error ? e.message : 'unknown'}`,
        );
      }
      await this.accounts.delete(email, userId);
    }
    const remaining = await this.accounts.findByUser(userId);
    return remaining.map((a) => a.email).sort();
  }

  /** Resolve the validated Google config, or 503 if the integration is unconfigured. */
  private config(): GoogleConfig {
    if (!this.cfg.isGoogleConfigured()) {
      throw new ServiceUnavailableException('Gmail integration is not configured');
    }
    const g = this.cfg.google;
    return {
      clientId: g.clientId,
      clientSecret: g.clientSecret,
      redirectUri: g.redirectUri,
      frontendOrigin: g.frontendOrigin,
      scopes: g.scopes,
    };
  }
}
