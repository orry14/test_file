import { Inject, Injectable } from '@nestjs/common';
import type { AppConfig } from '../../config/config.schema.js';
import { resolveDataMode, type DataMode } from '../../config/data-mode.js';

export const APP_CONFIG = Symbol('APP_CONFIG');

/** Thin typed accessor over the validated AppConfig blob. */
@Injectable()
export class AppConfigService {
  constructor(@Inject(APP_CONFIG) private readonly cfg: AppConfig) {}

  get raw(): AppConfig {
    return this.cfg;
  }

  get env(): string {
    return this.cfg.env;
  }

  /**
   * Active dataset: "demo" (dummy data) or "real" (default). Driven by the
   * DATA_MODE env var, independent of `env`/TCENV. The documents table in
   * `database` has already been repointed to match at load time.
   */
  get dataMode(): DataMode {
    return resolveDataMode();
  }

  get isDemo(): boolean {
    return this.dataMode === 'demo';
  }

  get port(): number {
    return Number(process.env.PORT ?? this.cfg.server.port);
  }

  get corsOrigins(): string[] {
    return this.cfg.server.corsOrigins;
  }

  get auth(): AppConfig['auth'] {
    return this.cfg.auth;
  }

  /** Rope Team / omniagent settings (Napster credentials, tool webhook secret…). */
  get ropeteam(): AppConfig['ropeteam'] {
    return this.cfg.ropeteam;
  }

  /**
   * Cloudflare R2 for build screenshots. Env wins over the JSON value so the
   * keys live on Railway, never in the repo. All four must be present — a
   * half-set config disables the integration rather than failing at upload
   * time, which is the difference between "shots stay inline" and "shots
   * silently vanish".
   */
  get r2(): AppConfig['ropeteam']['r2'] & { configured: boolean } {
    const r2 = this.cfg.ropeteam.r2;
    const endpoint = process.env.R2_ENDPOINT || r2.endpoint;
    const accessKeyId = process.env.R2_ACCESS_KEY_ID || r2.accessKeyId;
    const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY || r2.secretAccessKey;
    const bucket = process.env.R2_BUCKET || r2.bucket;
    return {
      endpoint,
      accessKeyId,
      secretAccessKey,
      bucket,
      configured: Boolean(endpoint && accessKeyId && secretAccessKey && bucket),
    };
  }

  /**
   * Anthropic key for SERVER-SIDE Individual Progress Story generation. Env
   * (`STORY_API_KEY` / `ROPETEAM_STORY_API_KEY`) wins over the JSON value, so
   * the secret can live outside the repo. Unlike `titlingApiKey`, this key is
   * used here and never served to any client.
   */
  get storyApiKey(): string {
    return (
      process.env.STORY_API_KEY ||
      process.env.ROPETEAM_STORY_API_KEY ||
      this.cfg.ropeteam.storyApiKey ||
      ''
    );
  }

  /** Story generation is usable only once a key is present (else the endpoint 503s). */
  isStoryConfigured(): boolean {
    return Boolean(this.storyApiKey);
  }

  /**
   * Whether an email's domain is on the sign-up allowlist
   * (`auth.allowedEmailDomains`). Returns false for empty/missing input or an
   * empty allowlist (closed by default).
   */
  isEmailDomainAllowed(email: string | undefined | null): boolean {
    if (!email) return false;
    const domain = email.split('@')[1]?.trim().toLowerCase();
    if (!domain) return false;
    const allowed = this.cfg.auth.allowedEmailDomains.map((d) => d.trim().toLowerCase());
    return allowed.length > 0 && allowed.includes(domain);
  }

  /**
   * Whether an email is on the admin allowlist (`auth.bootstrapAdminEmails`).
   * Drives the `admin` vs `member` role split for phase 1. Case-insensitive,
   * exact-match per address.
   */
  isAdminEmail(email: string | undefined | null): boolean {
    if (!email) return false;
    const normalized = email.trim().toLowerCase();
    return this.cfg.auth.bootstrapAdminEmails.some((e) => e.trim().toLowerCase() === normalized);
  }

  /**
   * Is this a platform operator — one of us, rather than a customer admin?
   *
   * Exact-match against an env-only list (see `platformOperatorEmails`). Grants
   * nothing inside any tenant: the only thing it opens is the seat-limit
   * surface, which writes org records rather than org contents.
   */
  isPlatformOperator(email: string | undefined | null): boolean {
    if (!email) return false;
    const normalized = email.trim().toLowerCase();
    return this.cfg.auth.platformOperatorEmails.some((e) => e.trim().toLowerCase() === normalized);
  }

  /**
   * The whole mail section — transport choice, From identity, and the
   * per-provider credential blocks (`mail.ses`, `mail.resend`). Transports read
   * their own sub-object from here rather than having a getter each, so adding
   * a provider stays a change to the schema and the transport, not to this
   * class.
   */
  get mail(): AppConfig['mail'] {
    return this.cfg.mail;
  }

  /**
   * Resend API key, preferring `process.env.RESEND_API_KEY` over the config
   * blob. The env var normally arrives via the loader's overlay, so the two
   * agree — but the seed/CLI tools and tests build a config object by hand and
   * never go through the loader, and this keeps a plain `.env` working for them
   * exactly as it does for the OAuth and Anthropic keys above.
   */
  get resendApiKey(): string {
    return process.env.RESEND_API_KEY || this.cfg.mail.resend.apiKey;
  }

  /**
   * Svix signing secret for the Resend webhook endpoint, env-first for the same
   * reason as `resendApiKey`. Empty means POST /api/webhooks/resend is disabled
   * (answers 404) — no secret, no unauthenticated surface.
   */
  get resendWebhookSecret(): string {
    return process.env.RESEND_WEBHOOK_SECRET || this.cfg.mail.resend.webhookSecret;
  }

  /**
   * Cloudflare Turnstile secret key, env-first like the other secrets. Empty
   * disables the signup captcha gate entirely; see AuthConfigSchema for when
   * a non-empty value actually bites (only alongside `auth.openSignup`).
   */
  get turnstileSecret(): string {
    return process.env.TURNSTILE_SECRET_KEY || this.cfg.auth.turnstileSecret;
  }

  /**
   * Whether the configured transport can actually deliver. `console` always
   * "works" (it prints); the real transports need their credential, and saying
   * so here lets health checks and the mail service report a misconfigured
   * sender instead of accepting an OTP send that will never arrive.
   */
  isMailConfigured(): boolean {
    switch (this.cfg.mail.provider) {
      case 'resend':
        return Boolean(this.resendApiKey && this.cfg.mail.fromAddress);
      case 'ses':
        // SES credentials legitimately come from the ambient AWS_* environment
        // or an instance role, so their absence here proves nothing.
        return Boolean(this.cfg.mail.fromAddress);
      case 'console':
        return true;
    }
  }

  get database(): AppConfig['database'] {
    return this.cfg.database;
  }

  /** The active `documents` table name (already demo-swapped at load time). */
  get dataTable(): string {
    return this.cfg.database.tableName;
  }

  /**
   * The connection string, preferring `process.env.DATABASE_URL` (secret, the
   * committed JSON keeps `url: ""`) and falling back to `database.url` in JSON.
   */
  get postgresUrl(): string {
    return process.env.DATABASE_URL || this.cfg.database.url;
  }

  /**
   * "Configured" = a connection string is available (env or JSON). Presence of
   * the endpoint is enough to select the backend; connection failures surface
   * at query time / readiness.
   */
  isPostgresConfigured(): boolean {
    return Boolean(this.postgresUrl);
  }

  /**
   * Which persistence backend the repository factories should bind. Precedence:
   *   1. `DB_DRIVER` env var (runtime override) —
   *   2. the `dbDriver` field in config (coder.json / App Configuration) —
   *   3. auto-select: Postgres when its URL is set, else in-memory (so a fresh
   *      local checkout still boots and can log in before any DB is wired).
   */
  dbDriver(): 'postgres' | 'memory' {
    const forced = (process.env.DB_DRIVER ?? this.cfg.dbDriver ?? '').trim().toLowerCase();
    if (forced === 'postgres') return 'postgres';
    if (forced === 'memory') return 'memory';
    return this.isPostgresConfigured() ? 'postgres' : 'memory';
  }

  get google(): AppConfig['google'] {
    return this.cfg.google;
  }

  get twinPlatform(): AppConfig['twinPlatform'] {
    return this.cfg.twinPlatform;
  }

  /**
   * "Configured" = base URL in JSON AND the API key in env. Both are required
   * before any twin capability (provisioning, chat brain, calls) activates —
   * endpoints return a clear 503 until then, never fake AI output.
   */
  isTwinPlatformConfigured(): boolean {
    return Boolean(this.cfg.twinPlatform.baseUrl && process.env.TWIN_PLATFORM_API_KEY);
  }

  get storage(): AppConfig['storage'] {
    return this.cfg.storage;
  }

  /** Blob is usable when a container is named AND the connection string is set. */
  isStorageConfigured(): boolean {
    return Boolean(this.cfg.storage.containerName && process.env.BLOB_CONNECTION_STRING);
  }

  get avatar(): AppConfig['avatar'] {
    return this.cfg.avatar;
  }

  /** Validation service URL + key (coder.json key, else `AVATAR_VALIDATION_KEY` env). */
  get validationService(): { url: string; key: string } {
    return {
      url: this.cfg.validationService.url,
      key: this.cfg.validationService.key || process.env.AVATAR_VALIDATION_KEY || '',
    };
  }

  /** LLM image pipeline endpoint + key (coder.json key, else `AVATAR_PIPELINE_KEY` env). */
  get pipeline(): { endpoint: string; key: string } {
    return {
      endpoint: this.cfg.pipeline.endpoint,
      key: this.cfg.pipeline.key || process.env.AVATAR_PIPELINE_KEY || '',
    };
  }

  /** Whole avatar-creation pipeline usable? All external services + blob set. */
  isAvatarPipelineConfigured(): boolean {
    return Boolean(
      this.cfg.avatar.turbo_batch_endpoint &&
      this.validationService.url &&
      this.validationService.key &&
      this.pipeline.endpoint &&
      this.pipeline.key &&
      this.isStorageConfigured(),
    );
  }

  /**
   * "Configured" = the four values the Gmail OAuth flow can't run without:
   * client id + secret, the registered redirect URI, and the token-encryption
   * key (refresh tokens are never stored in plaintext). When any is empty the
   * Gmail endpoints return 503 and the app still boots normally.
   */
  isGoogleConfigured(): boolean {
    const g = this.cfg.google;
    return Boolean(g.clientId && g.clientSecret && g.redirectUri && g.tokenEncryptionKey);
  }

  get jira(): AppConfig['jira'] {
    return this.cfg.jira;
  }

  /**
   * "Configured" = the four values the Jira OAuth flow can't run without:
   * client id + secret, the registered redirect URI, and the token-encryption
   * key (refresh tokens are never stored in plaintext). When any is empty the
   * Jira endpoints return 503 and the app still boots normally.
   */
  isJiraConfigured(): boolean {
    const j = this.cfg.jira;
    return Boolean(j.clientId && j.clientSecret && j.redirectUri && j.tokenEncryptionKey);
  }

  get bitbucket(): AppConfig['bitbucket'] {
    return this.cfg.bitbucket;
  }

  /**
   * "Configured" = the four values the Bitbucket OAuth flow can't run without:
   * consumer key + secret, the registered redirect URI, and the token-encryption
   * key (refresh tokens are never stored in plaintext). When any is empty the
   * Bitbucket endpoints return 503 and the app still boots normally.
   */
  isBitbucketConfigured(): boolean {
    const b = this.cfg.bitbucket;
    return Boolean(b.clientId && b.clientSecret && b.redirectUri && b.tokenEncryptionKey);
  }
}
