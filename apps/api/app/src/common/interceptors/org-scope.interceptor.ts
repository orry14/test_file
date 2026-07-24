import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { Observable } from 'rxjs';
import { runInOrg } from '../context/org-context.js';
import type { AuthenticatedUser } from '../types/auth.types.js';

/**
 * Establishes the per-request tenant scope: everything downstream of this — the
 * route handler, the services it calls, and every repository statement they
 * issue — runs inside `runInOrg()` for the org the caller authenticated into.
 *
 * This is the single place a request acquires a tenant. Registered globally
 * (APP_INTERCEPTOR in app.module.ts) and ordered LAST so it sits innermost,
 * closest to the handler; Nest runs guards before interceptors, so `req.user`
 * has already been resolved by JwtAuthGuard when this runs.
 *
 * Requests with no org — an identity token, or a @Public() route — get NO
 * scope, deliberately. `currentOrgId()` then throws, so a handler that reaches
 * for tenant data without a tenant fails loudly instead of reading the wrong
 * partition. Fail-closed is the entire design; see common/context/org-context.ts.
 */
@Injectable()
export class OrgScopeInterceptor implements NestInterceptor {
  intercept(ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    // Non-HTTP execution contexts (none today, but @nestjs/event-emitter and
    // any future transport add them) have no `req.user` to read.
    if (ctx.getType() !== 'http') return next.handle();

    const req = ctx.switchToHttp().getRequest<{ user?: AuthenticatedUser }>();
    const user = req.user;
    if (!user?.orgId) return next.handle();

    // `role` is always set alongside `orgId` by JwtAuthGuard; `?? 'member'`
    // is least-privilege insurance, not an expected branch.
    const scope = { orgId: user.orgId, userId: user.id, role: user.role ?? 'member' };

    // AsyncLocalStorage + RxJS is subtle, so this is written to depend on
    // nothing about how Nest builds the interceptor chain.
    //
    // The tempting one-liner — `return runInOrg(scope, () => next.handle())` —
    // only creates the observable inside the scope. An observable is a recipe;
    // the handler actually runs when somebody SUBSCRIBES, and Nest subscribes
    // later, from outside this call. It happens to work on Nest 11 (the chain
    // is stitched together with promises created during `handle()`, which
    // inherit the store) but it works by accident of an internal detail.
    //
    // Wrapping the *subscription* removes the accident: `runInOrg` is entered
    // before `.subscribe()` fires the handler, so the handler and every async
    // continuation beneath it inherit the store by construction. Both forms
    // were measured — see org-scope.interceptor.spec.ts, which pins the
    // behaviour through a real HTTP request rather than trusting this comment.
    //
    // The Subscription returned by `.subscribe()` becomes the Observable's
    // teardown, so an aborted request still unsubscribes downstream.
    return new Observable((subscriber) =>
      runInOrg(scope, () => next.handle().subscribe(subscriber)),
    );
  }
}
