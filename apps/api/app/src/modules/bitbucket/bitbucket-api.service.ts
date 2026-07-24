import { Injectable } from '@nestjs/common';
import { BitbucketOAuthService } from './bitbucket-oauth.service.js';
import type {
  BitbucketCommitSummary,
  BitbucketPage,
  BitbucketPullRequestSummary,
  BitbucketRawCommit,
  BitbucketRawPage,
  BitbucketRawPullRequest,
  BitbucketRawRepo,
  BitbucketRawUser,
  BitbucketRepoSummary,
  BitbucketUserSummary,
} from './bitbucket.types.js';

const BITBUCKET_API_BASE = 'https://api.bitbucket.org/2.0';

const DEFAULT_PAGELEN = 25;
const MAX_PAGELEN = 100;

/**
 * Read-only wrapper over the Bitbucket Cloud REST 2.0 API. Gets a valid access
 * token from BitbucketOAuthService, attaches it as a bearer, refreshes +
 * retries once on a 401.
 *
 * Every method takes an `(accountId, workspace)` pair. The caller (controller)
 * verifies the workspace belongs to the account — see
 * BitbucketOAuthService.getAccountForWorkspace.
 */
@Injectable()
export class BitbucketApiService {
  constructor(private readonly oauth: BitbucketOAuthService) {}

  /** List repositories in a workspace, newest-updated first. */
  async listRepositories(
    accountId: string,
    workspace: string,
    opts: { page?: number; pagelen?: number } = {},
  ): Promise<BitbucketPage<BitbucketRepoSummary>> {
    const params = this.pageParams(opts);
    params.set('sort', '-updated_on');
    const data = await this.call<BitbucketRawPage<BitbucketRawRepo>>(
      accountId,
      `/repositories/${encodeURIComponent(workspace)}?${params.toString()}`,
    );
    return toPage(data, toRepoSummary);
  }

  /**
   * List pull requests in a repository. Defaults to OPEN; pass `state` (OPEN |
   * MERGED | DECLINED | SUPERSEDED) to widen.
   */
  async listPullRequests(
    accountId: string,
    workspace: string,
    repoSlug: string,
    opts: { state?: string; page?: number; pagelen?: number } = {},
  ): Promise<BitbucketPage<BitbucketPullRequestSummary>> {
    const params = this.pageParams(opts);
    params.set('state', (opts.state ?? 'OPEN').toUpperCase());
    const data = await this.call<BitbucketRawPage<BitbucketRawPullRequest>>(
      accountId,
      `/repositories/${encodeURIComponent(workspace)}/${encodeURIComponent(repoSlug)}/pullrequests?${params.toString()}`,
    );
    return toPage(data, toPullRequestSummary);
  }

  /** List commits in a repository, newest first. */
  async listCommits(
    accountId: string,
    workspace: string,
    repoSlug: string,
    opts: { page?: number; pagelen?: number } = {},
  ): Promise<BitbucketPage<BitbucketCommitSummary>> {
    const params = this.pageParams(opts);
    const data = await this.call<BitbucketRawPage<BitbucketRawCommit>>(
      accountId,
      `/repositories/${encodeURIComponent(workspace)}/${encodeURIComponent(repoSlug)}/commits?${params.toString()}`,
    );
    return toPage(data, toCommitSummary);
  }

  // ---- HTTP plumbing -----------------------------------------------------

  private pageParams(opts: { page?: number; pagelen?: number }): URLSearchParams {
    const pagelen = clampPagelen(opts.pagelen);
    const page = Math.max(Math.floor(opts.page ?? 1), 1);
    return new URLSearchParams({ page: String(page), pagelen: String(pagelen) });
  }

  /**
   * Authenticated GET against the Bitbucket API. Refresh + retry once on 401 —
   * covers the race where the access token expired between our proactive
   * freshness check and the actual fetch.
   */
  private async call<T>(accountId: string, path: string, retry = true): Promise<T> {
    const accessToken = await this.oauth.getValidAccessToken(accountId);
    const res = await fetch(`${BITBUCKET_API_BASE}${path}`, {
      headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
    });
    if (res.status === 401 && retry) {
      await this.oauth.refreshAccessToken(accountId);
      return this.call<T>(accountId, path, false);
    }
    if (!res.ok) {
      const body = await res.text();
      throw new Error(`Bitbucket ${res.status}: ${body.slice(0, 200) || res.statusText}`);
    }
    return res.json() as Promise<T>;
  }
}

function clampPagelen(n: number | undefined): number {
  const v = Math.floor(n ?? DEFAULT_PAGELEN);
  if (!Number.isFinite(v) || v < 1) return DEFAULT_PAGELEN;
  return Math.min(v, MAX_PAGELEN);
}

function toPage<Raw, Out>(data: BitbucketRawPage<Raw>, map: (raw: Raw) => Out): BitbucketPage<Out> {
  return {
    values: (data.values ?? []).map(map),
    page: data.page ?? 1,
    pagelen: data.pagelen ?? DEFAULT_PAGELEN,
    size: data.size ?? -1,
    hasNext: Boolean(data.next),
  };
}

function toUserSummary(u: BitbucketRawUser | null | undefined): BitbucketUserSummary | null {
  if (!u) return null;
  return {
    accountId: u.account_id,
    uuid: u.uuid,
    displayName: u.display_name ?? '',
    nickname: u.nickname ?? u.username,
    avatarUrl: u.links?.avatar?.href,
  };
}

function toRepoSummary(r: BitbucketRawRepo): BitbucketRepoSummary {
  return {
    slug: r.slug,
    name: r.name,
    fullName: r.full_name,
    description: r.description ?? '',
    isPrivate: r.is_private ?? false,
    language: r.language ?? '',
    mainBranch: r.mainbranch?.name ?? '',
    updatedOn: r.updated_on ?? '',
    url: r.links?.html?.href ?? '',
  };
}

function toPullRequestSummary(p: BitbucketRawPullRequest): BitbucketPullRequestSummary {
  return {
    id: p.id,
    title: p.title,
    state: p.state,
    author: toUserSummary(p.author),
    sourceBranch: p.source?.branch?.name ?? '',
    destinationBranch: p.destination?.branch?.name ?? '',
    createdOn: p.created_on ?? '',
    updatedOn: p.updated_on ?? '',
    url: p.links?.html?.href ?? '',
  };
}

function toCommitSummary(c: BitbucketRawCommit): BitbucketCommitSummary {
  return {
    hash: c.hash,
    message: c.message ?? '',
    author: { raw: c.author?.raw ?? '', user: toUserSummary(c.author?.user) },
    date: c.date ?? '',
    url: c.links?.html?.href ?? '',
  };
}
