import { currentOrgContextOrNull } from '../../common/context/org-context.js';
import type { OrgRole } from '../orgs/orgs.types.js';

/**
 * "Is this caller org staff?" — the one predicate every product module uses when
 * a rule reads *"…or an admin"* mid-method.
 *
 * WHY IT EXISTS AT ALL. Until multi-tenancy these modules asked
 * `user.role === 'admin'`, reading the GLOBAL `User.role`. That field is now
 * legacy: the same human can be an `owner` of one org and a plain `member` of
 * another, so a global answer is wrong in one of them the moment anybody joins a
 * second tenant. Authorization has exactly one correct source — the caller's
 * OrgMembership role for the org the request is scoped to.
 *
 * WHY IT LIVES HERE. Its natural home is beside {@link OrgRole} in
 * `modules/orgs`, next to RolesGuard's seniority table. `modules/teams` is the
 * lowest module that tasks, twin, chat, activity and integrations all already
 * depend on, so this is the cheapest shared home available today; the file has
 * no Nest wiring and no runtime imports beyond the org context, so moving it is
 * a one-line import change whenever the orgs module is opened up.
 */

/**
 * `owner` counts as `admin`, deliberately and identically to RolesGuard's RANK
 * table: an owner who could not do what their own admins can do would be a
 * permanent papercut, and every call site would work around it by spelling out
 * both roles — at which point the one that got forgotten is the bug.
 *
 * Written as a two-term comparison rather than a rank lookup because these are
 * *floor* checks with a single floor. Route-level rules that need a different
 * floor (owner-only billing, say) belong on `@Roles`, not here.
 */
export function isOrgStaff(role: OrgRole | null | undefined): boolean {
  return role === 'owner' || role === 'admin';
}

/**
 * The acting caller's role in the current org.
 *
 * Two sources, in priority order:
 *
 *   1. `explicit` — handed down from the controller out of
 *      `AuthenticatedUser.role`, which JwtAuthGuard read off the stored
 *      membership row. Preferred, because it still works when the service is
 *      called from somewhere that has no ambient scope.
 *   2. The ambient request scope established by OrgScopeInterceptor.
 *
 * `null` when there is neither — a device-signed sync, a seed script, a
 * background job. That is treated as "not staff" by {@link callerIsOrgStaff},
 * which is the safe direction: a caller we cannot place in an org must not be
 * handed that org's admin powers by default.
 */
export function actingOrgRole(explicit?: OrgRole | null): OrgRole | null {
  return explicit ?? currentOrgContextOrNull()?.role ?? null;
}

/** {@link isOrgStaff} applied to {@link actingOrgRole} — the usual call. */
export function callerIsOrgStaff(explicit?: OrgRole | null): boolean {
  return isOrgStaff(actingOrgRole(explicit));
}
