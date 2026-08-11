import { IsEmail, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

/**
 * Body for POST /api/teams/:id/invite (admin or team manager) — see
 * TeamInvitesController in the invites module. An active member is added to
 * the team directly; anyone else receives an org invitation carrying the team.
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
