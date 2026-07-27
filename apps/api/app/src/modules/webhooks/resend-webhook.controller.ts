import {
  BadRequestException,
  Controller,
  Headers,
  HttpCode,
  HttpStatus,
  Logger,
  NotFoundException,
  Post,
  Req,
  UnauthorizedException,
  type RawBodyRequest,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import type { Request } from 'express';
import { Public } from '../../common/decorators/public.decorator.js';
import { AppConfigService } from '../config/config.service.js';
import { MailSuppressionStore } from '../mail/suppression.store.js';
import { verifySvixSignature } from './svix-signature.js';

/**
 * The event shape Resend delivers. Only the fields we read are typed; the rest
 * of the payload is carried but ignored. `data.to` is an array on send events;
 * `data.email` appears on suppression-list events — we accept either.
 */
interface ResendWebhookEvent {
  type?: string;
  created_at?: string;
  data?: {
    to?: string | string[];
    email?: string;
    reason?: string;
    bounce?: { message?: string; type?: string; subType?: string };
  };
}

/** The event types that mean "stop sending to this address". Everything else is acknowledged and dropped. */
const SUPPRESSING_EVENTS = new Set(['email.bounced', 'email.complained', 'email.suppressed']);

/** Fallback reasons when the payload carries no message of its own. */
const DEFAULT_REASON: Record<string, string> = {
  'email.bounced': 'delivery bounced',
  'email.complained': 'recipient marked the message as spam',
  'email.suppressed': 'address is on the provider suppression list',
};

/**
 * Inbound Resend webhooks — the visibility half of mail hardening. Without
 * this, a suppressed address fails silently: our logs show a successful send,
 * Resend quietly drops it, and the user reports "the code never arrives".
 *
 * Unauthenticated by necessity (Resend holds no bearer token of ours), so the
 * Svix signature over the RAW body is the entire trust boundary — hence
 * `rawBody: true` in main.ts and no DTO/ValidationPipe on this route: the
 * bytes must be verified exactly as received, before any parsing. Throttling
 * is skipped because a mass-send bounce wave is precisely when many legitimate
 * deliveries arrive at once, and dropping those would lose the very records
 * this endpoint exists to keep.
 */
@ApiTags('webhooks')
@Controller('webhooks')
export class ResendWebhookController {
  private readonly logger = new Logger(ResendWebhookController.name);

  constructor(
    private readonly cfg: AppConfigService,
    private readonly suppressions: MailSuppressionStore,
  ) {}

  @Public()
  @SkipThrottle()
  @Post('resend')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Resend event webhook (Svix-signed). Records bounce/complaint/suppression ' +
      'events so sign-in can refuse undeliverable addresses instead of failing ' +
      'silently. 404 until RESEND_WEBHOOK_SECRET is configured.',
  })
  async handleResend(
    @Req() req: RawBodyRequest<Request>,
    @Headers('svix-id') svixId?: string,
    @Headers('svix-timestamp') svixTimestamp?: string,
    @Headers('svix-signature') svixSignature?: string,
  ): Promise<{ received: true }> {
    const secret = this.cfg.resendWebhookSecret;
    // No secret, no endpoint: a 404 keeps an unconfigured install's surface
    // identical to one where this route never existed.
    if (!secret) throw new NotFoundException();

    const payload = req.rawBody;
    if (!payload || payload.length === 0) {
      throw new BadRequestException('Missing request body');
    }

    const verified = verifySvixSignature({
      secret,
      id: svixId ?? '',
      timestamp: svixTimestamp ?? '',
      signature: svixSignature ?? '',
      payload,
    });
    if (!verified) throw new UnauthorizedException('Invalid webhook signature');

    let event: ResendWebhookEvent;
    try {
      event = JSON.parse(payload.toString('utf8')) as ResendWebhookEvent;
    } catch {
      throw new BadRequestException('Body is not valid JSON');
    }

    await this.ingest(event);
    return { received: true };
  }

  /**
   * Record one suppression per affected address. Unknown event types are
   * acknowledged with 200 and dropped — a 4xx would make Resend retry and
   * eventually disable the endpoint over events we simply don't care about.
   */
  private async ingest(event: ResendWebhookEvent): Promise<void> {
    const eventType = event.type ?? '';
    if (!SUPPRESSING_EVENTS.has(eventType)) {
      this.logger.debug(`Ignoring Resend event type "${eventType || '(none)'}"`);
      return;
    }

    const reason =
      event.data?.bounce?.message || event.data?.reason || DEFAULT_REASON[eventType] || eventType;
    const at = event.created_at || new Date().toISOString();

    for (const email of this.recipientsOf(event)) {
      await this.suppressions.set({ email, reason, eventType, at });
      this.logger.warn(`Mail suppression recorded for ${email} (${eventType}: ${reason})`);
    }
  }

  /** Every address the event names, lowercased and deduplicated. */
  private recipientsOf(event: ResendWebhookEvent): string[] {
    const to = event.data?.to;
    const raw = [
      ...(Array.isArray(to) ? to : typeof to === 'string' ? [to] : []),
      ...(typeof event.data?.email === 'string' ? [event.data.email] : []),
    ];
    const unique = new Set(
      raw.map((a) => a.trim().toLowerCase()).filter((a) => a.length > 0 && a.includes('@')),
    );
    return [...unique];
  }
}
