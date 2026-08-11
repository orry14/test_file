import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { AddJiraCommentDto } from './dto/add-comment.dto.js';
import { CreateJiraIssueDto } from './dto/create-issue.dto.js';
import { TransitionJiraIssueDto } from './dto/transition-issue.dto.js';
import { JiraApiService } from './jira-api.service.js';
import { JiraOAuthService } from './jira-oauth.service.js';
import type {
  JiraAccount,
  JiraCreatedIssue,
  JiraIssueSummary,
  JiraProjectListResult,
  JiraSearchResult,
  JiraTransitionSummary,
} from './jira.types.js';

/**
 * Jira Cloud read + write API. Every endpoint takes a `cloudId` query param; the
 * connected Atlassian account is resolved server-side from the JWT, and the
 * caller is rejected with 404 unless that account has access to the site —
 * this prevents a logged-in user from probing arbitrary cloudIds through the
 * Atlassian gateway. Writes (create issue / comment / transition) require the
 * `write:jira-work` scope, which is requested at connect time.
 */
@ApiTags('jira')
@ApiBearerAuth()
@Controller('jira')
export class JiraController {
  constructor(
    private readonly api: JiraApiService,
    private readonly oauth: JiraOAuthService,
  ) {}

  @Get('projects')
  @ApiOperation({ summary: 'List projects on the connected Jira site.' })
  @ApiQuery({ name: 'cloudId', required: true, description: 'Jira cloud (site) id' })
  @ApiQuery({ name: 'startAt', required: false, description: 'Pagination offset (default 0)' })
  @ApiQuery({ name: 'maxResults', required: false, description: 'Page size 1-100 (default 25)' })
  async projects(
    @CurrentUser('id') userId: string,
    @Query('cloudId') cloudId: string,
    @Query('startAt') startAt?: string,
    @Query('maxResults') maxResults?: string,
  ): Promise<JiraProjectListResult> {
    const account = await this.requireAccount(userId, cloudId);
    return this.api.listProjects(account.accountId, cloudId, {
      startAt: toInt(startAt),
      maxResults: toInt(maxResults),
    });
  }

  @Get('issues')
  @ApiOperation({
    summary:
      'Search issues with JQL. Defaults to all issues updated in the last 7 days (newest first). ' +
      'Pagination is cursor-based (nextPageToken) — startAt is accepted for back-compat but ignored.',
  })
  @ApiQuery({ name: 'cloudId', required: true, description: 'Jira cloud (site) id' })
  @ApiQuery({
    name: 'jql',
    required: false,
    description: 'JQL filter (default: "updated >= -7d ORDER BY updated DESC")',
  })
  @ApiQuery({
    name: 'nextPageToken',
    required: false,
    description: 'Cursor returned in the previous response. Omit to fetch page 1.',
  })
  @ApiQuery({
    name: 'startAt',
    required: false,
    description: "Legacy offset; ignored by Jira's new /search/jql endpoint.",
  })
  @ApiQuery({ name: 'maxResults', required: false, description: 'Page size 1-100 (default 25)' })
  async issues(
    @CurrentUser('id') userId: string,
    @Query('cloudId') cloudId: string,
    @Query('jql') jql?: string,
    @Query('nextPageToken') nextPageToken?: string,
    @Query('startAt') startAt?: string,
    @Query('maxResults') maxResults?: string,
  ): Promise<JiraSearchResult> {
    const account = await this.requireAccount(userId, cloudId);
    return this.api.search(
      account.accountId,
      cloudId,
      jql && jql.trim() ? jql : 'updated >= -7d ORDER BY updated DESC',
      {
        startAt: toInt(startAt),
        maxResults: toInt(maxResults),
        nextPageToken: nextPageToken?.trim() || undefined,
      },
    );
  }

  @Get('issues/assigned')
  @ApiOperation({ summary: 'Open issues assigned to the connected user (newest first).' })
  @ApiQuery({ name: 'cloudId', required: true, description: 'Jira cloud (site) id' })
  @ApiQuery({
    name: 'nextPageToken',
    required: false,
    description: 'Cursor returned in the previous response. Omit to fetch page 1.',
  })
  @ApiQuery({
    name: 'startAt',
    required: false,
    description: "Legacy offset; ignored by Jira's new /search/jql endpoint.",
  })
  @ApiQuery({ name: 'maxResults', required: false, description: 'Page size 1-100 (default 25)' })
  async assigned(
    @CurrentUser('id') userId: string,
    @Query('cloudId') cloudId: string,
    @Query('nextPageToken') nextPageToken?: string,
    @Query('startAt') startAt?: string,
    @Query('maxResults') maxResults?: string,
  ): Promise<JiraSearchResult> {
    const account = await this.requireAccount(userId, cloudId);
    return this.api.listAssignedIssues(account.accountId, cloudId, {
      startAt: toInt(startAt),
      maxResults: toInt(maxResults),
      nextPageToken: nextPageToken?.trim() || undefined,
    });
  }

  @Get('issues/:issueKey')
  @ApiOperation({ summary: 'Get a single Jira issue by id or key (e.g. "PROJ-1").' })
  @ApiQuery({ name: 'cloudId', required: true, description: 'Jira cloud (site) id' })
  async issue(
    @CurrentUser('id') userId: string,
    @Query('cloudId') cloudId: string,
    @Param('issueKey') issueKey: string,
  ): Promise<JiraIssueSummary> {
    const account = await this.requireAccount(userId, cloudId);
    return this.api.getIssue(account.accountId, cloudId, issueKey);
  }

  @Post('issues')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Create a new Jira issue.' })
  @ApiQuery({ name: 'cloudId', required: true, description: 'Jira cloud (site) id' })
  async createIssue(
    @CurrentUser('id') userId: string,
    @Query('cloudId') cloudId: string,
    @Body() dto: CreateJiraIssueDto,
  ): Promise<JiraCreatedIssue> {
    const account = await this.requireAccount(userId, cloudId);
    return this.api.createIssue(account.accountId, cloudId, {
      projectKey: dto.projectKey,
      issueType: dto.issueType,
      summary: dto.summary,
      description: dto.description,
      assigneeAccountId: dto.assigneeAccountId,
      priority: dto.priority,
    });
  }

  @Post('issues/:issueKey/comments')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Add a comment to an issue (plain text, server wraps as ADF).' })
  @ApiQuery({ name: 'cloudId', required: true, description: 'Jira cloud (site) id' })
  async addComment(
    @CurrentUser('id') userId: string,
    @Query('cloudId') cloudId: string,
    @Param('issueKey') issueKey: string,
    @Body() dto: AddJiraCommentDto,
  ): Promise<{ added: true }> {
    const account = await this.requireAccount(userId, cloudId);
    await this.api.addComment(account.accountId, cloudId, issueKey, dto.body);
    return { added: true };
  }

  @Get('issues/:issueKey/transitions')
  @ApiOperation({
    summary:
      "List the workflow transitions available on an issue's current status. " +
      'Use the returned ids with POST /issues/:issueKey/transitions.',
  })
  @ApiQuery({ name: 'cloudId', required: true, description: 'Jira cloud (site) id' })
  async transitions(
    @CurrentUser('id') userId: string,
    @Query('cloudId') cloudId: string,
    @Param('issueKey') issueKey: string,
  ): Promise<{ transitions: JiraTransitionSummary[] }> {
    const account = await this.requireAccount(userId, cloudId);
    const transitions = await this.api.listTransitions(account.accountId, cloudId, issueKey);
    return { transitions };
  }

  @Post('issues/:issueKey/transitions')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Move an issue to a new status via a transition id.' })
  @ApiQuery({ name: 'cloudId', required: true, description: 'Jira cloud (site) id' })
  async transitionIssue(
    @CurrentUser('id') userId: string,
    @Query('cloudId') cloudId: string,
    @Param('issueKey') issueKey: string,
    @Body() dto: TransitionJiraIssueDto,
  ): Promise<{ transitioned: true }> {
    const account = await this.requireAccount(userId, cloudId);
    await this.api.transitionIssue(account.accountId, cloudId, issueKey, dto.transitionId);
    return { transitioned: true };
  }

  private async requireAccount(userId: string, cloudId: string): Promise<JiraAccount> {
    if (!cloudId) throw new NotFoundException('cloudId is required');
    const account = await this.oauth.getAccountForCloudId(userId, cloudId);
    if (!account) throw new NotFoundException('No Jira connection for this cloudId');
    return account;
  }
}

/** Parse an optional positive integer from a query string, or undefined. */
function toInt(v: string | undefined): number | undefined {
  if (v === undefined) return undefined;
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? n : undefined;
}
