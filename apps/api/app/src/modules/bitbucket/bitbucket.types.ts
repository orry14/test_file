/**
 * A Bitbucket workspace the connected user is a member of. Bitbucket's REST API
 * is addressed by workspace **slug** (there's no cloudId concept like Jira), so
 * we store the accessible workspaces on the account and let read endpoints
 * target one by slug.
 */
export interface BitbucketWorkspace {
  /** URL-safe slug used in API paths, e.g. "touchcastllc". */
  slug: string;
  /** Display name, e.g. "TouchCast". */
  name: string;
  /** Bitbucket workspace uuid, e.g. "{351ef443-...}". */
  uuid: string;
}

/**
 * A Bitbucket account a user has connected. Keyed by the Atlassian
 * `accountId` (stable across the user's Bitbucket identity), so one row covers
 * every workspace that account can reach.
 *
 * The refresh token is stored encrypted (`refreshTokenEnc`); the access token
 * is short-lived (~2h) and refreshed on demand.
 */
export interface BitbucketAccount {
  /** Atlassian account id — the natural key. */
  accountId: string;
  /** Id of the user that owns this connection. */
  userId: string;
  /** Bitbucket username (nickname), e.g. "jsmith". */
  username: string;
  /** Display name, e.g. "Jane Smith". */
  displayName: string;
  /** Workspaces this account can access, captured at connect time. */
  workspaces: BitbucketWorkspace[];
  /** Encrypted refresh token (never store the plaintext). */
  refreshTokenEnc: string;
  /** Last-minted access token. */
  accessToken: string;
  /** Epoch millis at which `accessToken` should be treated as expired. */
  accessTokenExpiresAt: number;
  /** Space-delimited scopes Bitbucket granted. */
  scope: string;
  /** ISO timestamp of the initial link. */
  connectedAt: string;
}

/** Bitbucket's response to an authorization-code or refresh-token grant. */
export interface BitbucketTokenResponse {
  access_token: string;
  /** Seconds until the access token expires (typically 7200). */
  expires_in: number;
  refresh_token?: string;
  /** Space-delimited granted scopes. */
  scopes?: string;
  token_type: string;
}

// ---- Normalized shapes returned to API clients -----------------------------

/** Slim summary of a Bitbucket user (repo owner, PR author, commit author). */
export interface BitbucketUserSummary {
  /** Atlassian account id, when present. */
  accountId?: string;
  uuid?: string;
  displayName: string;
  /** Bitbucket username / nickname, when present. */
  nickname?: string;
  avatarUrl?: string;
}

/** Normalized repository summary. */
export interface BitbucketRepoSummary {
  /** Repo slug, e.g. "team-management-api". */
  slug: string;
  name: string;
  /** "workspace/slug", e.g. "touchcastllc/team-management-api". */
  fullName: string;
  description: string;
  isPrivate: boolean;
  /** Primary language, "" if none. */
  language: string;
  /** Default branch name, e.g. "main". */
  mainBranch: string;
  /** ISO timestamp of the last update. */
  updatedOn: string;
  /** Web (html) URL on bitbucket.org. */
  url: string;
}

/** Normalized pull-request summary. */
export interface BitbucketPullRequestSummary {
  id: number;
  title: string;
  /** OPEN | MERGED | DECLINED | SUPERSEDED. */
  state: string;
  author: BitbucketUserSummary | null;
  /** Source branch name. */
  sourceBranch: string;
  /** Destination branch name. */
  destinationBranch: string;
  createdOn: string;
  updatedOn: string;
  /** Web (html) URL. */
  url: string;
}

/** Normalized commit summary. */
export interface BitbucketCommitSummary {
  /** Full 40-char commit hash. */
  hash: string;
  message: string;
  /** Raw author string ("Name <email>"), plus the resolved user when Bitbucket matched one. */
  author: { raw: string; user: BitbucketUserSummary | null };
  /** ISO commit date. */
  date: string;
  /** Web (html) URL. */
  url: string;
}

/**
 * A page of results. Bitbucket paginates with `page` / `pagelen` and reports
 * `size` (total, when cheap to compute) plus a `next` URL when more pages
 * exist. We surface `hasNext` rather than the raw cursor URL.
 */
export interface BitbucketPage<T> {
  values: T[];
  page: number;
  pagelen: number;
  /** Total count when Bitbucket returns one; -1 when it doesn't. */
  size: number;
  hasNext: boolean;
}

// ---- Raw Bitbucket REST 2.0 response shapes (only what we parse) -----------

export interface BitbucketRawUser {
  account_id?: string;
  uuid?: string;
  display_name?: string;
  nickname?: string;
  username?: string;
  links?: { avatar?: { href?: string } };
}

export interface BitbucketRawWorkspace {
  slug: string;
  name: string;
  uuid: string;
}

export interface BitbucketRawPage<T> {
  values?: T[];
  page?: number;
  pagelen?: number;
  size?: number;
  next?: string;
}

export interface BitbucketRawRepo {
  slug: string;
  name: string;
  full_name: string;
  description?: string;
  is_private?: boolean;
  language?: string;
  mainbranch?: { name?: string };
  updated_on?: string;
  links?: { html?: { href?: string } };
}

export interface BitbucketRawPullRequest {
  id: number;
  title: string;
  state: string;
  author?: BitbucketRawUser;
  source?: { branch?: { name?: string } };
  destination?: { branch?: { name?: string } };
  created_on?: string;
  updated_on?: string;
  links?: { html?: { href?: string } };
}

export interface BitbucketRawCommit {
  hash: string;
  message?: string;
  author?: { raw?: string; user?: BitbucketRawUser };
  date?: string;
  links?: { html?: { href?: string } };
}
