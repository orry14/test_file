import { Module } from '@nestjs/common';
import { CosmosBaseRepository } from '../cosmos/cosmos-base.repository.js';
import { PostgresBaseRepository } from '../postgres/postgres-base.repository.js';
import { AppConfigService } from '../config/config.service.js';
import { MailModule } from '../mail/mail.module.js';
import { UsersModule } from '../users/users.module.js';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { OtpStore } from './otp.store.js';
import { CosmosOtpStore } from './otp.store.cosmos.js';
import { PostgresOtpStore } from './otp.store.postgres.js';

@Module({
  imports: [UsersModule, MailModule],
  controllers: [AuthController],
  providers: [
    AuthService,
    // Backend chosen by dbDriver(); in-memory fallback keeps the OTP flow
    // working out of the box before any DB is wired.
    {
      provide: OtpStore,
      useFactory: (
        cfg: AppConfigService,
        cosmos: CosmosBaseRepository,
        pg: PostgresBaseRepository,
      ) => {
        const driver = cfg.dbDriver();
        if (driver === 'postgres') return new PostgresOtpStore(pg);
        if (driver === 'cosmos') return new CosmosOtpStore(cosmos);
        return new OtpStore();
      },
      inject: [AppConfigService, CosmosBaseRepository, PostgresBaseRepository],
    },
  ],
})
export class AuthModule {}
