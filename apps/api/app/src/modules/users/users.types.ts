/**
 * - `pending`     — signed up, OTP not yet verified (transient auth state).
 * - `active`      — has verified an OTP at least once.
 * - `invited`     — added to the roster by a manager so they can be assigned work,
 *                   but has never signed in. Flips to `active` on first OTP login;
 *                   the deterministic id (see `deriveUserId`) means anything attached
 *                   while invited is already theirs when they arrive.
 * - `deactivated` — removed from the team by an admin WITHOUT erasing them. The
 *                   row and history are kept, but access is cut: the auth guard
 *                   rejects their requests and OTP login refuses them, so a
 *                   still-valid JWT can't keep them in. An admin can reactivate
 *                   them, restoring the account intact.
 */
export type UserStatus = 'pending' | 'active' | 'invited' | 'deactivated';

/** Phase-1 role model — a single admin (the leader) vs everyone else. */
export type UserRole = 'admin' | 'member';

export interface User {
  id: string;
  email: string;
  status: UserStatus;
  /** 'admin' for the leader (see `auth.bootstrapAdminEmails`), else 'member'. */
  role: UserRole;
  createdAt: string;
  lastLoginAt?: string;
  /** Display name — set during onboarding. Falls back to email in the UI when missing. */
  name?: string;
  /**
   * ISO timestamp of the last time an admin deactivated this user. Set when
   * `status` flips to `deactivated`; left in place (for audit) when they're
   * reactivated. `undefined` means they've never been deactivated.
   */
  deactivatedAt?: string;
  /**
   * Optional profile picture, stored inline as a small `data:image/...;base64`
   * URL (the UI resizes to a 256px square before upload, so the row stays
   * small). `undefined` means "fall back to initials".
   */
  avatarDataUrl?: string;
  /**
   * ISO timestamp when the user finished or skipped the onboarding wizard.
   * `null` / `undefined` means onboarding is pending and the wizard should show.
   */
  onboardingCompletedAt?: string | null;
  /**
   * ISO timestamp when the user finished or skipped the first-run product tour.
   * `null` / `undefined` means the tour hasn't been seen and should trigger.
   */
  tutorialCompletedAt?: string | null;
  /**
   * Who this person reports to, org-chart-wise — orthogonal to team membership
   * (a `Team`'s `manager`/`member` roles answer "what are you working on",
   * this answers "who rolls this person up to"). `null`/`undefined` = top of
   * the org (or not yet assigned). Single parent only for now — no dotted-line
   * dual reporting. Set via `PATCH /users/:id/manager` (admin only), which
   * rejects any assignment that would create a cycle.
   */
  managerId?: string | null;
  /**
   * Opt out of PEER visibility. Sensitivity is a property of the work, not of
   * someone's level in the org chart — a founder doing diligence and a junior
   * doing incident response both need this, and neither is answered by "can my
   * reports see me". Teammates stop seeing this person entirely; their own
   * manager and org admins still do, and it changes nothing about what leaves
   * the machine.
   */
  hideFromPeers?: boolean;
}
