import { describe, expect, it } from '@jest/globals';
import { ForbiddenException, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { OrgRole } from '../../modules/orgs/orgs.types.js';
import { Roles } from '../decorators/roles.decorator.js';
import type { AuthenticatedUser } from '../types/auth.types.js';
import { RolesGuard } from './roles.guard.js';

/**
 * A real controller shape decorated with the real @Roles(), so the metadata key
 * and the Reflector lookup are exercised rather than stubbed — a rename of
 * ROLES_KEY should break this file, not slip through green.
 */
class Routes {
  @Roles('owner', 'admin')
  staff(): void {}

  @Roles('owner')
  ownerOnly(): void {}

  undecorated(): void {}
}

function ctx(handler: () => void, user?: AuthenticatedUser): ExecutionContext {
  return {
    getHandler: () => handler,
    getClass: () => Routes,
    switchToHttp: () => ({ getRequest: () => ({ user }) }),
  } as unknown as ExecutionContext;
}

function member(role: OrgRole): AuthenticatedUser {
  return { id: 'u1', email: 'jane@acme.com', orgId: 'org-acme', role, membershipId: 'org-acme:u1' };
}

describe('RolesGuard', () => {
  const guard = new RolesGuard(new Reflector());

  describe('owner | admin', () => {
    const route = Routes.prototype.staff;

    it('allows an owner', () => {
      expect(guard.canActivate(ctx(route, member('owner')))).toBe(true);
    });

    it('allows an admin', () => {
      expect(guard.canActivate(ctx(route, member('admin')))).toBe(true);
    });

    it('denies a member', () => {
      expect(() => guard.canActivate(ctx(route, member('member')))).toThrow(ForbiddenException);
      expect(() => guard.canActivate(ctx(route, member('member')))).toThrow(/you are member/);
    });
  });

  describe('owner only', () => {
    const route = Routes.prototype.ownerOnly;

    it('allows the owner', () => {
      expect(guard.canActivate(ctx(route, member('owner')))).toBe(true);
    });

    // Seniority is a floor, not a collapse: `owner` implying `admin` must not
    // run backwards, or every owner-only action (billing, deleting the tenant)
    // silently becomes admin-accessible.
    it('denies an admin', () => {
      expect(() => guard.canActivate(ctx(route, member('admin')))).toThrow(/Requires owner/);
    });
  });

  it('lets an undecorated route through — this guard only ever narrows', () => {
    expect(guard.canActivate(ctx(Routes.prototype.undecorated, member('member')))).toBe(true);
    // Even with no caller at all: authentication is JwtAuthGuard's job, and
    // duplicating it here would make an unauthenticated @Public() route 403.
    expect(guard.canActivate(ctx(Routes.prototype.undecorated, undefined))).toBe(true);
  });

  it('tells an identity token to choose an org rather than reporting a permission problem', () => {
    const identity: AuthenticatedUser = { id: 'u1', email: 'jane@acme.com' };
    expect(() => guard.canActivate(ctx(Routes.prototype.staff, identity))).toThrow(/switch-org/);
  });

  it('rejects a request the auth guard never populated', () => {
    expect(() => guard.canActivate(ctx(Routes.prototype.staff, undefined))).toThrow(
      'Not authenticated',
    );
  });
});
