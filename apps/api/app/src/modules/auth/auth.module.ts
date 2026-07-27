import { Module } from '@nestjs/common';
import { PostgresBaseRepository } from '../postgres/postgres-base.repository.js';
import { AppConfigService } from '../config/config.service.js';
import { MailModule } from '../mail/mail.module.js';
import { OrgsModule } from '../orgs/orgs.module.js';
import { UsersModule } from '../users/users.module.js';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { OtpStore } from './otp.store.js';
import { PostgresOtpStore } from './otp.store.postgres.js';
import { TokenModule } from './token.module.js';

/**
 * OrgsModule is imported because sign-in now ends in a tenancy decision: which
 * orgs can this person enter, and are they still a member of the one they asked
 * for. Both are membership reads.
 *
 * TokenService is EXPORTED (and AuthService is not): the org-creation and
 * invite-accept flows both finish by minting an org token, and giving them a
 * one-dependency provider to inject keeps them out of AuthService's dependency
 * graph — see token.service.ts for why that would otherwise close into a cycle.
 */
@Module({
  imports: [UsersModule, MailModule, OrgsModule, TokenModule],
  controllers: [AuthController],
  providers: [
    AuthService,
    // Backend chosen by dbDriver(); in-memory fallback keeps the OTP flow
    // working out of the box before any DB is wired.
    {
      provide: OtpStore,
      useFactory: (cfg: AppConfigService, pg: PostgresBaseRepository) => {
        const driver = cfg.dbDriver();
        if (driver === 'postgres') return new PostgresOtpStore(pg);
        return new OtpStore();
      },
      inject: [AppConfigService, PostgresBaseRepository],
    },
  ],
  // OtpStore is exported alongside TokenService because the invite-accept flow
  // gates itself on an emailed code and must verify against the SAME store the
  // sign-in flow writes to. Under Postgres both would resolve to one table
  // anyway, but the in-memory dev fallback keeps a Map per instance — so a
  // second copy would silently mean "the code you were emailed doesn't work
  // here", which is exactly the kind of bug that only shows up on a laptop.
  // TokenModule is re-exported so anything importing AuthModule still gets
  // TokenService, without AuthModule owning the provider.
  exports: [TokenModule, OtpStore],
})
export class AuthModule {}
