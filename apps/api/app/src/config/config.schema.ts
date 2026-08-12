/**
 * The shape every runtime config must satisfy, whatever its source. Hosted
 * environments (Railway) build this from environment variables; local dev
 * inlines the whole thing into the gitignored `src/config/coder.json`. See
 * ./env.ts for the precedence rules.
 */
import { z } from 'zod';

/**
 * The JWT secrets shipped in `coder.json.example`. A copied-and-forgotten
 * example secret is not a secret — every deploy that ever ran the example would
 * share it, so anyone with a copy of the repo could mint valid tokens. The
 * production guard at the bottom of this file rejects them by exact match, so
 * this list must stay in sync with `coder.json.example` (and keep the retired
 * placeholders around: an old copy of the example is just as compromised).
 */
const PLACEHOLDER_JWT_SECRETS = [
  'change-me-to-a-long-random-string-min-32-chars',
  'change-me-to-a-long-random-string-min-16-chars',
];

/**
 * Minimum production JWT secret length. HS256 keys shorter than the 256-bit
 * hash they feed are brute-forceable offline from a single captured token, and
 * 32 ASCII chars is the shortest thing that reaches that bar. Local dev keeps
 * the laxer 16-char floor below so a throwaway secret still boots.
 */
const MIN_PRODUCTION_JWT_SECRET_LENGTH = 32;

const AuthConfigSchema = z.object({
  /**
   * HS256 secret used to sign access tokens. The 16-char floor here is the
   * local-dev one; production demands 32 and rejects the example placeholder
   * (see the guard at the bottom of this file).
   */
  jwtSecret: z.string().min(16, 'jwtSecret must be at least 16 chars'),
  /** Access token lifetime, e.g. "1h", "7d". */
  jwtExpiresIn: z.string().default('7d'),
  /** OTP length (digits). */
  otpLength: z.number().int().min(4).max(10).default(6),
  /** OTP validity window in seconds. */
  otpTtlSeconds: z.number().int().min(60).default(600),
  /**
   * Domains permitted to sign up, install-wide. Case-insensitive.
   * e.g. ["example.com"].
   *
   * Being install-wide is a hangover from the single-tenant era. The per-ORG
   * allowlist that actually matters now is `Org.autoJoinDomains`, which decides
   * who may join a given tenant without an invite. This list stays as the outer
   * gate on *account creation*: when it is non-empty, only these domains may
   * request an OTP at all, whatever org they are headed for.
   */
  allowedEmailDomains: z.array(z.string()).default([]),
  /**
   * Whether an EMPTY `allowedEmailDomains` means "anyone may sign up" instead
   * of "nobody may".
   *
   * Empty-means-closed is the right default for a single-tenant install — an
   * operator who forgets to configure the list gets a locked door rather than
   * an open one. But a multi-tenant product has to be reachable by strangers:
   * public self-serve signup is exactly the case where there is no list to
   * write, and under the old rule that state was indistinguishable from a
   * misconfiguration and refused. So opening it stays an explicit, greppable
   * decision (`AUTH_OPEN_SIGNUP=true`) rather than a silent consequence of an
   * empty array.
   *
   * Ignored when `allowedEmailDomains` is non-empty: a configured allowlist is
   * always enforced, so this flag can never quietly widen one.
   */
  openSignup: z.boolean().default(false),
  /**
   * Cloudflare Turnstile secret key (`TURNSTILE_SECRET_KEY`). Only consulted
   * when `openSignup` is true: with both set, POST /api/auth/signup requires a
   * `captchaToken` and verifies it against Cloudflare before any OTP is issued.
   * Empty disables the captcha check entirely — behaviour is then identical to
   * an install that never heard of Turnstile. A domain-allowlisted install
   * doesn't need it: the allowlist is already a stronger gate than a captcha.
   */
  turnstileSecret: z.string().default(''),
  /**
   * Emails granted the `admin` role (the manager / leader — Edo in V1). Everyone
   * else is a `member`. Case-insensitive, exact-match per address. Empty = no
   * admins yet (everyone is a member). This is the whole role model for phase 1;
   * a proper RBAC store comes later.
   */
  bootstrapAdminEmails: z.array(z.string()).default([]),

  /**
   * Platform operators — us, not a customer. These addresses can read the org
   * list and change any org's seat limit, which no tenant role can do.
   *
   * Deliberately env-only, and deliberately not a role on a membership row: a
   * stored role can be granted from inside the product, so an admin who found a
   * privilege-escalation bug in any tenant surface would inherit the whole
   * platform. This list can only change by a deploy. Empty = nobody, and the
   * endpoints 404 rather than advertising that they exist.
   */
  platformOperatorEmails: z.array(z.string()).default([]),
});

/**
 * PostgreSQL — the product's database, selected via `DB_DRIVER=postgres` (or
 * auto-selected when a connection URL is present). A single JSONB `documents`
 * table (see modules/postgres): every row carries `type`, `pk`, `id`, and the
 * domain object in `doc`.
 *
 *   - Non-secret bits (`tableName`, `ssl`) live in JSON.
 *   - The connection string is a secret — put the real one in `.env` as
 *     `DATABASE_URL` (gitignored). In prod leave `url` empty in JSON and supply
 *     `DATABASE_URL` via the hosted runtime / Key Vault, or use AAD auth.
 */
const DatabaseConfigSchema = z.object({
  /**
   * Postgres connection string, e.g.
   * "postgresql://user:pass@host:5432/team_management?sslmode=require".
   * Keep `""` in committed JSON; the real value comes from `process.env.DATABASE_URL`.
   */
  url: z.string().default(''),
  /**
   * The single table holding all documents (JSONB `doc` column + `type`/`pk`/`id`).
   * Demo mode appends "_demo" (see data-mode.ts) so demo and real rows live in
   * physically separate tables.
   */
  tableName: z.string().default('documents'),
  /**
   * Force TLS. Azure Database for PostgreSQL requires it; local Docker usually
   * doesn't. When the connection string already carries `sslmode=require` this
   * is redundant, but it lets a bare host/url opt into TLS without query params.
   */
  ssl: z.boolean().default(false),
});

const MailSesConfigSchema = z
  .object({
    /** AWS access key id. Empty falls back to AWS_ACCESS_KEY_ID env var (set by hosted runtime). */
    key: z.string().default(''),
    /** AWS secret access key. Empty falls back to AWS_SECRET_ACCESS_KEY env var. */
    secret: z.string().default(''),
    /** AWS region for SES sends, e.g. "us-east-1". */
    region: z.string().default('us-east-1'),
  })
  .default({});

/**
 * Resend (resend.com) — the transactional sender for the standalone Ropeteam
 * deployment. It is a plain HTTPS API, so the transport is implemented with
 * global `fetch` and this section is the whole of its configuration; there is
 * deliberately no SDK dependency to keep the container small and the supply
 * chain short.
 */
const MailResendConfigSchema = z
  .object({
    /**
     * Resend API key (`re_...`). Secret — keep `""` in committed JSON and
     * supply it as `RESEND_API_KEY`. Empty means the provider cannot send,
     * which the mail transport surfaces rather than silently dropping mail.
     */
    apiKey: z.string().default(''),
    /**
     * Svix signing secret (`whsec_...`) for the Resend webhook endpoint.
     * Secret — supply it as `RESEND_WEBHOOK_SECRET`. When set, POST
     * /api/webhooks/resend verifies and ingests bounce/complaint/suppression
     * events; when empty that endpoint answers 404, so an unconfigured install
     * exposes no unauthenticated surface.
     */
    webhookSecret: z.string().default(''),
  })
  .default({});

const MailConfigSchema = z.object({
  /**
   * Provider — `"console"` prints OTPs to stdout (dev only), `"ses"` sends via
   * AWS SES (credentials live in `mail.ses` below or AWS_* env vars),
   * `"resend"` sends via Resend (`mail.resend.apiKey` / `RESEND_API_KEY`).
   * `"console"` is refused in production by the guard below — an OTP that only
   * reaches the server log locks every user out.
   */
  provider: z.enum(['console', 'ses', 'resend']).default('console'),
  fromAddress: z.string().default('no-reply@team-management.local'),
  fromName: z.string().default('Ropeteam'),
  ses: MailSesConfigSchema,
  resend: MailResendConfigSchema,
});

const ServerConfigSchema = z.object({
  port: z.number().int().min(1).max(65535).default(3000),
  /** Allowed CORS origins. Empty array → reflect request origin (dev). */
  corsOrigins: z.array(z.string()).default([]),
});

const GoogleConfigSchema = z.object({
  /** OAuth client id (Google Cloud console). Empty disables the Gmail integration. */
  clientId: z.string().default(''),
  /** OAuth client secret. Empty disables the Gmail integration. */
  clientSecret: z.string().default(''),
  /** Redirect URI registered with Google, e.g. "http://localhost:3000/api/gmail/oauth/callback". */
  redirectUri: z.string().default(''),
  /** Where to send the browser after the OAuth dance, with ?gmail=... result params. */
  frontendOrigin: z.string().default(''),
  /**
   * OAuth scopes requested. `gmail.readonly` is enough to list/read the
   * connected inbox — that's all this integration does. Add `gmail.send` here
   * later if outbound mail is needed.
   */
  scopes: z.array(z.string()).default(['https://www.googleapis.com/auth/gmail.readonly']),
  /**
   * 32-byte key (base64 or hex) used to encrypt stored refresh tokens at rest.
   * Empty disables the Gmail integration — refresh tokens must never be stored
   * in plaintext.
   */
  tokenEncryptionKey: z.string().default(''),
});

const JiraConfigSchema = z.object({
  /** OAuth client id (Atlassian developer console). Empty disables the Jira integration. */
  clientId: z.string().default(''),
  /** OAuth client secret. Empty disables the Jira integration. */
  clientSecret: z.string().default(''),
  /** Redirect URI registered with Atlassian, e.g. "http://localhost:3000/api/jira/oauth/callback". */
  redirectUri: z.string().default(''),
  /** Where to send the browser after the OAuth dance, with ?jira=... result params. */
  frontendOrigin: z.string().default(''),
  /**
   * OAuth scopes requested. Atlassian's classic granular scopes — `offline_access`
   * is required for a refresh token; `read:jira-user` lets us call /myself to
   * identify the user; `read:jira-work` + `write:jira-work` cover reading and
   * mutating issues / comments / transitions; `manage:jira-project` covers
   * project-level admin.
   */
  scopes: z
    .array(z.string())
    .default([
      'read:jira-work',
      'write:jira-work',
      'read:jira-user',
      'manage:jira-project',
      'offline_access',
    ]),
  /**
   * 32-byte key (base64 or hex) used to encrypt stored refresh tokens at rest.
   * Empty disables the Jira integration — refresh tokens must never be stored
   * in plaintext.
   */
  tokenEncryptionKey: z.string().default(''),
});

/**
 * Napster Omniagent (Companion API) — powers the digital twin: agent brain,
 * photo→talking-avatar, and voice/video call connections. Non-secret config
 * here; the API key is `process.env.TWIN_PLATFORM_API_KEY` ONLY (never JSON,
 * never the browser — connections are minted server-side).
 */
const TwinPlatformConfigSchema = z.object({
  /** e.g. "https://companion-api.napster.com/public" */
  baseUrl: z.string().default(''),
});

/**
 * Azure Blob Storage — hosts uploaded twin photos/voice so their public SAS
 * URLs can be passed to Omniagent (`POST /public/digital-twins` takes URLs,
 * not file bytes). The connection string is `process.env.BLOB_CONNECTION_STRING`
 * (secret, never JSON); only the container name lives here.
 */
const StorageConfigSchema = z.object({
  containerName: z.string().default(''),
});

/**
 * Digital-twin avatar-generation pipeline (Option C — self-hosted port of
 * learn-admin-api's flow). Several external services cooperate to turn a
 * photo + a consent video into a talking avatar:
 *
 * - avatar.turbo_batch_endpoint — the avatar-generation server (turbo batch).
 * - validation.*                — face-match + consent-video validation (KYC/consent gate).
 * - pipeline.*                  — LLM image cleanup/styling.
 *
 * Non-secret URLs live here; the two `key`s are read from env
 * (`AVATAR_VALIDATION_KEY`, `AVATAR_PIPELINE_KEY`) so secrets never hit JSON.
 */
const AvatarConfigSchema = z.object({
  turbo_batch_endpoint: z.string().default(''),
});
const ValidationServiceConfigSchema = z.object({
  url: z.string().default(''),
  /** Optional here — falls back to `AVATAR_VALIDATION_KEY` env when empty. */
  key: z.string().default(''),
});
const PipelineConfigSchema = z.object({
  endpoint: z.string().default(''),
  /** Optional here — falls back to `AVATAR_PIPELINE_KEY` env when empty. */
  key: z.string().default(''),
});

const BitbucketConfigSchema = z.object({
  /** OAuth consumer key (Bitbucket workspace → Settings → OAuth consumers). Empty disables the integration. */
  clientId: z.string().default(''),
  /** OAuth consumer secret. Empty disables the integration. */
  clientSecret: z.string().default(''),
  /** Redirect URI registered on the OAuth consumer, e.g. "http://localhost:3000/api/bitbucket/oauth/callback". */
  redirectUri: z.string().default(''),
  /** Where to send the browser after the OAuth dance, with ?bitbucket=... result params. */
  frontendOrigin: z.string().default(''),
  /**
   * OAuth scopes requested. Read-only integration — `account` identifies the
   * user, `repository` reads repos + commits, `pullrequest` reads PRs. These
   * must be a subset of what the OAuth consumer itself was granted in Bitbucket.
   */
  scopes: z.array(z.string()).default(['account', 'repository', 'pullrequest']),
  /**
   * 32-byte key (base64 or hex) used to encrypt stored refresh tokens at rest.
   * Empty disables the integration — refresh tokens must never be stored in
   * plaintext.
   */
  tokenEncryptionKey: z.string().default(''),
});

/**
 * Rope Team / omniagent settings — Napster platform credentials, the tool
 * webhook secret, and team-wide policy. Lives in coder.json locally and in the
 * hosted environment's variables (`APP_CONFIG_JSON`) otherwise, like every
 * other secret. The matching ROPETEAM_* env vars remain as optional per-process
 * overrides (they win when set), so plain-.env setups keep working.
 */
const RopeteamConfigSchema = z.object({
  /** Napster Companion API key — all agent/KB/token calls. */
  napsterApiKey: z.string().default(''),
  /** The shared Edo companion (avatar) every member agent fronts. */
  napsterCompanionId: z.string().default(''),
  /** Voice override — EMPTY means "use the companion's own configured voice". */
  napsterVoiceId: z.string().default(''),
  napsterProvider: z.string().default('azureOpenAI'),
  /** Tool (function) ids attached to each member agent — from `pnpm napster:functions`. */
  napsterFunctionIds: z.array(z.string()).default([]),
  /** Anthropic key served to desktops for Haiku session titling (optional). */
  titlingApiKey: z.string().default(''),
  /**
   * Anthropic key used SERVER-SIDE to generate Individual Progress Stories
   * (manager-facing member summaries). Never served to clients — the story is
   * generated here and only the finished narrative leaves the server. Keep the
   * JSON value empty and supply the real key via env (STORY_API_KEY /
   * ROPETEAM_STORY_API_KEY) or a hosted secret.
   */
  storyApiKey: z.string().default(''),
  /** Shared secret the /ropeteam/tools/* webhooks require in x-rope-tool-key. */
  toolKey: z.string().default(''),
  /** Public origin of this API (tool registration + KB capability URLs). */
  toolBaseUrl: z.string().default(''),
  /** Team-wide activity history start date, e.g. "2026-07-14". */
  historyFrom: z.string().default(''),
  /**
   * Cloudflare R2 for build screenshots. Unset (the default) keeps shots
   * inline as base64 on the snapshot row — fine for local dev, and what the
   * first release shipped. Set on Railway and shots move to object storage,
   * with the snapshot carrying only a key and reads handing out short-lived
   * presigned URLs. The bucket stays PRIVATE either way: no public r2.dev
   * URL, no custom domain, nothing readable without a signature.
   */
  r2: z
    .object({
      /** Full S3 API endpoint, e.g. https://<acct>.eu.r2.cloudflarestorage.com */
      endpoint: z.string().default(''),
      accessKeyId: z.string().default(''),
      secretAccessKey: z.string().default(''),
      bucket: z.string().default(''),
    })
    .default({}),
});

const AppConfigObjectSchema = z.object({
  env: z.string().default('coder'),
  server: ServerConfigSchema.default({}),
  auth: AuthConfigSchema,
  /**
   * The one switch that picks the persistence backend:
   *   "postgres" → use PostgreSQL (fill in `database.url` / DATABASE_URL)
   *   "memory"   → in-memory contract classes (dev only, nothing persists)
   * Leave empty to auto-select: Postgres if its URL is set, else memory. The
   * `DB_DRIVER` env var overrides this at runtime.
   */
  dbDriver: z.enum(['postgres', 'memory']).optional(),
  database: DatabaseConfigSchema.default({}),
  mail: MailConfigSchema.default({}),
  google: GoogleConfigSchema.default({}),
  jira: JiraConfigSchema.default({}),
  twinPlatform: TwinPlatformConfigSchema.default({}),
  storage: StorageConfigSchema.default({}),
  avatar: AvatarConfigSchema.default({}),
  validationService: ValidationServiceConfigSchema.default({}),
  pipeline: PipelineConfigSchema.default({}),
  bitbucket: BitbucketConfigSchema.default({}),
  ropeteam: RopeteamConfigSchema.default({}),
});

/**
 * Production-only refusals.
 *
 * Everything above is shaped so a bare checkout still boots — empty strings,
 * permissive defaults, integrations that quietly disable themselves. Those
 * defaults are exactly what makes a half-configured production deploy look
 * *healthy*: it answers /health, serves the UI, and only fails in ways nobody
 * notices until it matters (OTPs written to a log nobody reads; a CORS policy
 * that trusts every website on the internet; a JWT signed with a secret that is
 * in the git history).
 *
 * So when `env === 'production'` the permissive defaults stop being defaults and
 * start being bugs. Refusing to boot converts each of them into a failed deploy
 * — loud, immediate, and attached to the exact variable that is wrong — which is
 * the cheapest possible moment to find out. Every message names the env var to
 * set, because the person reading it is looking at a Railway dashboard, not at
 * this file.
 *
 * These are the four that are unrecoverable in production; anything that merely
 * disables an optional integration (Jira, Gmail, avatars) stays soft on purpose.
 */
export const AppConfigSchema = AppConfigObjectSchema.superRefine((cfg, ctx) => {
  if (cfg.env !== 'production') return;

  const refuse = (path: (string | number)[], message: string): void =>
    ctx.addIssue({ code: z.ZodIssueCode.custom, path, message });

  if (cfg.mail.provider === 'console') {
    refuse(
      ['mail', 'provider'],
      'mail.provider is "console" in production — login OTPs would be printed to the ' +
        'server log and never delivered, locking every user out. Set MAIL_PROVIDER=resend ' +
        '(with RESEND_API_KEY) or MAIL_PROVIDER=ses.',
    );
  }

  if (cfg.server.corsOrigins.length === 0) {
    refuse(
      ['server', 'corsOrigins'],
      'server.corsOrigins is empty in production — the API would reflect any Origin and ' +
        'accept credentialed cross-site calls from every website. Set SERVER_CORS_ORIGINS ' +
        'to the comma-separated list of allowed web origins (e.g. https://app.ropeteam.ai).',
    );
  }

  if (PLACEHOLDER_JWT_SECRETS.includes(cfg.auth.jwtSecret)) {
    refuse(
      ['auth', 'jwtSecret'],
      'auth.jwtSecret is still the coder.json.example placeholder — it is public in the ' +
        'repo, so anyone could forge a session token. Set AUTH_JWT_SECRET to a fresh random ' +
        `string of at least ${MIN_PRODUCTION_JWT_SECRET_LENGTH} chars (e.g. \`openssl rand -base64 48\`).`,
    );
  } else if (cfg.auth.jwtSecret.length < MIN_PRODUCTION_JWT_SECRET_LENGTH) {
    refuse(
      ['auth', 'jwtSecret'],
      `auth.jwtSecret is ${cfg.auth.jwtSecret.length} chars — too short to sign production ` +
        `sessions. Set AUTH_JWT_SECRET to at least ${MIN_PRODUCTION_JWT_SECRET_LENGTH} chars ` +
        '(e.g. `openssl rand -base64 48`).',
    );
  }

  // An empty allowlist is only fatal when it also means "closed". With
  // AUTH_OPEN_SIGNUP=true it means "public self-serve signup", which is a
  // deliberate, stated choice — refusing to boot on it would make the flag
  // unusable in the one environment it exists for.
  if (cfg.auth.allowedEmailDomains.length === 0 && !cfg.auth.openSignup) {
    refuse(
      ['auth', 'allowedEmailDomains'],
      'auth.allowedEmailDomains is empty in production — signup is closed to everyone, so ' +
        'nobody (not even an admin) can get in. Set AUTH_ALLOWED_EMAIL_DOMAINS to the ' +
        'comma-separated domains permitted to sign up (e.g. example.com), or set ' +
        'AUTH_OPEN_SIGNUP=true if this install is meant to accept public self-serve signups.',
    );
  }
});

export type AppConfig = z.infer<typeof AppConfigSchema>;
