import { describe, expect, it } from '@jest/globals';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { AppModule } from '../app.module.js';
import { CommonModule } from './common.module.js';
import { JwtAuthGuard } from './guards/jwt-auth.guard.js';
import { RolesGuard } from './guards/roles.guard.js';
import { OrgScopeInterceptor } from './interceptors/org-scope.interceptor.js';

/** The `useClass` of every provider registered under `token`, in declared order. */
function globalsFor(module: unknown, token: symbol | string): unknown[] {
  const providers =
    (Reflect.getMetadata('providers', module as object) as
      { provide?: unknown; useClass?: unknown }[] | undefined) ?? [];
  return providers.filter((p) => p.provide === token).map((p) => p.useClass);
}

/**
 * Nest applies global enhancers in the order they are declared, and two of
 * those orderings are load-bearing rather than cosmetic. Both are otherwise
 * invisible: reversing either produces a wiring that boots cleanly and then
 * misbehaves at request time, which is exactly the kind of regression a
 * behavioural test in a hand-built module cannot catch — that module declares
 * its own order.
 */
describe('global enhancer wiring', () => {
  it('resolves the caller before checking their role', () => {
    // RolesGuard reads `req.user.role`, which JwtAuthGuard writes. Swap these
    // and every @Roles() route 403s with "Not authenticated".
    expect(globalsFor(CommonModule, APP_GUARD)).toEqual([JwtAuthGuard, RolesGuard]);
  });

  it('puts the org scope innermost, so it wraps the route handler', () => {
    const interceptors = globalsFor(AppModule, APP_INTERCEPTOR);
    expect(interceptors).toContain(OrgScopeInterceptor);
    // Last = closest to the handler. Anything registered after it would run
    // inside the tenant scope needlessly; more importantly, the scope must not
    // be established so far out that a later interceptor could replace the
    // observable it wraps.
    expect(interceptors[interceptors.length - 1]).toBe(OrgScopeInterceptor);
  });
});
