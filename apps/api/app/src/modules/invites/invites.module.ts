import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { MailModule } from '../mail/mail.module.js';
import { OrgsModule } from '../orgs/orgs.module.js';
import { TeamsModule } from '../teams/teams.module.js';
import { UsersModule } from '../users/users.module.js';
import {
  OrgInvitesController,
  PublicInvitesController,
  TeamInvitesController,
} from './invites.controller.js';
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
  imports: [OrgsModule, AuthModule, UsersModule, MailModule, TeamsModule],
  controllers: [OrgInvitesController, PublicInvitesController, TeamInvitesController],
  // OtpStore comes from AuthModule rather than being re-provided here, so the
  // invite challenge verifies against the same store the sign-in flow writes to.
  providers: [InvitesService],
  exports: [InvitesService],
})
export class InvitesModule {}
