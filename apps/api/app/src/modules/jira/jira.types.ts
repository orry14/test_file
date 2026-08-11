/**
 * A Jira Cloud site (Atlassian "resource") the user granted access to. One
 * Atlassian login can have access to several sites; we store the list on the
 * connected account so callers know which `cloudId` to address.
 */
export interface JiraResource {
  /** Atlassian "cloudId" — used in API URLs: https://api.atlassian.com/ex/jira/{cloudId}/... */
  id: string;
  /** Site name, e.g. "acme". */
  name: string;
  /** Site URL, e.g. "https://acme.atlassian.net". */
  url: string;
  /** Scopes granted on this site. */
  scopes: string[];
  avatarUrl?: string;
}

/**
 * A Jira Cloud account a user has connected. Keyed by the Atlassian `accountId`
 * (globally unique across sites), so one row covers all the sites that account
 * can reach.
 *
 * The refresh token is stored encrypted (`refreshTokenEnc`); the access token
 * is short-lived (~1h) and refreshed on demand. Atlassian rotates refresh
 * tokens, so the stored one is replaced whenever a refresh returns a new value.
 */
export interface JiraAccount {
  /** Atlassian account id — the natural key. */
  accountId: string;
  /** Id of the user that owns this connection. */
  userId: string;
  /** Atlassian account email (from /myself). */
  email: string;
  /** Display name (from /myself). */
  name: string;
  /** Sites this account can access, as returned by /oauth/token/accessible-resources. */
  resources: JiraResource[];
  /** Encrypted refresh token (never store the plaintext). */
  refreshTokenEnc: string;
  /** Last-minted access token. */
  accessToken: string;
  /** Epoch millis at which `accessToken` should be treated as expired. */
  accessTokenExpiresAt: number;
  /** Space-delimited scopes Atlassian granted. */
  scope: string;
  /** ISO timestamp of the initial link. */
  connectedAt: string;
}

/** Atlassian's response to an authorization-code or refresh-token grant. */
export interface JiraTokenResponse {
  access_token: string;
  expires_in: number;
  refresh_token?: string;
  scope?: string;
  token_type: string;
}

/** A single entry in /oauth/token/accessible-resources. */
export interface JiraAccessibleResource {
  id: string;
  name: string;
  url: string;
  scopes: string[];
  avatarUrl?: string;
}

/** What Atlassian's identity lookup returns (subset we use). */
export interface JiraMe {
  account_id: string;
  email: string;
  name: string;
  picture?: string;
}

/** Slim summary of an Atlassian user (assignee / reporter / mention target). */
export interface JiraUserSummary {
  accountId: string;
  displayName: string;
  /** Often hidden by Jira privacy settings — may be undefined even on real users. */
  email?: string;
  avatarUrl?: string;
}

/** Normalized Jira issue summary returned to API clients. */
export interface JiraIssueSummary {
  id: string;
  key: string;
  summary: string;
  /** Status name (e.g. "In Progress") + statusCategory key (`new` | `indeterminate` | `done`). */
  status: { name: string; category: string };
  priority: string | null;
  assignee: JiraUserSummary | null;
  reporter: JiraUserSummary | null;
  issueType: string;
  projectKey: string;
  /** ISO. */
  updated: string;
  /** ISO. */
  created: string;
  /** Browse URL on the Jira site, e.g. https://acme.atlassian.net/browse/PROJ-1. */
  url: string;
}

/** Normalized Jira project summary. */
export interface JiraProjectSummary {
  id: string;
  key: string;
  name: string;
  projectTypeKey: string;
  /** Browse URL on the Jira site. */
  url: string;
  avatarUrl?: string;
}

/**
 * Paginated JQL search result.
 *
 * Atlassian removed the offset-paginated `/rest/api/3/search` endpoint and
 * replaced it with cursor-paginated `/rest/api/3/search/jql`. The new endpoint
 * does **not** return a `total` count. We keep the legacy `total` / `startAt` /
 * `maxResults` fields on the wire for backward compatibility:
 *
 *   - `total`        = -1 sentinel meaning "unknown" (Jira no longer tells us)
 *   - `startAt`      = always 0 (cursor pagination has no offset)
 *   - `maxResults`   = the page size we requested
 *
 * New clients should use `nextPageToken` / `isLast` for pagination instead.
 */
export interface JiraSearchResult {
  issues: JiraIssueSummary[];
  /** -1 means "unknown" (Jira's new search/jql endpoint doesn't return a total). */
  total: number;
  /** Always 0 — cursor pagination doesn't have an offset. Kept for back-compat. */
  startAt: number;
  maxResults: number;
  /** Opaque cursor for the next page. Null when there are no more pages. */
  nextPageToken: string | null;
  /** True when this is the last page (no more results). */
  isLast: boolean;
}

/** Paginated project-search result. */
export interface JiraProjectListResult {
  projects: JiraProjectSummary[];
  total: number;
  startAt: number;
  maxResults: number;
}

// ---- Raw Jira REST v3 response shapes (only what we parse) -----------------

export interface JiraRawAvatarUrls {
  '48x48'?: string;
  '24x24'?: string;
}

export interface JiraRawUser {
  accountId: string;
  displayName: string;
  emailAddress?: string;
  avatarUrls?: JiraRawAvatarUrls;
}

export interface JiraRawIssue {
  id: string;
  key: string;
  self?: string;
  fields: {
    summary?: string;
    status?: { name?: string; statusCategory?: { key?: string } };
    priority?: { name?: string };
    assignee?: JiraRawUser | null;
    reporter?: JiraRawUser | null;
    issuetype?: { name?: string };
    project?: { key?: string };
    created?: string;
    updated?: string;
  };
}

/**
 * Raw shape of the new `/rest/api/3/search/jql` response. Note the absence of
 * `total` / `startAt` / `maxResults` — the new endpoint paginates by cursor.
 */
export interface JiraRawSearchResponse {
  issues?: JiraRawIssue[];
  /** Opaque cursor for the next page. Absent/null when this is the last page. */
  nextPageToken?: string | null;
  /** True when this is the last page. */
  isLast?: boolean;
}

export interface JiraRawProject {
  id: string;
  key: string;
  name: string;
  projectTypeKey?: string;
  avatarUrls?: JiraRawAvatarUrls;
}

export interface JiraRawProjectSearchResponse {
  values?: JiraRawProject[];
  total?: number;
  startAt?: number;
  maxResults?: number;
}

// ---- Write API shapes ------------------------------------------------------

/** Arguments accepted by JiraApiService.createIssue (the slim public contract). */
export interface CreateIssueParams {
  projectKey: string;
  issueType: string;
  summary: string;
  /** Plain text — the service wraps it as ADF before sending to Jira. */
  description?: string;
  /** Atlassian accountId of the assignee. Omit to leave unassigned. */
  assigneeAccountId?: string;
  /** Priority name (project-dependent). Omit to let Jira pick the default. */
  priority?: string;
}

/** What `POST /rest/api/3/issue` returns. */
export interface JiraCreatedIssue {
  id: string;
  key: string;
  /** Browse URL on the Jira site — we synthesize this from the site URL. */
  url: string;
}

/** A single transition available on an issue's current workflow node. */
export interface JiraTransitionSummary {
  id: string;
  name: string;
  /** The status this transition moves the issue *to*. */
  to: { name: string; category: string };
}

/** Response shape for GET /rest/api/3/issue/{key}/transitions. */
export interface JiraRawTransitionsResponse {
  transitions?: Array<{
    id: string;
    name: string;
    to?: { name?: string; statusCategory?: { key?: string } };
  }>;
}

/** Response shape for POST /rest/api/3/issue. */
export interface JiraRawCreateIssueResponse {
  id: string;
  key: string;
  self?: string;
}

/**
 * Atlassian Document Format — Jira REST v3 requires rich-text fields
 * (description, comment body, ...) in this shape, not plain strings. We only
 * ever build the "single paragraph of plain text" variant.
 */
export interface AtlassianDocument {
  version: 1;
  type: 'doc';
  content: Array<{
    type: 'paragraph';
    content: Array<{ type: 'text'; text: string }>;
  }>;
}
