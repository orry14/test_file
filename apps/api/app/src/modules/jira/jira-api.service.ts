import { Injectable } from '@nestjs/common';
import { JiraOAuthService } from './jira-oauth.service.js';
import type {
  AtlassianDocument,
  CreateIssueParams,
  JiraCreatedIssue,
  JiraIssueSummary,
  JiraProjectListResult,
  JiraProjectSummary,
  JiraRawCreateIssueResponse,
  JiraRawIssue,
  JiraRawProject,
  JiraRawProjectSearchResponse,
  JiraRawSearchResponse,
  JiraRawTransitionsResponse,
  JiraRawUser,
  JiraSearchResult,
  JiraTransitionSummary,
  JiraUserSummary,
} from './jira.types.js';

/** Jira REST v3 is reached via Atlassian's gateway, scoped by cloudId. */
const JIRA_API_BASE = 'https://api.atlassian.com/ex/jira';

/** Fields requested from search — keep in sync with the JiraIssueSummary fields. */
const ISSUE_FIELDS = [
  'summary',
  'status',
  'priority',
  'assignee',
  'reporter',
  'issuetype',
  'project',
  'created',
  'updated',
].join(',');

const DEFAULT_MAX_RESULTS = 25;
const MAX_PAGE = 100;

/**
 * Read + write wrapper over Jira Cloud REST v3. Gets a valid access token from
 * JiraOAuthService, attaches it as a bearer, refreshes + retries once on a 401.
 *
 * Every method takes an `(accountId, cloudId)` pair. The caller (controller) is
 * responsible for verifying the cloudId belongs to the account — see
 * JiraOAuthService.getAccountForCloudId.
 */
@Injectable()
export class JiraApiService {
  constructor(private readonly oauth: JiraOAuthService) {}

  /**
   * Run a JQL search and return normalized issue summaries.
   *
   * Uses `/rest/api/3/search/jql` (Atlassian removed the older `/search` in
   * 2024; it returns 410 Gone on newer sites). The new endpoint paginates by
   * cursor — pass the previous response's `nextPageToken` to fetch the next
   * page. The legacy `startAt` option is accepted for back-compat but it's a
   * no-op now (cursor pagination has no offset).
   */
  async search(
    accountId: string,
    cloudId: string,
    jql: string,
    opts: { startAt?: number; maxResults?: number; nextPageToken?: string } = {},
  ): Promise<JiraSearchResult> {
    const maxResults = clampPage(opts.maxResults);
    const params = new URLSearchParams({
      jql,
      maxResults: String(maxResults),
      fields: ISSUE_FIELDS,
    });
    if (opts.nextPageToken) params.set('nextPageToken', opts.nextPageToken);
    const data = await this.call<JiraRawSearchResponse>(
      accountId,
      cloudId,
      `/rest/api/3/search/jql?${params.toString()}`,
    );
    const siteUrl = await this.siteUrl(accountId, cloudId);
    const issues = (data.issues ?? []).map((i) => toIssueSummary(i, siteUrl));
    const isLast = data.isLast ?? !data.nextPageToken;
    return {
      issues,
      // Jira's new endpoint doesn't return a total — synthesize one for the
      // legacy field. On the last page we know exactly how many came back;
      // otherwise -1 signals "unknown" to callers.
      total: isLast ? issues.length : -1,
      startAt: 0,
      maxResults,
      nextPageToken: data.nextPageToken ?? null,
      isLast,
    };
  }

  /** Convenience wrapper: the connected user's open assigned issues, newest first. */
  listAssignedIssues(
    accountId: string,
    cloudId: string,
    opts: { startAt?: number; maxResults?: number; nextPageToken?: string } = {},
  ): Promise<JiraSearchResult> {
    return this.search(
      accountId,
      cloudId,
      'assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC',
      opts,
    );
  }

  /** Fetch a single issue by id or key (e.g. "PROJ-1"). */
  async getIssue(accountId: string, cloudId: string, idOrKey: string): Promise<JiraIssueSummary> {
    const params = new URLSearchParams({ fields: ISSUE_FIELDS });
    const raw = await this.call<JiraRawIssue>(
      accountId,
      cloudId,
      `/rest/api/3/issue/${encodeURIComponent(idOrKey)}?${params.toString()}`,
    );
    return toIssueSummary(raw, await this.siteUrl(accountId, cloudId));
  }

  /** List projects on the site (paginated). */
  async listProjects(
    accountId: string,
    cloudId: string,
    opts: { startAt?: number; maxResults?: number } = {},
  ): Promise<JiraProjectListResult> {
    const maxResults = clampPage(opts.maxResults);
    const startAt = Math.max(opts.startAt ?? 0, 0);
    const params = new URLSearchParams({
      startAt: String(startAt),
      maxResults: String(maxResults),
    });
    const data = await this.call<JiraRawProjectSearchResponse>(
      accountId,
      cloudId,
      `/rest/api/3/project/search?${params.toString()}`,
    );
    const siteUrl = await this.siteUrl(accountId, cloudId);
    return {
      projects: (data.values ?? []).map((p) => toProjectSummary(p, siteUrl)),
      total: data.total ?? 0,
      startAt: data.startAt ?? startAt,
      maxResults: data.maxResults ?? maxResults,
    };
  }

  // ---- Write API ---------------------------------------------------------

  /**
   * Create a new Jira issue. `description` is plain text — wrapped as ADF
   * before sending (Jira REST v3 requires rich-text fields to be ADF).
   */
  async createIssue(
    accountId: string,
    cloudId: string,
    params: CreateIssueParams,
  ): Promise<JiraCreatedIssue> {
    const fields: Record<string, unknown> = {
      project: { key: params.projectKey },
      issuetype: { name: params.issueType },
      summary: params.summary,
    };
    if (params.description) fields.description = toAdf(params.description);
    if (params.assigneeAccountId) fields.assignee = { accountId: params.assigneeAccountId };
    if (params.priority) fields.priority = { name: params.priority };

    const data = await this.call<JiraRawCreateIssueResponse>(
      accountId,
      cloudId,
      '/rest/api/3/issue',
      { method: 'POST', body: { fields } },
    );
    const siteUrl = await this.siteUrl(accountId, cloudId);
    return {
      id: data.id,
      key: data.key,
      url: siteUrl ? `${siteUrl}/browse/${data.key}` : '',
    };
  }

  /** Add a comment to an issue. Plain text in, ADF on the wire. */
  async addComment(
    accountId: string,
    cloudId: string,
    issueKey: string,
    body: string,
  ): Promise<void> {
    await this.call<unknown>(
      accountId,
      cloudId,
      `/rest/api/3/issue/${encodeURIComponent(issueKey)}/comment`,
      { method: 'POST', body: { body: toAdf(body) } },
    );
  }

  /**
   * List the transitions available on the issue's current workflow node. Jira
   * workflows are project-specific, so callers MUST list before they can pick
   * a transitionId — "set status = Done" isn't directly addressable.
   */
  async listTransitions(
    accountId: string,
    cloudId: string,
    issueKey: string,
  ): Promise<JiraTransitionSummary[]> {
    const data = await this.call<JiraRawTransitionsResponse>(
      accountId,
      cloudId,
      `/rest/api/3/issue/${encodeURIComponent(issueKey)}/transitions`,
    );
    return (data.transitions ?? []).map((t) => ({
      id: t.id,
      name: t.name,
      to: {
        name: t.to?.name ?? '',
        category: t.to?.statusCategory?.key ?? '',
      },
    }));
  }

  /** Trigger a workflow transition by id (from listTransitions). */
  async transitionIssue(
    accountId: string,
    cloudId: string,
    issueKey: string,
    transitionId: string,
  ): Promise<void> {
    await this.call<unknown>(
      accountId,
      cloudId,
      `/rest/api/3/issue/${encodeURIComponent(issueKey)}/transitions`,
      { method: 'POST', body: { transition: { id: transitionId } } },
    );
  }

  // ---- HTTP plumbing -----------------------------------------------------

  /**
   * Authenticated request against the Atlassian Jira gateway. Refresh + retry
   * once on 401 — covers the race where the access token expired between our
   * proactive freshness check and the actual fetch.
   *
   * `opts.body` is sent as JSON when present. `opts.method` defaults to GET.
   * For 204 No Content responses (common on write endpoints), we return
   * undefined cast to T rather than trying to JSON-parse an empty body.
   */
  private async call<T>(
    accountId: string,
    cloudId: string,
    path: string,
    opts: { method?: string; body?: unknown } = {},
    retry = true,
  ): Promise<T> {
    const accessToken = await this.oauth.getValidAccessToken(accountId);
    const init: RequestInit = {
      method: opts.method ?? 'GET',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/json',
        ...(opts.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
    };
    if (opts.body !== undefined) init.body = JSON.stringify(opts.body);

    const res = await fetch(`${JIRA_API_BASE}/${cloudId}${path}`, init);
    if (res.status === 401 && retry) {
      // Token might have just expired between read and call — force refresh and retry once.
      await this.oauth.refreshAccessToken(accountId);
      return this.call<T>(accountId, cloudId, path, opts, false);
    }
    if (!res.ok) {
      const body = await res.text();
      throw new Error(`Jira ${res.status}: ${body.slice(0, 200) || res.statusText}`);
    }
    // 204 No Content (e.g., successful transitions) → no body to parse.
    if (res.status === 204) return undefined as T;
    return res.json() as Promise<T>;
  }

  /** Look up the connected site URL for browse-link construction. */
  private async siteUrl(accountId: string, cloudId: string): Promise<string> {
    const acct = await this.oauth.findAccount(accountId);
    return acct?.resources.find((r) => r.id === cloudId)?.url ?? '';
  }
}

function clampPage(n: number | undefined): number {
  const v = Math.floor(n ?? DEFAULT_MAX_RESULTS);
  if (!Number.isFinite(v) || v < 1) return DEFAULT_MAX_RESULTS;
  return Math.min(v, MAX_PAGE);
}

function toUserSummary(u: JiraRawUser | null | undefined): JiraUserSummary | null {
  if (!u) return null;
  return {
    accountId: u.accountId,
    displayName: u.displayName,
    email: u.emailAddress,
    avatarUrl: u.avatarUrls?.['48x48'] ?? u.avatarUrls?.['24x24'],
  };
}

function toIssueSummary(raw: JiraRawIssue, siteUrl: string): JiraIssueSummary {
  const f = raw.fields ?? {};
  return {
    id: raw.id,
    key: raw.key,
    summary: f.summary ?? '',
    status: {
      name: f.status?.name ?? '',
      category: f.status?.statusCategory?.key ?? '',
    },
    priority: f.priority?.name ?? null,
    assignee: toUserSummary(f.assignee ?? null),
    reporter: toUserSummary(f.reporter ?? null),
    issueType: f.issuetype?.name ?? '',
    projectKey: f.project?.key ?? '',
    updated: f.updated ?? '',
    created: f.created ?? '',
    url: siteUrl ? `${siteUrl}/browse/${raw.key}` : '',
  };
}

/**
 * Wrap a plain string as a single-paragraph ADF document. This is the minimum
 * shape Jira REST v3 accepts for `description` and comment `body` — we don't
 * try to parse markdown or HTML, the caller gets one paragraph of plain text.
 */
function toAdf(text: string): AtlassianDocument {
  return {
    version: 1,
    type: 'doc',
    content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
  };
}

function toProjectSummary(raw: JiraRawProject, siteUrl: string): JiraProjectSummary {
  return {
    id: raw.id,
    key: raw.key,
    name: raw.name,
    projectTypeKey: raw.projectTypeKey ?? '',
    url: siteUrl ? `${siteUrl}/jira/projects/${raw.key}` : '',
    avatarUrl: raw.avatarUrls?.['48x48'] ?? raw.avatarUrls?.['24x24'],
  };
}
