import { IsIn } from 'class-validator';
import type { TeamRole } from '../teams.types.js';

/** Body for PATCH /api/teams/:id/members/:userId (admin or team manager). */
export class SetMemberRoleDto {
  @IsIn(['manager', 'member'])
  role!: TeamRole;
}
