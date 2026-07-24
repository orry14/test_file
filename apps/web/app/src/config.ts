/**
 * App configuration — the API origin comes from `VITE_API_BASE_URL`, which Vite
 * inlines at BUILD time. Vercel supplies it per environment (Production /
 * Preview / Development), so a change to it only takes effect on a new build.
 *
 * This file used to derive the API host from `window.location.hostname` so one
 * bundle could serve every environment. That trick did not survive the spin-out
 * from Napster: the mapping hard-coded *.napster.ai / *.napsteraistage.com, and
 * its `default` branch sent EVERY other host — app.ropeteam.ai included — to
 * `team-management-api.napsterai.dev`. A Ropeteam deploy would have quietly
 * talked to another company's dev backend, with nothing on screen to say so.
 * Guessing the backend from the URL bar is the whole class of bug; an explicit
 * build input removes it.
 *
 * The one host mapping that stays is localhost, because there the *absence* of
 * an origin is the feature: '' makes calls same-origin so Vite's `/api` proxy
 * (dev server and preview server both — see vite.config.ts) forwards them to a
 * locally-running API. An explicit `VITE_API_BASE_URL` still wins there, which
 * is how you point a local UI at a deployed API.
 *
 * `window.__TCENV__` is gone. It existed to force the host→environment mapping
 * off its default on preview/one-off hosts; with the mapping deleted it no
 * longer selects anything. The build-time `VITE_TCENV` replaces it — the label
 * belongs to the build now, not to whoever can set a global on the page.
 */

export type Environment = 'dev' | 'stage' | 'production';

export interface AppConfig {
  apiBaseUrl: string;
  environment: Environment;
  /**
   * True when this build has no `VITE_API_BASE_URL` and is not being served
   * from localhost — i.e. a deploy that cannot reach any API. Exposed (rather
   * than only logged) so the UI can state the problem instead of leaving a user
   * staring at spinners; see the console error below.
   */
  misconfigured: boolean;
}

/**
 * The origin a build with no `VITE_API_BASE_URL` gets. `.invalid` is reserved by
 * RFC 2606 and resolves nowhere, which is exactly the point: every request dies
 * immediately with the reason spelled out in the network tab's URL column.
 *
 * The tempting alternative — fall back to '' and let calls go same-origin —
 * fails far worse: the SPA rewrite answers `/api/*` with index.html and a 200,
 * so the app reports "unexpected token '<'" from a dozen call sites and looks
 * like an API bug rather than a missing environment variable.
 */
export const API_BASE_URL_NOT_CONFIGURED = 'https://vite-api-base-url-not-configured.invalid';

/**
 * Hosts where the Vite proxy, not a configured origin, is the transport. `::1`
 * shows up as `[::1]` in `location.hostname`, and `*.localhost` resolves to
 * loopback per RFC 6761 — both are the same machine, so both get the proxy.
 */
const isLocalHost = (hostname: string): boolean =>
  hostname === 'localhost' ||
  hostname === '127.0.0.1' ||
  hostname === '::1' ||
  hostname === '[::1]' ||
  hostname.endsWith('.localhost');

/**
 * Which deployment this bundle believes it is. Nothing in the app routes on it
 * today — it exists for logging/telemetry labels — so the rule is deliberately
 * blunt: an explicit build-time label wins, localhost is 'dev', and anything
 * else is assumed to be 'production'. Assuming production for an unlabelled
 * host is the conservative direction: if something ever gates a debug affordance
 * on `environment`, an unlabelled deploy should get the locked-down branch.
 */
export const resolveEnvironment = (hostname: string, envOverride?: string): Environment => {
  if (envOverride === 'production' || envOverride === 'stage' || envOverride === 'dev') {
    return envOverride;
  }
  return isLocalHost(hostname) ? 'dev' : 'production';
};

/**
 * The origin every API call is prefixed with. Pure on purpose — the loud
 * complaining about a missing value happens once at module scope, not on every
 * call site that asks for a URL.
 *
 * `configuredBaseUrl` is used as given apart from surrounding whitespace (env
 * var UIs love a stray newline) and a trailing slash, which every caller would
 * otherwise turn into `https://api.ropeteam.ai//api/...`.
 */
export const resolveApiBaseUrl = (hostname: string, configuredBaseUrl?: string): string => {
  const configured = (configuredBaseUrl ?? '').trim().replace(/\/+$/, '');
  if (configured) return configured;

  // Unconfigured on localhost is the normal development path, not a mistake:
  // '' keeps calls same-origin so Vite's /api proxy forwards them to the API
  // running on :3000. It is the only place an empty origin is correct.
  if (isLocalHost(hostname)) return '';

  // Unconfigured on a real host is a broken deploy. Say so in the URL.
  return API_BASE_URL_NOT_CONFIGURED;
};

const hostname = typeof window !== 'undefined' ? window.location.hostname : '';

// `import.meta.env` values are string literals substituted at build time, so
// these reads compile away to constants — there is no runtime lookup to guard.
const configuredApiBaseUrl = import.meta.env.VITE_API_BASE_URL as string | undefined;
const environmentLabel = import.meta.env.VITE_TCENV as string | undefined;

const apiBaseUrl = resolveApiBaseUrl(hostname, configuredApiBaseUrl);
const misconfigured = apiBaseUrl === API_BASE_URL_NOT_CONFIGURED;

if (misconfigured) {
  // Shout once, at load, before any feature has a chance to blame the network.
  // Naming the variable *and* the fact that it is baked in at build time is the
  // difference between a one-line fix and an afternoon of redeploying with the
  // Vercel setting already correct and wondering why nothing changed.
  console.error(
    `[ropeteam] VITE_API_BASE_URL is not set — this build (served from ${hostname})\n` +
      'has no API origin, so every request will fail against a deliberately\n' +
      `unresolvable host (${API_BASE_URL_NOT_CONFIGURED}).\n` +
      'Set VITE_API_BASE_URL (e.g. https://api.ropeteam.ai) in the Vercel project\n' +
      'environment variables, then REDEPLOY: Vite inlines it at build time, so\n' +
      'changing the variable alone does not fix a build that already shipped.',
  );
}

export const config: AppConfig = {
  apiBaseUrl,
  environment: resolveEnvironment(hostname, environmentLabel),
  misconfigured,
};
