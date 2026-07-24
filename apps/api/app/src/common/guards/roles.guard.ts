import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import type { OrgRole } from '../../modules/orgs/orgs.types.js';
import { ROLES_KEY } from '../decorators/roles.decorator.js';
import type { AuthenticatedUser } from '../types/auth.types.js';

/**
 * Seniority, so that a rule can be written once and still mean "or anything
 * above it". `owner` implies `admin`: an owner who could not do what their own
 * admins can do would be a permanent papercut, and every deployment would work
 * around it by listing both roles at every call site — at which point the one
 * that got forgotten is the bug.
 *
 * `@Roles('owner')` still excludes admins, because the ordering is a floor, not
 * a collapse: owner-only actions (billing, deleting the tenant) stay owner-only.
 */
const RANK: Record<OrgRole, number> = { owner: 3, admin: 2, member: 1 };

/**
 * Enforces @Roles() against the caller's role in the CURRENT org.
 *
 * Registered globally in CommonModule, immediately after JwtAuthGuard — global
 * guards run in registration order, so `req.user` is already resolved and this
 * guard needs no storage access at all. That matters: the role was read from
 * the membership row one guard ago and validated against `tokenVersion`, so
 * re-reading it here would be a second round trip to learn something we already
 * know to be current.
 */
@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(ctx: ExecutionContext): boolean {
    const required = this.reflector.getAllAndOverride<OrgRole[] | undefined>(ROLES_KEY, [
      ctx.getHandler(),
      ctx.getClass(),
    ]);
    // No decorator (or an empty one) = no role requirement. Authentication is
    // still enforced by JwtAuthGuard; this guard only ever *narrows*.
    if (!required || required.length === 0) return true;

    const req = ctx.switchToHttp().getRequest<Request & { user?: AuthenticatedUser }>();
    const user = req.user;
    if (!user) throw new ForbiddenException('Not authenticated');

    // An identity token has no org and therefore no role. This is a distinct,
    // actionable failure — "pick an organization first", not "you lack
    // permission" — because the fix is a call to /api/auth/switch-org, and a
    // generic 403 would send the client hunting for a permissions problem that
    // does not exist.
    if (!user.orgId || !user.role) {
      throw new ForbiddenException(
        'This action requires an organization — switch into one first (POST /api/auth/switch-org).',
      );
    }

    const floor = Math.min(...required.map((role) => RANK[role]));
    if (RANK[user.role] < floor) {
      throw new ForbiddenException(
        `Requires ${required.join(' or ')} in this organization — you are ${user.role}.`,
      );
    }
    return true;
  }
}
