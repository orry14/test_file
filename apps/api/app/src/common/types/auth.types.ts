// Type-only import: erased at compile time, so `common/types` gains no runtime
// dependency on `modules/orgs`. The role vocabulary belongs with the domain
// model (orgs.types.ts) — this file only says which claims a token carries.
import type { OrgRole } from '../../modules/orgs/orgs.types.js';

/**
 * Sign-in is two-stage, so a token is one of two things:
 *
 *   - `idn` — an IDENTITY token. Proves "this email verified an OTP" and nothing
 *     more. It carries no org, which means every repository call made under it
 *     hits `currentOrgId()` with no ambient scope and throws (see
 *     common/context/org-context.ts). That is not a limitation to work around —
 *     it is the security property: an identity token physically cannot read
 *     tenant data, and the enforcement is ambient rather than a check somebody
 *     has to remember to write. It is good for exactly the org-selection
 *     surface: GET /api/me/orgs, POST /api/orgs, POST /api/auth/switch-org and
 *     the invite routes.
 *
 *   - `org` — an ORG token. Carries the tenant, the caller's role *in that
 *     tenant*, and the membership's token version. This is the token every
 *     product request uses.
 *
 * The discriminator is a required claim rather than "org is present ⇒ org
 * token": a missing claim must never be interpretable as a *more* privileged
 * shape, and an explicit `typ` makes the guard's branch total.
 */
export type TokenType = 'idn' | 'org';

export interface JwtPayload {
  /** Which of the two token kinds this is. Required on both. */
  typ: TokenType;
  /**
   * Subject — the GLOBAL identity id (`deriveUserId(email)`), on both token
   * kinds. One human is one `sub` no matter how many orgs they belong to.
   */
  sub: string;
  email: string;
  /** orgId — REQUIRED when `typ === 'org'`, absent otherwise. */
  org?: string;
  /**
   * The member's role in `org`. Per-org by definition: the same person can be
   * an `owner` in one tenant and a `member` in another, so this is meaningless
   * without `org` beside it.
   */
  role?: OrgRole;
  /**
   * `OrgMembership.tokenVersion` at issue time. The guard compares it against
   * the stored value on every request, which is what makes revocation immediate
   * instead of "whenever the token happens to expire".
   */
  tv?: number;
  /** Issued-at, seconds since epoch. */
  iat?: number;
  /** Expiry, seconds since epoch. */
  exp?: number;
}

/**
 * What `req.user` holds after JwtAuthGuard has run — the resolved caller, not
 * the raw claims.
 *
 * `orgId` / `role` / `membershipId` are optional because an identity token
 * genuinely has none of them. Code that needs a tenant must therefore say so
 * (or, better, let the repository layer's ambient scope say it for them).
 */
export interface AuthenticatedUser {
  id: string;
  email: string;
  orgId?: string;
  role?: OrgRole;
  membershipId?: string;
}
