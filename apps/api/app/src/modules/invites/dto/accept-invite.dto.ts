import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsOptional, IsString, Length } from 'class-validator';

/**
 * Body for POST /api/invites/:token/accept.
 *
 * The endpoint is deliberately two-phase against the SAME route: call it with
 * no `otp` and it mails one to the invited address; call it again with the code
 * and the membership is created. A link click alone must never make somebody a
 * member — the token proves only that whoever holds it received (or intercepted)
 * the email, while the OTP proves control of the mailbox the invite named.
 */
export class AcceptInviteDto {
  @ApiPropertyOptional({
    example: '123456',
    description: 'The one-time code mailed by the first (bodyless) call. Omit it to request one.',
  })
  @IsOptional()
  @IsString()
  @Length(4, 10)
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  otp?: string;
}
