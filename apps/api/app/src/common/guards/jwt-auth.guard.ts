import {
  CanActivate,
  ExecutionContext,
  Injectable,
  Logger,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import type { Request } from 'express';
import { MembershipsRepository } from '../../modules/orgs/memberships.repository.js';
import type { OrgMembership } from '../../modules/orgs/orgs.types.js';
import { UsersService } from '../../modules/users/users.service.js';
import { runInOrg } from '../context/org-context.js';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator.js';
import type { AuthenticatedUser, JwtPayload } from '../types/auth.types.js';

/**
 * Turns a bearer token into `req.user`.
 *
 * For an ORG token this is not just a signature check: it resolves the caller's
 * MEMBERSHIP of the org named in the token and re-derives their role from the
 * stored row. The token's own `role` claim is never trusted as the answer —
 * it is only compared, via `tokenVersion`, against the row that is authoritative.
 *
 * Routes marked @Public() skip all of this, exactly as before.
 */
@Injectable()
export class JwtAuthGuard implements CanActivate {
  private readonly logger = new Logger(JwtAuthGuard.name);

  constructor(
    private readonly reflector: Reflector,
    private readonly jwt: JwtService,
    // NOT optional, unlike UsersService below. Membership resolution is what
    // makes an org token mean anything — if this provider were missing the
    // guard would have to either fail every request or trust the token's own
    // role/org claims, and "trust the claims" is precisely the hole
    // tokenVersion exists to close. A missing provider must be a wiring error
    // at boot, not a silently weaker check at runtime.
    private readonly memberships: MembershipsRepository,
    // Optional so narrow test modules can wire the guard without the whole
    // users graph. In the real app CommonModule imports UsersModule, so this is
    // always present. It backs the PLATFORM-level ban (User.status), which is a
    // different thing from being deactivated in one org — see below.
    @Optional() private readonly users?: UsersService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      ctx.getHandler(),
      ctx.getClass(),
    ]);
    if (isPublic) return true;

    const req = ctx.switchToHttp().getRequest<Request & { user?: AuthenticatedUser }>();
    const token = this.extractToken(req);
    if (!token) throw new UnauthorizedException('Missing bearer token');

    let payload: JwtPayload;
    try {
      payload = await this.jwt.verifyAsync<JwtPayload>(token);
    } catch (err) {
      this.logger.debug(`Token verification failed: ${(err as Error).message}`);
      throw new UnauthorizedException('Invalid or expired token');
    }

    // Platform-level ban. Orthogonal to per-org deactivation: this cuts a person
    // out of the whole install (every org, and the org-selection surface too),
    // whereas an OrgMembership going `deactivated` only removes them from one
    // tenant. Both must be enforced, so both are checked.
    //
    // Only block when the row EXISTS and is deactivated. A *missing* row is the
    // external-cleanup case the self-heal path handles (see
    // UsersService.findOrRecreateForJwt) — let it through so /api/me can recreate
    // the row and the session survives, exactly as before.
    if (this.users) {
      const user = await this.users.findByIdOrNull(payload.sub);
      if (user?.status === 'deactivated') {
        this.logger.debug(`Rejecting deactivated user ${payload.sub}`);
        throw new UnauthorizedException('Your account has been deactivated. Contact an admin.');
      }
    }

    // TOTAL on purpose. This used to be `typ === 'org' ? … : identity`, so ANY
    // unrecognised type fell through and became a working identity token — a
    // narrow-purpose token (a stream ticket, say) would silently be accepted as
    // a general credential everywhere else. New token types must opt in here.
    if (payload.typ === 'org') {
      req.user = await this.resolveOrgCaller(payload);
    } else if (payload.typ === 'idn') {
      // An identity token resolves to identity and nothing else. No orgId means
      // the OrgScopeInterceptor establishes no scope, which means any
      // tenant-scoped read downstream throws rather than guessing an org.
      req.user = { id: payload.sub, email: payload.email };
    } else {
      this.logger.debug(`Rejecting token with unsupported typ="${String(payload.typ)}"`);
      throw new UnauthorizedException('That sign-in is not valid here.');
    }

    return true;
  }

  /**
   * Resolve an org token against the stored membership — the heart of the guard.
   */
  private async resolveOrgCaller(payload: JwtPayload): Promise<AuthenticatedUser> {
    // A token claiming `typ: 'org'` without an org is malformed (we never mint
    // one), and treating it as an identity token would silently upgrade a
    // corrupt token into a working session. Refuse.
    if (!payload.org) {
      throw new UnauthorizedException('Malformed token: org token without an org');
    }

    const membership = await this.loadMembership(payload.org, payload.sub);

    // Three rejections, one message. They are deliberately indistinguishable to
    // the caller: "you were removed", "you were never a member" and "your token
    // is stale" would otherwise let anyone holding a signed token probe which
    // orgs a user belongs to.
    if (!membership || membership.status === 'deactivated') {
      this.logger.debug(
        `Rejecting ${payload.sub} in org ${payload.org}: ` +
          `${membership ? 'membership deactivated' : 'no membership'}`,
      );
      throw new UnauthorizedException('You no longer have access to this organization.');
    }

    // Immediate revocation. Every event that must invalidate live sessions for
    // this person IN THIS ORG — a role change, a removal, a deactivation —
    // bumps `OrgMembership.tokenVersion`, so every token minted before the bump
    // fails right here on its next request instead of surviving until it
    // expires. The blast radius is exactly one membership: their tokens for
    // their *other* orgs carry a different `tv` against a different row and are
    // untouched, which is the whole reason the counter lives on the membership
    // rather than on the User.
    if (payload.tv !== membership.tokenVersion) {
      this.logger.debug(
        `Rejecting stale token for ${payload.sub} in org ${payload.org}: ` +
          `tv=${String(payload.tv)} but membership is at ${membership.tokenVersion}`,
      );
      throw new UnauthorizedException('Your session is out of date — please sign in again.');
    }

    return {
      id: membership.userId,
      email: payload.email,
      orgId: membership.orgId,
      // From the STORED row, never from the token's `role` claim. They agree
      // whenever `tv` matches (a role change bumps the version), so this is
      // belt-and-braces — but it means the claim is never the thing authorizing
      // anything, and a future code path that forgets to bump the counter
      // degrades to "stale role" rather than "forged role".
      role: membership.role,
      membershipId: membership.id,
    };
  }

  /**
   * The membership point-read, run inside the tenant it is about.
   *
   * ORG_MEMBER is a tenant-scoped doc type, so the repository needs an ambient
   * scope or it throws — and this lookup runs *before* the request's scope
   * exists, because its result is what establishes that scope. Chicken and egg,
   * resolved by entering the scope the (signed, unexpired) token names.
   *
   * Why that is safe, rather than circular:
   *   - `orgId` comes from a claim we have just cryptographically verified, not
   *     from anything the client can shape at request time.
   *   - The read is a point read at `(orgId, `${orgId}:${userId}`)`. Entering
   *     org X's scope buys the caller the ability to look up exactly one row —
   *     their own membership of X. There is nothing else in that scope this
   *     call can reach.
   *   - A token naming an org the user does not belong to therefore reads null
   *     and is rejected a few lines up. Claiming an org you are not in gets you
   *     a 401, not that org's data.
   *   - `role: 'member'` is hardcoded, NOT taken from the token: this scope must
   *     not grant the privilege it is in the middle of verifying. The real role
   *     is read off the row and applied afterwards, by the interceptor.
   *
   * The alternative — `queryDocsAcrossOrgs` — would work too, but it is a
   * genuine hole in the tenancy boundary and deliberately kept to a list of two
   * (see PostgresBaseRepository). A per-request auth check does not belong on
   * that list when a precisely-scoped point read does the same job.
   */
  private loadMembership(orgId: string, userId: string): Promise<OrgMembership | null> {
    return runInOrg({ orgId, userId, role: 'member' }, () =>
      this.memberships.findByOrgAndUser(orgId, userId),
    );
  }

  private extractToken(req: Request): string | null {
    const header = req.headers.authorization;
    if (header && header.toLowerCase().startsWith('bearer ')) {
      return header.slice(7).trim();
    }
    return null;
  }
}
