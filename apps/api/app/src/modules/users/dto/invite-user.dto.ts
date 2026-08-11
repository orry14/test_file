import { IsEmail, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

/**
 * Body accepted by POST /api/users/invite (admin-only). Adds a teammate to the
 * roster so they can be assigned work before they've signed in. The email's
 * domain must be on the sign-up allowlist (enforced in the service). `name` is
 * optional — the invitee can set it during onboarding.
 */
export class InviteUserDto {
  @IsEmail()
  email!: string;

  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  name?: string;
}
