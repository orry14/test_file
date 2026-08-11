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
import { GoogleOAuthService } from './google-oauth.service.js';
import { OAuthStateStore } from './oauth-state.store.js';
import { DisconnectDto } from './dto/disconnect.dto.js';

/**
 * Google OAuth lifecycle for connecting Gmail accounts to the current user.
 *
 * Note: `connect` returns an authUrl rather than a 302 because the caller's JWT
 * lives in an Authorization header, which can't survive Google's browser
 * redirect. The frontend navigates to the returned URL; the user is recovered
 * at `callback` from the opaque `state` token issued here.
 */
@ApiTags('gmail')
@Controller('gmail')
export class GoogleOAuthController {
  private readonly logger = new Logger(GoogleOAuthController.name);

  constructor(
    private readonly oauth: GoogleOAuthService,
    private readonly states: OAuthStateStore,
  ) {}

  @Get('connect')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Begin connecting a Gmail account. Returns the Google consent URL.' })
  async connect(@CurrentUser('id') userId: string) {
    const _config = this.oauth.getConfigSnapshot();
    if (!_config.isConfigured) {
      // Skip state issue when unconfigured — surfacing the diagnostic without
      // a fake auth URL is more useful than throwing 503 with no detail.
      return { authUrl: null, _config };
    }
    const state = await this.states.issue(userId);
    return { authUrl: this.oauth.buildAuthUrl(state), _config };
  }

  @Public()
  @Get('oauth/callback')
  @ApiOperation({
    summary: 'OAuth redirect target. Links the Gmail account, then redirects to the app.',
  })
  async callback(
    @Res() res: Response,
    @Query('code') code?: string,
    @Query('state') state?: string,
    @Query('error') error?: string,
  ) {
    const frontend = this.oauth.getFrontendOrigin();
    const fail = (reason: string) =>
      res.redirect(`${frontend}/?gmail=error&reason=${encodeURIComponent(reason)}`);

    if (error) return fail(error);
    if (!code) return fail('no_code');

    const userId = await this.states.consume(state);
    if (!userId) return fail('state_mismatch');

    try {
      const tok = await this.oauth.exchangeCode(code);
      if (!tok.refresh_token) return fail('no_refresh_token');

      const email = await this.oauth.fetchEmail(tok.access_token);
      await this.oauth.saveAccount({
        email,
        userId,
        refreshToken: tok.refresh_token,
        accessToken: tok.access_token,
        accessTokenExpiresAt: Date.now() + tok.expires_in * 1000 - 30_000,
        scope: tok.scope,
      });

      return res.redirect(`${frontend}/?gmail=connected&email=${encodeURIComponent(email)}`);
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'unknown';
      return fail(msg.slice(0, 120));
    }
  }

  @Get('accounts')
  @ApiBearerAuth()
  @ApiOperation({ summary: "List the current user's connected Gmail accounts." })
  async accounts(@CurrentUser('id') userId: string) {
    const accounts = await this.oauth.getAccountsForUser(userId);
    return { accounts: accounts.map((a) => a.email) };
  }

  @Post('disconnect')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Disconnect a single Gmail account from the current user.' })
  async disconnect(@CurrentUser('id') userId: string, @Body() dto: DisconnectDto) {
    const remaining = await this.oauth.disconnectAccount(userId, dto.email);
    return { remaining };
  }
}
