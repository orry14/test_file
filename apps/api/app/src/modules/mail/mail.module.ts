import { Module } from '@nestjs/common';
import { AppConfigService } from '../config/config.service.js';
import { PostgresBaseRepository } from '../postgres/postgres-base.repository.js';
import { MailService } from './mail.service.js';
import { MailSuppressionStore } from './suppression.store.js';
import { PostgresMailSuppressionStore } from './suppression.store.postgres.js';

/**
 * MailSuppressionStore lives here rather than in the webhooks module because
 * both sides of the contract need it: the Resend webhook writes suppressions,
 * and AuthService (which already imports MailModule for the transport) reads
 * them before issuing an OTP. Backend chosen by dbDriver(), same as OtpStore.
 */
@Module({
  providers: [
    MailService,
    {
      provide: MailSuppressionStore,
      useFactory: (cfg: AppConfigService, pg: PostgresBaseRepository) => {
        if (cfg.dbDriver() === 'postgres') return new PostgresMailSuppressionStore(pg);
        return new MailSuppressionStore();
      },
      inject: [AppConfigService, PostgresBaseRepository],
    },
  ],
  exports: [MailService, MailSuppressionStore],
})
export class MailModule {}
