import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { OtpStore } from '../auth/otp.store.js';
import { PostgresOtpStore } from '../auth/otp.store.postgres.js';
import { AppConfigService } from '../config/config.service.js';
import { MailModule } from '../mail/mail.module.js';
import { OrgsModule } from '../orgs/orgs.module.js';
import { PostgresBaseRepository } from '../postgres/postgres-base.repository.js';
import { UsersModule } from '../users/users.module.js';
import { OrgInvitesController, PublicInvitesController } from './invites.controller.js';
import { InvitesService } from './invites.service.js';

/**
 * The invitation flow: issue, list, revoke, preview, accept.
 *
 * Imports:
 *   - OrgsModule  — InvitesRepository / MembershipsRepository / OrgsRepository.
 *   - AuthModule  — TokenService, to mint the org token a successful accept returns.
 *   - UsersModule — the global identity the invitee ends up attached to.
 *   - MailModule  — the invitation itself, and the OTP that gates accepting it.
 *
 * No module imports this one back, so the graph stays a tree.
 */
@Module({
  imports: [OrgsModule, AuthModule, UsersModule, MailModule],
  controllers: [OrgInvitesController, PublicInvitesController],
  providers: [
    InvitesService,
    // TEMPORARY DUPLICATE. AuthModule provides OtpStore but exports only
    // TokenService, so the accept flow cannot inject the store the sign-in flow
    // uses. Re-declaring the same factory here is the smallest change that
    // works without editing a file this wave does not own.
    //
    // It is correct rather than merely convenient because the invite challenge
    // is self-contained: this module both ISSUES and VERIFIES its own code, so
    // the two instances never need to see each other's rows. Under
    // `DB_DRIVER=postgres` they are backed by the same table anyway; only the
    // in-memory dev fallback actually keeps two maps, and the one visible
    // consequence is that a code from POST /api/auth/request-otp will not
    // satisfy an invite accept there. See crossFileNotes — once AuthModule
    // exports OtpStore, delete this provider.
    {
      provide: OtpStore,
      useFactory: (cfg: AppConfigService, pg: PostgresBaseRepository) =>
        cfg.dbDriver() === 'postgres' ? new PostgresOtpStore(pg) : new OtpStore(),
      inject: [AppConfigService, PostgresBaseRepository],
    },
  ],
  exports: [InvitesService],
})
export class InvitesModule {}
