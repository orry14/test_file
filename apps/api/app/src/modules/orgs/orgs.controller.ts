import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import {
  THROTTLE_AUTH_LIMIT,
  THROTTLE_AUTH_TTL_MS,
} from '../../common/constants/throttler.constants.js';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import type { AuthenticatedUser } from '../../common/types/auth.types.js';
import { CreateOrgDto } from './dto/create-org.dto.js';
import { SlugAvailabilityQueryDto } from './dto/slug-availability.dto.js';
import { UpdateMemberRoleDto } from './dto/update-member-role.dto.js';
import { UpdateOrgDto } from './dto/update-org.dto.js';
import { UpdatePreferencesDto } from './dto/update-preferences.dto.js';
import { UpdateBrandingDto } from './dto/update-branding.dto.js';
import { OrgsService, type RosterActor } from './orgs.service.js';

/**
 * A handle probe answers "does org X exist?", so it is an enumeration oracle in
 * the same way any public-username namespace is. 30/min is generous for a
 * debounced form field and useless for a scanner — tighter than the app-wide
 * default (120), looser than the OTP limit (10) because a user genuinely does
 * try several names in a row.
 */
const SLUG_PROBE_LIMIT = 30;

/**
 * Narrow an authenticated caller to one that is definitely inside an org.
 *
 * RolesGuard already rejects an identity token on every `@Roles()` route, so on
 * those routes this can never throw — it exists to turn "the guard promised"
 * into something the type checker can see, instead of a cast that stays correct
 * only while the decorator above it does. The message matches the guard's so a
 * client gets one consistent instruction either way.
 */
function requireOrgActor(user: AuthenticatedUser): { orgId: string; actor: RosterActor } {
  if (!user.orgId || !user.role) {
    throw new ForbiddenException(
      'This action requires an organization — switch into one first (POST /api/auth/switch-org).',
    );
  }
  return { orgId: user.orgId, actor: { id: user.id, role: user.role } };
}

@ApiTags('orgs')
@ApiBearerAuth()
@Controller('orgs')
export class OrgsController {
  constructor(private readonly orgs: OrgsService) {}

  // ── pre-org surface: usable with an IDENTITY token ──────────────────────

  @Get('slug-available')
  @Throttle({ default: { limit: SLUG_PROBE_LIMIT, ttl: THROTTLE_AUTH_TTL_MS } })
  @ApiOperation({
    summary:
      'Is this org handle available? Returns `{ slug, available, reason?, message? }`, ' +
      'where `reason` is one of `invalid` | `reserved` | `taken` so the signup form ' +
      'can say precisely what is wrong. Advisory: two signups can both be told ' +
      '"free" and race — creation is what actually claims a handle.',
  })
  slugAvailable(@Query() query: SlugAvailabilityQueryDto) {
    return this.orgs.checkSlug(query.slug);
  }

  // No @Roles(): this is reachable with an identity token, which is the whole
  // point — you create your first org before you belong to any. It also works
  // from inside an org token (creating a second org), since the only thing
  // taken from the presented token is the caller's identity.
  @Post()
  @Throttle({ default: { limit: THROTTLE_AUTH_LIMIT, ttl: THROTTLE_AUTH_TTL_MS } })
  @ApiOperation({
    summary:
      'Create an organization and become its owner. `slug` is derived from `name` ' +
      'when omitted (de-duplicated with a numeric suffix); supplied explicitly it is ' +
      'taken literally and a taken handle is a 409. Returns an ORG token for the new ' +
      'org, so the client is already inside it — no switch-org round trip needed.',
  })
  create(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateOrgDto) {
    return this.orgs.createOrg({ id: user.id, email: user.email }, dto);
  }

  // ── inside one org: requires an ORG token ───────────────────────────────

  // `@Roles('member')` is the floor, i.e. "any member" — it grants nothing, and
  // exists so RolesGuard turns an identity token into the actionable "switch
  // into an organization first" 403 rather than letting the handler reach for a
  // tenant that isn't there.
  @Get('current')
  @Roles('member')
  @ApiOperation({ summary: 'The org this token is scoped to, plus the caller’s membership of it.' })
  current(@CurrentUser() user: AuthenticatedUser) {
    const { orgId } = requireOrgActor(user);
    return this.orgs.getCurrentOrg(orgId, user.id);
  }

  @Patch('current')
  @Roles('owner', 'admin')
  @ApiOperation({
    summary:
      'Update the current org (name, timezone, autoJoinDomains). `slug` is not ' +
      'patchable — it is the public handle every shared link points at.',
  })
  update(@CurrentUser() user: AuthenticatedUser, @Body() dto: UpdateOrgDto) {
    const { orgId } = requireOrgActor(user);
    return this.orgs.updateCurrentOrg(orgId, dto);
  }

  @Patch('current/preferences')
  @Roles('member')
  @ApiOperation({
    summary:
      "Set the caller's own preferences — digest-email cadence (off, daily, weekly) " +
      'and the stuck↔solved matcher opt-out. Any member may set their own; it changes ' +
      'their inbox and whether the matcher involves them, never what they can see.',
  })
  setPreferences(@CurrentUser() user: AuthenticatedUser, @Body() dto: UpdatePreferencesDto) {
    const { orgId } = requireOrgActor(user);
    return this.orgs.updateMemberPreferences(orgId, user.id, {
      digestCadence: dto.digestCadence,
      stuckMatchOptOut: dto.stuckMatchOptOut,
    });
  }

  @Get('current/branding')
  @Roles('member')
  @ApiOperation({
    summary:
      "The org's own logo, for the top bar. Separate from GET current so the " +
      'hot org read never carries an image.',
  })
  branding(@CurrentUser() user: AuthenticatedUser) {
    const { orgId } = requireOrgActor(user);
    return this.orgs.getBranding(orgId);
  }

  @Patch('current/branding')
  @Roles('owner', 'admin')
  @ApiOperation({ summary: "Set or clear the org's logo (admin only). Send null to clear." })
  setBranding(@CurrentUser() user: AuthenticatedUser, @Body() dto: UpdateBrandingDto) {
    const { orgId } = requireOrgActor(user);
    return this.orgs.setBranding(orgId, dto.logoDataUrl ?? null);
  }

  @Get('current/members')
  @Roles('member')
  @ApiOperation({
    summary:
      'The roster of the current org — every membership with its per-org role, ' +
      'status and profile. Includes deactivated members so admins can see them.',
  })
  members(@CurrentUser() user: AuthenticatedUser) {
    const { orgId } = requireOrgActor(user);
    return this.orgs.listMembers(orgId);
  }

  @Patch('current/members/:userId/role')
  @Roles('owner', 'admin')
  @ApiOperation({
    summary:
      "Change a member's role in this org. Only an owner may grant `owner` or " +
      'change another owner, and the last owner cannot be demoted. Bumps the ' +
      "membership's tokenVersion, so the target's existing sessions end at once.",
  })
  setMemberRole(
    @CurrentUser() user: AuthenticatedUser,
    @Param('userId') userId: string,
    @Body() dto: UpdateMemberRoleDto,
  ) {
    const { orgId, actor } = requireOrgActor(user);
    return this.orgs.setMemberRole(orgId, actor, userId, dto.role);
  }

  @Delete('current/members/:userId')
  @Roles('owner', 'admin')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Remove a member: status becomes `deactivated` and tokenVersion is bumped, so ' +
      'access is cut immediately while their history is kept. Refuses the last owner ' +
      '— including yourself. Returns the updated membership.',
  })
  removeMember(@CurrentUser() user: AuthenticatedUser, @Param('userId') userId: string) {
    const { orgId, actor } = requireOrgActor(user);
    return this.orgs.removeMember(orgId, actor, userId);
  }
}

/**
 * Sits on `me` rather than `orgs` because the resource is the CALLER, not an
 * org: the answer is "which tenants are you in", asked from outside all of them.
 *
 * A separate class only so the path prefix differs — Nest has no per-route
 * prefix override. It shares OrgsService and is registered by the same module.
 */
@ApiTags('orgs')
@ApiBearerAuth()
@Controller('me')
export class MeOrgsController {
  constructor(private readonly orgs: OrgsService) {}

  // Deliberately undecorated by @Roles(): it accepts EITHER token kind. An
  // identity token is the normal post-login case (the switcher is how you pick
  // an org), and an org token is the in-app switcher. Both carry the same
  // `sub`, which is the only claim this endpoint uses.
  @Get('orgs')
  @ApiOperation({
    summary:
      'Every org the caller can enter, with the org’s name/slug/timezone and the ' +
      'caller’s role in it. Active memberships only — an unredeemed invitation or a ' +
      'removed membership is not a destination. Works with an identity or org token.',
  })
  listMyOrgs(@CurrentUser() user: AuthenticatedUser) {
    return this.orgs.listMyOrgs(user.id);
  }
}
