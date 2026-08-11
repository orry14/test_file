import { Module } from '@nestjs/common';
import { MailModule } from '../mail/mail.module.js';
import { ResendWebhookController } from './resend-webhook.controller.js';

/** Inbound provider webhooks. MailModule supplies the suppression store the Resend handler writes to. */
@Module({
  imports: [MailModule],
  controllers: [ResendWebhookController],
})
export class WebhooksModule {}
