import {
  BadRequestException,
  Controller,
  Get,
  NotFoundException,
  Param,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { AppConfigService } from '../config/config.service.js';
import { GmailService } from './gmail.service.js';
import { GoogleOAuthService } from './google-oauth.service.js';
import type { AccountMessages, GmailAttachmentData, GmailMessageFull } from './gmail.types.js';

const DEFAULT_COUNT = 15;
const MAX_COUNT = 50;

@ApiTags('gmail')
@ApiBearerAuth()
@Controller('gmail')
export class GmailController {
  constructor(
    private readonly gmail: GmailService,
    private readonly oauth: GoogleOAuthService,
    private readonly config: AppConfigService,
  ) {}

  @Get('messages')
  @ApiOperation({
    summary: 'Recent inbox messages across all of the user’s connected Gmail accounts.',
  })
  async messages(
    @CurrentUser('id') userId: string,
    @Query('count') count?: string,
  ): Promise<{ accounts: AccountMessages[] }> {
    const accounts = await this.oauth.getAccountsForUser(userId);
    if (accounts.length === 0) return { accounts: [] };

    const n = Math.min(
      Math.max(parseInt(count ?? `${DEFAULT_COUNT}`, 10) || DEFAULT_COUNT, 1),
      MAX_COUNT,
    );

    // Drop our own OTP sender from the preview so the app's "sign in code" email
    // never surfaces here. Also strip the body snippet: this preview only needs
    // sender + subject, and a body snippet can leak sensitive content (OTPs,
    // reset links) onto the screen.
    const ownSender = this.config.mail.fromAddress.toLowerCase();

    // Fetch each account in parallel; one failing account doesn't sink the rest.
    const results: AccountMessages[] = await Promise.all(
      accounts.map(async (acct) => {
        try {
          const messages = (await this.gmail.listRecentMessages(userId, acct.email, n))
            .filter((m) => m.from.email.toLowerCase() !== ownSender)
            .map((m) => ({ ...m, snippet: '' }));
          return { email: acct.email, messages, error: null };
        } catch (e) {
          const msg = e instanceof Error ? e.message : 'unknown';
          const reauth = msg.includes('Refresh failed') || msg.includes('not connected');
          return {
            email: acct.email,
            messages: [],
            error: reauth ? 'reauth_required' : msg,
          };
        }
      }),
    );

    return { accounts: results };
  }

  @Get('messages/:id')
  @ApiOperation({
    summary: 'Full single message (decoded body + attachment metadata) for a connected account.',
  })
  async message(
    @CurrentUser('id') userId: string,
    @Param('id') id: string,
    @Query('email') email?: string,
  ): Promise<GmailMessageFull> {
    const account = await this.requireOwnedAccount(userId, email);
    return this.gmail.getMessage(userId, account, id);
  }

  @Get('messages/:id/attachments/:attachmentId')
  @ApiOperation({
    summary: 'Download a single attachment (base64) from a message on a connected account.',
  })
  async attachment(
    @CurrentUser('id') userId: string,
    @Param('id') id: string,
    @Param('attachmentId') attachmentId: string,
    @Query('email') email?: string,
  ): Promise<GmailAttachmentData> {
    const account = await this.requireOwnedAccount(userId, email);
    return this.gmail.getAttachment(userId, account, id, attachmentId);
  }

  /**
   * Resolve + authorize the connected account for a mailbox-scoped read. Gmail
   * message/attachment ids are scoped to a mailbox, so we require `email` and
   * confirm the caller actually owns that account. Returns the normalized email.
   */
  private async requireOwnedAccount(userId: string, email?: string): Promise<string> {
    if (!email) {
      throw new BadRequestException('email query parameter is required');
    }
    const normalized = email.toLowerCase();
    const owned = await this.oauth.getAccountsForUser(userId);
    if (!owned.some((a) => a.email === normalized)) {
      throw new NotFoundException('No such connected account for this user');
    }
    return normalized;
  }
}
