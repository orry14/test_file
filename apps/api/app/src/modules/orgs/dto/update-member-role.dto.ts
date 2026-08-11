import { ApiProperty } from '@nestjs/swagger';
import { IsIn } from 'class-validator';
import type { OrgRole } from '../orgs.types.js';

/**
 * Body for PATCH /api/orgs/current/members/:userId/role.
 *
 * This is the PER-ORG role (OrgMembership.role), not the legacy global
 * `User.role` that PATCH /api/users/:id/role sets. The same human can be an
 * owner here and a plain member in another tenant, which is exactly why the two
 * endpoints exist separately.
 */
export class UpdateMemberRoleDto {
  @ApiProperty({
    enum: ['owner', 'admin', 'member'],
    description:
      'The role to grant in THIS organization. Only an owner may grant `owner` ' +
      "or change another owner's role, and the last owner cannot be demoted.",
  })
  @IsIn(['owner', 'admin', 'member'])
  role!: OrgRole;
}
