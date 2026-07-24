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
import { JiraOAuthService } from './jira-oauth.service.js';
import { JiraOAuthStateStore } from './jira-oauth-state.store.js';
import { JiraDisconnectDto } from './dto/disconnect.dto.js';

/** Drop the access token this many ms early so callers never use a near-dead one. */
const EXPIRY_SKEW_MS = 30_000;

/**
 * Jira Cloud OAuth lifecycle for connecting Atlassian accounts to the current
 * user, using the 3LO confidential-client flow (client_secret over TLS).
 *
 * `connect` returns an authUrl rather than a 302 because the caller's JWT lives
 * in an Authorization header, which can't survive Atlassian's browser redirect.
 * The user is recovered at `callback` from the opaque `state` token issued here.
 */
@ApiTags('jira')
@Controller('jira')
export class JiraOAuthController {
  private readonly logger = new Logger(JiraOAuthController.name);

  constructor(
    private readonly oauth: JiraOAuthService,
    private readonly states: JiraOAuthStateStore,
  ) {}

  @Get('connect')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Begin connecting a Jira Cloud account. Returns the consent URL.',
  })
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
    summary: 'OAuth redirect target. Links the Jira account, then redirects to the app.',
  })
  async callback(
    @Res() res: Response,
    @Query('code') code?: string,
    @Query('state') state?: string,
    @Query('error') error?: string,
  ) {
    const frontend = this.oauth.getFrontendOrigin();
    const fail = (reason: string) =>
      res.redirect(`${frontend}/?jira=error&reason=${encodeURIComponent(reason)}`);

    if (error) return fail(error);
    if (!code) return fail('no_code');

    const userId = await this.states.consume(state);
    if (!userId) return fail('state_mismatch');

    try {
      const tok = await this.oauth.exchangeCode(code);
      if (!tok.refresh_token) return fail('no_refresh_token');

      // Atlassian doesn't return identity in the token response. We need:
      //   1) /oauth/token/accessible-resources → which Jira sites this connection covers,
      //   2) /rest/api/3/myself on the first cloudId → the accountId (our row key).
      // The calls are sequential because `/myself` is scoped per-cloudId.
      const resources = await this.oauth.fetchAccessibleResources(tok.access_token);
      if (resources.length === 0) return fail('no_accessible_sites');

      const me = await this.oauth.fetchMyself(tok.access_token, resources[0].id);

      await this.oauth.saveAccount({
        accountId: me.account_id,
        userId,
        email: me.email,
        name: me.name,
        resources,
        refreshToken: tok.refresh_token,
        accessToken: tok.access_token,
        accessTokenExpiresAt: Date.now() + tok.expires_in * 1000 - EXPIRY_SKEW_MS,
        scope: tok.scope ?? '',
      });

      // Surface the first site name so the frontend can show "Connected to acme".
      return res.redirect(
        `${frontend}/?jira=connected&site=${encodeURIComponent(resources[0].name)}`,
      );
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'unknown';
      return fail(msg.slice(0, 120));
    }
  }

  @Get('connections')
  @ApiBearerAuth()
  @ApiOperation({ summary: "List the current user's connected Jira accounts." })
  async connections(@CurrentUser('id') userId: string) {
    const accounts = await this.oauth.getAccountsForUser(userId);
    return {
      connections: accounts.map((a) => ({
        accountId: a.accountId,
        email: a.email,
        name: a.name,
        connectedAt: a.connectedAt,
        sites: a.resources.map((r) => ({ id: r.id, name: r.name, url: r.url })),
      })),
    };
  }

  @Post('disconnect')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Disconnect a single Jira account by Atlassian accountId.' })
  async disconnect(@CurrentUser('id') userId: string, @Body() dto: JiraDisconnectDto) {
    const remaining = await this.oauth.disconnectAccount(userId, dto.accountId);
    return { remaining };
  }
}
