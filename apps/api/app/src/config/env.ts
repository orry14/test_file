import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Logger } from '@nestjs/common';
import { AppConfig, AppConfigSchema } from './config.schema.js';
import { resolveDataMode, resolveBlobContainer, resolveDataTable } from './data-mode.js';

const logger = new Logger('Config');
const here = dirname(fileURLToPath(import.meta.url));

/**
 * Environments that run on infrastructure nobody is watching from a terminal.
 * The distinction matters for exactly one reason: these must never silently
 * fall back to `coder.json`. That file is a developer's laptop config — it
 * points at a local database and the console mail transport — and a hosted
 * process that quietly adopts it looks healthy while serving from the wrong
 * everything. Anything not listed here is treated as local dev.
 */
const HOSTED_ENVS = new Set(['dev', 'stage', 'production']);

/**
 * Resolves to `src/config` at dev time and `build/config` at runtime — nest-cli's
 * `assets` directive copies `config/*.json` into `build/config/` on `nest build`,
 * which is how `coder.json` reaches a locally-built process.
 */
function configDir(): string {
  return here;
}

/**
 * The running environment name, from `TCENV`. `prod` is folded into
 * `production` because the production guard rails in config.schema.ts key off
 * that exact string — a deploy labelled `TCENV=prod` must not be the reason
 * they silently don't fire.
 */
function resolveEnvName(): string {
  const raw = (process.env.TCENV ?? 'coder').trim().toLowerCase();
  return raw === 'prod' ? 'production' : raw;
}

function readJson<T = unknown>(path: string): T | null {
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, 'utf-8')) as T;
  } catch (err) {
    logger.error(`Failed to parse ${path}: ${(err as Error).message}`);
    return null;
  }
}

/**
 * Recursive deep merge — `source` overrides `target` at every level. Plain
 * objects merge; arrays + primitives replace wholesale. Replacement (rather
 * than concatenation) is the right rule for arrays here: `SERVER_CORS_ORIGINS`
 * is a complete allowlist, not an addition to one, and the same goes for the
 * auth domain lists.
 */
function deepMerge<T extends Record<string, unknown>>(target: T, source: Partial<T>): T {
  const result = { ...target };
  for (const key in source) {
    if (!Object.prototype.hasOwnProperty.call(source, key)) continue;
    const s = source[key];
    const t = result[key];
    if (
      s &&
      typeof s === 'object' &&
      !Array.isArray(s) &&
      t &&
      typeof t === 'object' &&
      !Array.isArray(t)
    ) {
      result[key] = deepMerge(
        t as Record<string, unknown>,
        s as Record<string, unknown>,
      ) as T[Extract<keyof T, string>];
    } else {
      result[key] = s as T[Extract<keyof T, string>];
    }
  }
  return result;
}

// ─── env-var → config-path plumbing ──────────────────────────────────────────

type JsonObject = Record<string, unknown>;

/**
 * A trimmed env var, or `undefined` when it is absent or blank.
 *
 * Blank is treated as absent throughout. Hosting dashboards make it very easy
 * to create a variable and leave its value empty, and "set but empty" almost
 * never means "override this to nothing" — it means somebody hasn't filled it
 * in yet. Letting a blank win would replace a good default with garbage; this
 * way the default survives and the schema still complains about anything that
 * was genuinely required. (`bootstrap/strip-empty-env.ts` deletes empty vars
 * outright at process start, but the seed/CLI tools import this loader without
 * that bootstrap, so it is re-applied here rather than assumed.)
 */
function str(v: string | undefined): string | undefined {
  const trimmed = v?.trim();
  return trimmed ? trimmed : undefined;
}

/** Comma-separated list → string[]. Blank entries are dropped, not preserved. */
function csv(v: string | undefined): string[] | undefined {
  const raw = str(v);
  if (raw === undefined) return undefined;
  const items = raw
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  return items.length > 0 ? items : undefined;
}

/**
 * Numeric env var. A non-numeric value is warned about and dropped rather than
 * passed through as `NaN`: the schema's error for `NaN` ("Expected number")
 * reads like a code bug, whereas the warning names the variable that is wrong.
 */
function num(name: string, v: string | undefined): number | undefined {
  const raw = str(v);
  if (raw === undefined) return undefined;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) {
    logger.warn(`${name}="${raw}" is not a number — ignoring it and keeping the configured value.`);
    return undefined;
  }
  return parsed;
}

/** Boolean env var. Anything that isn't an affirmative spelling reads as false. */
function bool(v: string | undefined): boolean | undefined {
  const raw = str(v)?.toLowerCase();
  if (raw === undefined) return undefined;
  return raw === 'true' || raw === '1' || raw === 'yes' || raw === 'on';
}

/**
 * `DB_DRIVER`, validated here instead of by the schema. An unrecognised value
 * is dropped with a warning because `AppConfigService.dbDriver()` has always
 * treated anything it doesn't recognise as "auto-select" — a typo in this
 * variable should not be the thing that stops a deploy, since the auto-select
 * lands on the same backend the URL implies anyway.
 *
 * `MAIL_PROVIDER` deliberately does NOT get the same leniency: falling back
 * from a typo'd provider would mean silently reverting to `console` and never
 * delivering an OTP again, so that one is left to fail loudly in the schema.
 */
function driver(v: string | undefined): string | undefined {
  const raw = str(v)?.toLowerCase();
  if (raw === undefined) return undefined;
  if (raw === 'postgres' || raw === 'memory') return raw;
  logger.warn(
    `DB_DRIVER="${raw}" is not one of postgres|memory — ignoring it (auto-select applies).`,
  );
  return undefined;
}

/**
 * Write `value` at a dotted path (`"mail.resend.apiKey"`), creating the
 * intermediate objects. A value of `undefined` writes nothing and returns
 * false — that return is what lets the caller record *which* variables were
 * actually supplied, which in turn is what makes the "nothing is configured"
 * error below able to name them.
 */
function setIfPresent(target: JsonObject, path: string, value: unknown): boolean {
  if (value === undefined) return false;
  const keys = path.split('.');
  const leaf = keys.pop() as string;
  let node = target;
  for (const key of keys) {
    const next = node[key];
    if (!next || typeof next !== 'object' || Array.isArray(next)) node[key] = {};
    node = node[key] as JsonObject;
  }
  node[leaf] = value;
  return true;
}

/**
 * The authoritative env-var → config-path mapping, and the only place new
 * variables should be added.
 *
 * Reported alongside the overlay is the list of variables that were actually
 * present, so the loader can distinguish "no configuration was supplied" from
 * "configuration was supplied but is wrong" — two very different deploy
 * failures that used to produce the same silent fallback.
 *
 * `PORT`, `DB_DRIVER` and `DATABASE_URL` are also read straight from
 * `process.env` by AppConfigService (see `port`, `dbDriver()`, `postgresUrl`)
 * for historical reasons. They are mirrored here anyway so the validated blob
 * — which is what gets logged, health-checked, and reasoned about — tells the
 * truth about what the process is actually using.
 */
function buildEnvOverlay(): { overlay: JsonObject; supplied: string[] } {
  const overlay: JsonObject = {};
  const supplied: string[] = [];
  const env = process.env;

  const put = (name: string, path: string, value: unknown): void => {
    if (setIfPresent(overlay, path, value)) supplied.push(name);
  };

  // `env` is normalised (prod → production) rather than passed through raw.
  if (str(env.TCENV) !== undefined) put('TCENV', 'env', resolveEnvName());

  put('PORT', 'server.port', num('PORT', env.PORT));
  put('SERVER_CORS_ORIGINS', 'server.corsOrigins', csv(env.SERVER_CORS_ORIGINS));

  put('AUTH_JWT_SECRET', 'auth.jwtSecret', str(env.AUTH_JWT_SECRET));
  put('AUTH_JWT_EXPIRES_IN', 'auth.jwtExpiresIn', str(env.AUTH_JWT_EXPIRES_IN));
  put('AUTH_OTP_LENGTH', 'auth.otpLength', num('AUTH_OTP_LENGTH', env.AUTH_OTP_LENGTH));
  put(
    'AUTH_OTP_TTL_SECONDS',
    'auth.otpTtlSeconds',
    num('AUTH_OTP_TTL_SECONDS', env.AUTH_OTP_TTL_SECONDS),
  );
  put(
    'AUTH_ALLOWED_EMAIL_DOMAINS',
    'auth.allowedEmailDomains',
    csv(env.AUTH_ALLOWED_EMAIL_DOMAINS),
  );
  put('AUTH_OPEN_SIGNUP', 'auth.openSignup', bool(env.AUTH_OPEN_SIGNUP));
  put('TURNSTILE_SECRET_KEY', 'auth.turnstileSecret', str(env.TURNSTILE_SECRET_KEY));
  put(
    'AUTH_BOOTSTRAP_ADMIN_EMAILS',
    'auth.bootstrapAdminEmails',
    csv(env.AUTH_BOOTSTRAP_ADMIN_EMAILS),
  );
  put(
    'AUTH_PLATFORM_OPERATOR_EMAILS',
    'auth.platformOperatorEmails',
    csv(env.AUTH_PLATFORM_OPERATOR_EMAILS),
  );

  put('DB_DRIVER', 'dbDriver', driver(env.DB_DRIVER));
  put('DATABASE_URL', 'database.url', str(env.DATABASE_URL));
  put('PG_SSL', 'database.ssl', bool(env.PG_SSL));

  put('MAIL_PROVIDER', 'mail.provider', str(env.MAIL_PROVIDER)?.toLowerCase());
  put('MAIL_FROM_ADDRESS', 'mail.fromAddress', str(env.MAIL_FROM_ADDRESS));
  put('MAIL_FROM_NAME', 'mail.fromName', str(env.MAIL_FROM_NAME));
  put('RESEND_API_KEY', 'mail.resend.apiKey', str(env.RESEND_API_KEY));
  put('RESEND_WEBHOOK_SECRET', 'mail.resend.webhookSecret', str(env.RESEND_WEBHOOK_SECRET));

  // Napster Omniagent (companion/twin vendor). The API key stays env-only
  // (TWIN_PLATFORM_API_KEY, read directly by the client); the base URL is
  // ordinary config and was previously reachable only through a JSON file,
  // which no hosted deployment has.
  put('TWIN_PLATFORM_BASE_URL', 'twinPlatform.baseUrl', str(env.TWIN_PLATFORM_BASE_URL));

  return { overlay, supplied };
}

/**
 * Config paths → the env var that sets them, used to turn a Zod complaint
 * ("auth.jwtSecret: Required") into something actionable from a deploy log
 * ("→ set AUTH_JWT_SECRET"). Longest-prefix match, so a missing `auth` object
 * still points somewhere useful.
 */
const ENV_VAR_BY_PATH: Record<string, string> = {
  env: 'TCENV',
  'server.port': 'PORT',
  'server.corsOrigins': 'SERVER_CORS_ORIGINS',
  auth: 'AUTH_JWT_SECRET (and the other AUTH_* variables)',
  'auth.jwtSecret': 'AUTH_JWT_SECRET',
  'auth.jwtExpiresIn': 'AUTH_JWT_EXPIRES_IN',
  'auth.otpLength': 'AUTH_OTP_LENGTH',
  'auth.otpTtlSeconds': 'AUTH_OTP_TTL_SECONDS',
  'auth.allowedEmailDomains': 'AUTH_ALLOWED_EMAIL_DOMAINS',
  'auth.openSignup': 'AUTH_OPEN_SIGNUP',
  'auth.turnstileSecret': 'TURNSTILE_SECRET_KEY',
  'auth.bootstrapAdminEmails': 'AUTH_BOOTSTRAP_ADMIN_EMAILS',
  'auth.platformOperatorEmails': 'AUTH_PLATFORM_OPERATOR_EMAILS',
  dbDriver: 'DB_DRIVER',
  'database.url': 'DATABASE_URL',
  'database.ssl': 'PG_SSL',
  'mail.provider': 'MAIL_PROVIDER',
  'mail.fromAddress': 'MAIL_FROM_ADDRESS',
  'mail.fromName': 'MAIL_FROM_NAME',
  'mail.resend.apiKey': 'RESEND_API_KEY',
  'mail.resend.webhookSecret': 'RESEND_WEBHOOK_SECRET',
  'twinPlatform.baseUrl': 'TWIN_PLATFORM_BASE_URL',
};

function envVarHint(path: string): string {
  let match = '';
  for (const known of Object.keys(ENV_VAR_BY_PATH)) {
    if ((path === known || path.startsWith(`${known}.`)) && known.length > match.length) {
      match = known;
    }
  }
  return match ? `  → set ${ENV_VAR_BY_PATH[match]}` : '';
}

/**
 * Variables that select an environment without configuring one. `TCENV` is
 * always set on a hosted service — if it counted as configuration, "somebody
 * set at least one variable" would be true even on a service whose Variables
 * tab is otherwise empty, and the precise error below could never fire.
 */
const NON_CONFIGURING_VARS = new Set(['TCENV']);

/** The variables a hosted deploy cannot come up without, for the fatal message below. */
const HOSTED_REQUIRED_VARS = [
  'AUTH_JWT_SECRET',
  'AUTH_ALLOWED_EMAIL_DOMAINS',
  'AUTH_BOOTSTRAP_ADMIN_EMAILS',
  'SERVER_CORS_ORIGINS',
  'DATABASE_URL',
  'MAIL_PROVIDER',
  'MAIL_FROM_ADDRESS',
  'RESEND_API_KEY (when MAIL_PROVIDER=resend)',
];

// ─── loader ──────────────────────────────────────────────────────────────────

/**
 * Load + validate the application configuration.
 *
 * Config comes from the environment, in this order (later wins):
 *
 *   1. `APP_CONFIG_JSON` — one env var holding the entire AppConfig blob as
 *      JSON. The escape hatch for anything the flat variables below don't
 *      cover (OAuth clients, the ropeteam section), and the fastest way to
 *      move a whole environment's settings in one place.
 *   2. `src/config/coder.json` — LOCAL DEV ONLY, and only when (1) is absent.
 *      Never read in a hosted environment; see HOSTED_ENVS.
 *   3. The individual UPPER_SNAKE variables (TCENV, AUTH_JWT_SECRET,
 *      MAIL_PROVIDER, …), deep-merged over whichever of the above applied.
 *      A single variable always wins over the blob it overlays, so a hotfix is
 *      one dashboard edit rather than a hand-edited JSON string.
 *
 * This replaced an Azure App Configuration fetch. The mechanism that had to go
 * with it was the fallback: when the fetch failed, the loader logged a warning
 * and booted from `coder.json` anyway. A warning is not a deploy failure —
 * nobody sees it — so a pod with a bad credential would come up serving a
 * developer's local settings and stay that way. Hosted environments now fail
 * closed, loudly, naming the variables that are missing.
 */
export async function loadAppConfig(): Promise<AppConfig> {
  const env = resolveEnvName();
  const hosted = HOSTED_ENVS.has(env);

  const { blob: base, source: baseSource } = loadBaseConfig(hosted);
  const { overlay, supplied } = buildEnvOverlay();

  const configuring = supplied.filter((name) => !NON_CONFIGURING_VARS.has(name));
  if (!base && configuring.length === 0) {
    throw new Error(missingConfigMessage(env, hosted));
  }

  const merged = base ? deepMerge(base, overlay) : overlay;
  const source = describeSource(baseSource, supplied);
  return validateOrThrow(merged, env, source);
}

/**
 * The blob the env overlay is applied on top of: `APP_CONFIG_JSON` if present,
 * otherwise `coder.json` — but only outside a hosted environment.
 */
function loadBaseConfig(hosted: boolean): { blob: JsonObject | null; source: string | null } {
  const raw = str(process.env.APP_CONFIG_JSON);
  if (raw !== undefined) {
    // A malformed blob is fatal rather than skipped. Whoever set this variable
    // meant it to be the configuration; quietly ignoring it and booting from
    // defaults is how you end up debugging the wrong environment for an hour.
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      throw new Error(
        `APP_CONFIG_JSON is not valid JSON: ${(err as Error).message}. ` +
          'It must contain the whole AppConfig object (see src/config/coder.json.example).',
      );
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('APP_CONFIG_JSON must be a JSON object, not an array or scalar.');
    }
    return { blob: parsed as JsonObject, source: 'APP_CONFIG_JSON' };
  }

  if (hosted) return { blob: null, source: null };

  const path = join(configDir(), 'coder.json');
  const blob = readJson<JsonObject>(path);
  return blob ? { blob, source: 'coder.json' } : { blob: null, source: null };
}

function describeSource(baseSource: string | null, supplied: string[]): string {
  const overlay = supplied.length > 0 ? `env vars [${supplied.join(', ')}]` : null;
  if (baseSource && overlay) return `${baseSource} + ${overlay}`;
  return baseSource ?? overlay ?? 'defaults';
}

function missingConfigMessage(env: string, hosted: boolean): string {
  if (hosted) {
    return (
      `TCENV=${env} is a hosted environment but no configuration was supplied. ` +
      'Set APP_CONFIG_JSON to the full config blob, or set the individual variables — ' +
      `at minimum:\n  ${HOSTED_REQUIRED_VARS.join('\n  ')}\n` +
      'Refusing to fall back to src/config/coder.json: those are local-development ' +
      'values and would point this deploy at the wrong database and mail transport.'
    );
  }
  return (
    `No configuration found for TCENV=${env}. Copy src/config/coder.json.example to ` +
    `${join(configDir(), 'coder.json')} and fill it in, or set APP_CONFIG_JSON / the ` +
    'individual AUTH_*, MAIL_*, DATABASE_URL variables in your environment.'
  );
}

function validateOrThrow(blob: unknown, env: string, source: string): AppConfig {
  const parsed = AppConfigSchema.safeParse(blob);
  if (!parsed.success) {
    logger.error(`Config validation failed (source: ${source}):`);
    for (const issue of parsed.error.issues) {
      const path = issue.path.join('.');
      logger.error(`  ${path || '(root)'}: ${issue.message}${envVarHint(path)}`);
    }
    throw new Error('Invalid configuration — see logs above');
  }
  const cfg = parsed.data;
  applyDataMode(cfg);
  const postgresOn = Boolean(process.env.DATABASE_URL || cfg.database.url);
  logger.log(
    `Loaded config from ${source} (TCENV=${env}, postgres=${postgresOn ? 'on' : 'off'}, ` +
      `mail=${cfg.mail.provider}, dataMode=${resolveDataMode()}, ` +
      `table=${cfg.database.tableName})`,
  );
  return cfg;
}

/**
 * Apply the DATA_MODE override in place: when `DATA_MODE=demo`, repoint every
 * persistent sink at its demo counterpart so repositories, seeders, and the
 * health check transparently read/write dummy data instead of real data.
 * Real mode (the default) leaves config untouched. See ./data-mode.ts.
 *
 * Three sinks, not one. Swapping only the documents table still left demo runs
 * writing avatars into the real blob container and — since the Ropeteam enrol
 * flow mails the invitee — sending real mail to real colleagues. Demo must
 * not be able to touch anything that outlives the process, so blob storage gets
 * its own container and mail is forced to the console transport (logged, never
 * delivered). Anything added here later must be swapped here too.
 *
 * This runs AFTER validation, which is why forcing `mail.provider` to "console"
 * does not trip the schema's production guard against exactly that value. That
 * ordering is deliberate: the guard exists to catch a *misconfigured* deploy,
 * whereas demo mode is a caller explicitly asking not to deliver mail.
 */
function applyDataMode(cfg: AppConfig): void {
  if (resolveDataMode() !== 'demo') return;

  const realTable = cfg.database.tableName;
  cfg.database.tableName = resolveDataTable(realTable);

  const realBlob = cfg.storage.containerName;
  if (realBlob) cfg.storage.containerName = resolveBlobContainer(realBlob);

  const realMail = cfg.mail.provider;
  cfg.mail.provider = 'console';

  logger.warn(
    `DATA_MODE=demo — using DEMO dataset; real data is untouched.\n` +
      `  postgres table:   "${realTable}" → "${cfg.database.tableName}"\n` +
      `  blob container:   "${realBlob || '(none)'}" → "${cfg.storage.containerName || '(none)'}"\n` +
      `  mail transport:   "${realMail}" → "console" (mail is logged, never delivered)`,
  );
}
