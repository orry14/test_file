import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import {
  THROTTLE_AUTH_LIMIT,
  THROTTLE_AUTH_TTL_MS,
} from '../../common/constants/throttler.constants.js';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { Public } from '../../common/decorators/public.decorator.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import type { AuthenticatedUser } from '../../common/types/auth.types.js';
import { InviteToTeamDto } from '../teams/dto/invite-to-team.dto.js';
import { AcceptInviteDto } from './dto/accept-invite.dto.js';
import { CreateInvitesDto } from './dto/create-invites.dto.js';
import { InvitesService } from './invites.service.js';

/**
 * The admin half of invitations, inside a tenant.
 *
 * `orgs/current` rather than `orgs/:id`: the org is whichever one the presented
 * token is scoped to, so there is no path segment a caller could point at
 * somebody else's tenant. RolesGuard is global, so the @Roles() decorators below
 * are the whole authorization story for these three routes — they are written
 * per-route rather than on the class so that reading the file tells you which
 * routes are privileged.
 */
@ApiTags('invites')
@ApiBearerAuth()
@Controller('orgs/current/invites')
export class OrgInvitesController {
  constructor(private readonly invites: InvitesService) {}

  @Post()
  @Roles('owner', 'admin')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary:
      'Invite one or more addresses into the current org. Each invitee is ' +
      'emailed a single-use link; the raw token is never returned here and is ' +
      'never stored. Addresses that are already active members are skipped, not ' +
      'rejected. Over the seat limit the whole request is refused. Only an owner ' +
      'may invite an owner.',
  })
  create(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateInvitesDto) {
    return this.invites.createInvites(user, dto);
  }

  @Get()
  @Roles('owner', 'admin')
  @ApiOperation({
    summary: 'Outstanding (unaccepted, unrevoked, unexpired) invitations for the current org.',
  })
  list(@CurrentUser('orgId') orgId: string) {
    return this.invites.listPending(orgId);
  }

  @Delete(':id')
  @Roles('owner', 'admin')
  @ApiOperation({
    summary:
      'Revoke a pending invitation — sets `revokedAt`, which makes its link ' +
      'unredeemable and frees the seat it was holding. Idempotent.',
  })
  revoke(@CurrentUser('orgId') orgId: string, @Param('id') id: string) {
    return this.invites.revoke(orgId, id);
  }
}

/**
 * The invitee's half — necessarily unauthenticated.
 *
 * The person following an invite link has no account yet, no org, and no token;
 * the link IS the credential. Both routes are therefore @Public(), and both are
 * throttled at the auth rate rather than the default: accept can trigger an
 * outbound email, and preview is the natural place to grind tokens.
 *
 * Neither route takes an org, and neither reveals one it wasn't given a valid
 * token for — every failure is the same generic 404 (see
 * InvitesService.requireRedeemable).
 */
@ApiTags('invites')
@Controller('invites')
@Throttle({ default: { limit: THROTTLE_AUTH_LIMIT, ttl: THROTTLE_AUTH_TTL_MS } })
export class PublicInvitesController {
  constructor(private readonly invites: InvitesService) {}

  @Public()
  @Get(':token')
  @ApiOperation({
    summary:
      'Preview an invitation: who invited you, to which org, at which address, ' +
      'and until when. Strictly read-only — no code is sent and nothing is ' +
      'consumed, so link crawlers cannot spend the invitation. Any invalid, ' +
      'expired, revoked or already-used token returns the same generic 404.',
  })
  preview(@Param('token') token: string) {
    return this.invites.preview(token);
  }

  @Public()
  @Post(':token/accept')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Accept an invitation. Call once with an empty body to have a one-time ' +
      'code mailed to the invited address ({ requiresOtp: true }); call again ' +
      'with that code to join and receive an ORG token. A link click alone never ' +
      'creates a membership — the code is what proves you own the mailbox.',
  })
  accept(@Param('token') token: string, @Body() dto: AcceptInviteDto) {
    return this.invites.accept(token, dto.otp);
  }
}

/**
 * The team-scoped invite door — the Teams page's "Add members" by email.
 * Hosted here rather than in TeamsModule because the flow is an org invitation
 * first (InvitesService already depends on TeamsService; the reverse would
 * cycle the module graph). Deliberately no @Roles(): a team MANAGER is org-role
 * 'member', so the role check has to be the service's staff-or-team-manager
 * test, not a decorator that only sees org roles.
 */
@ApiTags('teams')
@ApiBearerAuth()
@Controller('teams')
export class TeamInvitesController {
  constructor(private readonly invites: InvitesService) {}

  @Post(':id/invite')
  @ApiOperation({
    summary:
      'Invite by email into a team (org staff or team manager). An active member ' +
      'of this org is added directly; anyone else receives an org invitation ' +
      'carrying the team and joins it on acceptance.',
  })
  invite(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: InviteToTeamDto,
  ) {
    return this.invites.inviteToTeam(user, id, dto.email);
  }
}
