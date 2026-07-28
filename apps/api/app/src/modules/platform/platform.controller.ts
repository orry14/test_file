import { Body, Controller, Get, Param, Patch, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../../common/types/auth.types.js';
import { AppConfigService } from '../config/config.service.js';
import { SetSeatLimitDto } from './dto/set-seat-limit.dto.js';
import { PlatformOperatorGuard } from './platform.guard.js';
import { PlatformService } from './platform.service.js';

/**
 * Platform-operator routes. Every one of them is invisible (404) to anybody not
 * on `AUTH_PLATFORM_OPERATOR_EMAILS` — see PlatformOperatorGuard.
 *
 * `GET /platform/me` is the exception that answers for everyone, because the
 * web app needs to know whether to render the nav item at all and a 404 there
 * would be indistinguishable from the API being down.
 */
@ApiTags('platform')
@ApiBearerAuth()
@Controller('platform')
export class PlatformController {
  constructor(
    private readonly platform: PlatformService,
    private readonly cfg: AppConfigService,
  ) {}

  @Get('me')
  @ApiOperation({
    summary:
      'Whether the caller is a platform operator. Answers for everyone (false ' +
      'rather than 404) so the client can decide what to render.',
  })
  me(@CurrentUser() user: AuthenticatedUser): { operator: boolean } {
    return { operator: this.cfg.isPlatformOperator(user.email) };
  }

  @Get('orgs')
  @UseGuards(PlatformOperatorGuard)
  @ApiOperation({ summary: 'Every org with its seat usage. Counts only — no member data.' })
  listOrgs() {
    return this.platform.listOrgs();
  }

  @Patch('orgs/:orgId/seat-limit')
  @UseGuards(PlatformOperatorGuard)
  @ApiOperation({
    summary:
      'Set an org’s seat limit. The only way it changes — there is no ' +
      'self-serve upgrade, by design: an admin who can raise their own ceiling ' +
      'does not have a limit.',
  })
  setSeatLimit(
    @Param('orgId') orgId: string,
    @Body() dto: SetSeatLimitDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.platform.setSeatLimit(orgId, dto.seatLimit, user.email);
  }
}
