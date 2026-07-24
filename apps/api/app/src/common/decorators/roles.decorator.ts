import { SetMetadata } from '@nestjs/common';
import type { OrgRole } from '../../modules/orgs/orgs.types.js';

export const ROLES_KEY = 'orgRoles';

/**
 * Require one of these per-org roles on a route (or a whole controller).
 *
 *   `@Roles('owner', 'admin')`  — org staff only
 *   `@Roles('owner')`           — the owner alone (billing, deleting the org)
 *
 * Enforced by RolesGuard, which is registered globally — the decorator alone is
 * enough, no `@UseGuards` needed. An undecorated route is open to any
 * authenticated member, which keeps the decorator's presence the whole story:
 * you can read a controller and see exactly which routes are privileged.
 *
 * The roles here are ORG roles (OrgMembership.role), not the legacy global
 * User.role. That distinction is the point: the same person can be an owner in
 * one tenant and a plain member in another, so the answer depends on which org
 * token they presented.
 */
export const Roles = (...roles: OrgRole[]) => SetMetadata(ROLES_KEY, roles);
