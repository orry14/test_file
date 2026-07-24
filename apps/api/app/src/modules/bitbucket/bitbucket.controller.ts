import { Controller, Get, NotFoundException, Param, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { BitbucketApiService } from './bitbucket-api.service.js';
import { BitbucketOAuthService } from './bitbucket-oauth.service.js';
import type {
  BitbucketAccount,
  BitbucketCommitSummary,
  BitbucketPage,
  BitbucketPullRequestSummary,
  BitbucketRepoSummary,
} from './bitbucket.types.js';

/**
 * Bitbucket Cloud read API. Every endpoint takes a `workspace` query param; the
 * connected account is resolved server-side from the JWT, and the caller is
 * rejected with 404 unless that account is a member of the workspace — this
 * prevents a logged-in user from probing arbitrary workspaces through their
 * token.
 */
@ApiTags('bitbucket')
@ApiBearerAuth()
@Controller('bitbucket')
export class BitbucketController {
  constructor(
    private readonly api: BitbucketApiService,
    private readonly oauth: BitbucketOAuthService,
  ) {}

  @Get('repositories')
  @ApiOperation({ summary: 'List repositories in a workspace (newest-updated first).' })
  @ApiQuery({ name: 'workspace', required: true, description: 'Bitbucket workspace slug' })
  @ApiQuery({ name: 'page', required: false, description: 'Page number (default 1)' })
  @ApiQuery({ name: 'pagelen', required: false, description: 'Page size 1-100 (default 25)' })
  async repositories(
    @CurrentUser('id') userId: string,
    @Query('workspace') workspace: string,
    @Query('page') page?: string,
    @Query('pagelen') pagelen?: string,
  ): Promise<BitbucketPage<BitbucketRepoSummary>> {
    const account = await this.requireAccount(userId, workspace);
    return this.api.listRepositories(account.accountId, workspace, {
      page: toInt(page),
      pagelen: toInt(pagelen),
    });
  }

  @Get('repositories/:repoSlug/pullrequests')
  @ApiOperation({ summary: 'List pull requests in a repository (default state OPEN).' })
  @ApiQuery({ name: 'workspace', required: true, description: 'Bitbucket workspace slug' })
  @ApiQuery({
    name: 'state',
    required: false,
    description: 'OPEN | MERGED | DECLINED | SUPERSEDED (default OPEN)',
  })
  @ApiQuery({ name: 'page', required: false, description: 'Page number (default 1)' })
  @ApiQuery({ name: 'pagelen', required: false, description: 'Page size 1-100 (default 25)' })
  async pullRequests(
    @CurrentUser('id') userId: string,
    @Query('workspace') workspace: string,
    @Param('repoSlug') repoSlug: string,
    @Query('state') state?: string,
    @Query('page') page?: string,
    @Query('pagelen') pagelen?: string,
  ): Promise<BitbucketPage<BitbucketPullRequestSummary>> {
    const account = await this.requireAccount(userId, workspace);
    return this.api.listPullRequests(account.accountId, workspace, repoSlug, {
      state: state?.trim() || undefined,
      page: toInt(page),
      pagelen: toInt(pagelen),
    });
  }

  @Get('repositories/:repoSlug/commits')
  @ApiOperation({ summary: 'List commits in a repository (newest first).' })
  @ApiQuery({ name: 'workspace', required: true, description: 'Bitbucket workspace slug' })
  @ApiQuery({ name: 'page', required: false, description: 'Page number (default 1)' })
  @ApiQuery({ name: 'pagelen', required: false, description: 'Page size 1-100 (default 25)' })
  async commits(
    @CurrentUser('id') userId: string,
    @Query('workspace') workspace: string,
    @Param('repoSlug') repoSlug: string,
    @Query('page') page?: string,
    @Query('pagelen') pagelen?: string,
  ): Promise<BitbucketPage<BitbucketCommitSummary>> {
    const account = await this.requireAccount(userId, workspace);
    return this.api.listCommits(account.accountId, workspace, repoSlug, {
      page: toInt(page),
      pagelen: toInt(pagelen),
    });
  }

  private async requireAccount(userId: string, workspace: string): Promise<BitbucketAccount> {
    if (!workspace) throw new NotFoundException('workspace is required');
    const account = await this.oauth.getAccountForWorkspace(userId, workspace);
    if (!account) throw new NotFoundException('No Bitbucket connection for this workspace');
    return account;
  }
}

/** Parse an optional positive integer from a query string, or undefined. */
function toInt(v: string | undefined): number | undefined {
  if (v === undefined) return undefined;
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? n : undefined;
}
