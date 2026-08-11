import { Body, Controller, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { Public } from '../../common/decorators/public.decorator.js';
import {
  THROTTLE_AUTH_LIMIT,
  THROTTLE_AUTH_TTL_MS,
} from '../../common/constants/throttler.constants.js';
import type { AuthenticatedUser } from '../../common/types/auth.types.js';
import { AuthService } from './auth.service.js';
import { RequestOtpDto } from './dto/request-otp.dto.js';
import { SignupDto } from './dto/signup.dto.js';
import { SwitchOrgDto } from './dto/switch-org.dto.js';
import { VerifyOtpDto } from './dto/verify-otp.dto.js';

@ApiTags('auth')
@Controller('auth')
@Throttle({ default: { limit: THROTTLE_AUTH_LIMIT, ttl: THROTTLE_AUTH_TTL_MS } })
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Public()
  @Post('signup')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Sign up with email (whitelisted domains only). Triggers an OTP.' })
  signup(@Body() dto: SignupDto) {
    return this.auth.signup(dto.email, dto.captchaToken);
  }

  @Public()
  @Post('request-otp')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Request a new OTP for an existing email.' })
  requestOtp(@Body() dto: RequestOtpDto) {
    return this.auth.requestOtp(dto.email);
  }

  @Public()
  @Post('verify-otp')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Verify an OTP. Returns an IDENTITY token plus the orgs you can enter. ' +
      'An identity token proves who you are and nothing else — it cannot read ' +
      'any tenant data. Exchange it for an org token via POST /auth/switch-org ' +
      '(or by creating an org / accepting an invite). Route on `memberships`: ' +
      'none → create an org, one → switch straight in, several → show a picker.',
  })
  verifyOtp(@Body() dto: VerifyOtpDto) {
    return this.auth.verifyOtp(dto.email, dto.otp);
  }

  // Authenticated, but accepts EITHER token type: an identity token (the normal
  // post-login path) or an org token (the org switcher, called from inside a
  // tenant). Both carry the same `sub`, and that identity is the only thing
  // this endpoint takes from the presented token — access to the target org is
  // re-derived from the membership row.
  @ApiBearerAuth()
  @Post('switch-org')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Exchange the current token for an ORG token scoped to `orgId`. Requires ' +
      'an active membership of that org. This is the only way to obtain a token ' +
      'that can read tenant data.',
  })
  switchOrg(@CurrentUser() user: AuthenticatedUser, @Body() dto: SwitchOrgDto) {
    return this.auth.switchOrg({ id: user.id, email: user.email }, dto.orgId);
  }
}
