import { IsEmail, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

/**
 * Body for POST /api/teams/:id/invite (admin or team manager). Invites by
 * email straight into the team — creates the `invited` user row when the
 * address is new, then adds the membership.
 */
export class InviteToTeamDto {
  @IsEmail()
  email!: string;

  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  name?: string;
}
