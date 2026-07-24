import { IsIn } from 'class-validator';
import type { UserRole } from '../users.types.js';

/**
 * Body for PATCH /api/users/:id/role — an admin changing someone's PLATFORM
 * role. Distinct from per-team roles (teams module) and from the reporting
 * line (PATCH /users/:id/manager).
 */
export class UpdateRoleDto {
  @IsIn(['admin', 'member'])
  role!: UserRole;
}
