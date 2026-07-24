import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Logger,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { Public } from '../../common/decorators/public.decorator.js';
import { BitbucketOAuthService } from './bitbucket-oauth.service.js';
import { BitbucketOAuthStateStore } from './bitbucket-oauth-state.store.js';
import { BitbucketDisconnectDto } from './dto/disconnect.dto.js';

/** Drop the access token this many ms early so callers never use a near-dead one. */
const EXPIRY_SKEW_MS = 30_000;

/**
 * Bitbucket Cloud OAuth lifecycle for connecting accounts to the current user.
 *
 * `connect` returns an authUrl rather than a 302 because the caller's JWT lives
 * in an Authorization header, which can't survive Bitbucket's browser redirect.
 * The user is recovered at `callback` from the opaque `state` token issued here.
 */
@ApiTags('bitbucket')
@Controller('bitbucket')
export class BitbucketOAuthController {
  private readonly logger = new Logger(BitbucketOAuthController.name);

  constructor(
    private readonly oauth: BitbucketOAuthService,
    private readonly states: BitbucketOAuthStateStore,
  ) {}

  @Get('connect')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Begin connecting a Bitbucket account. Returns the consent URL.' })
  async connect(@CurrentUser('id') userId: string) {
    const _config = this.oauth.getConfigSnapshot();
    if (!_config.isConfigured) {
      return { authUrl: null, _config };
    }
    const state = await this.states.issue(userId);
    return { authUrl: this.oauth.buildAuthUrl(state), _config };
  }

  @Public()
  @Get('oauth/callback')
  @ApiOperation({
    summary: 'OAuth redirect target. Links the Bitbucket account, then redirects to the app.',
  })
  async callback(
    @Res() res: Response,
    @Query('code') code?: string,
    @Query('state') state?: string,
    @Query('error') error?: string,
  ) {
    const frontend = this.oauth.getFrontendOrigin();
    const fail = (reason: string) =>
      res.redirect(`${frontend}/?bitbucket=error&reason=${encodeURIComponent(reason)}`);

    if (error) return fail(error);
    if (!code) return fail('no_code');

    const userId = await this.states.consume(state);
    if (!userId) return fail('state_mismatch');

    try {
      const tok = await this.oauth.exchangeCode(code);
      if (!tok.refresh_token) return fail('no_refresh_token');

      // Bitbucket's token response carries no identity — fetch the user and the
      // workspaces they can reach so the read API can authorise by slug.
      const user = await this.oauth.fetchUser(tok.access_token);
      const accountId = user.account_id ?? user.uuid;
      if (!accountId) return fail('no_account_id');

      const workspaces = await this.oauth.fetchWorkspaces(tok.access_token);

      await this.oauth.saveAccount({
        accountId,
        userId,
        username: user.nickname ?? user.username ?? '',
        displayName: user.display_name ?? '',
        workspaces,
        refreshToken: tok.refresh_token,
        accessToken: tok.access_token,
        accessTokenExpiresAt: Date.now() + tok.expires_in * 1000 - EXPIRY_SKEW_MS,
        scope: tok.scopes ?? '',
      });

      const firstWorkspace = workspaces[0]?.slug ?? '';
      return res.redirect(
        `${frontend}/?bitbucket=connected&workspace=${encodeURIComponent(firstWorkspace)}`,
      );
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'unknown';
      return fail(msg.slice(0, 120));
    }
  }

  @Get('connections')
  @ApiBearerAuth()
  @ApiOperation({ summary: "List the current user's connected Bitbucket accounts." })
  async connections(@CurrentUser('id') userId: string) {
    const accounts = await this.oauth.getAccountsForUser(userId);
    return {
      connections: accounts.map((a) => ({
        accountId: a.accountId,
        username: a.username,
        displayName: a.displayName,
        connectedAt: a.connectedAt,
        workspaces: a.workspaces.map((w) => ({ slug: w.slug, name: w.name })),
      })),
    };
  }

  @Post('disconnect')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Disconnect a single Bitbucket account by Atlassian accountId.' })
  async disconnect(@CurrentUser('id') userId: string, @Body() dto: BitbucketDisconnectDto) {
    const remaining = await this.oauth.disconnectAccount(userId, dto.accountId);
    return { remaining };
  }
}
