import { Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import type { JwtPayload } from '../../common/types/auth.types.js';
import type { OrgMembership } from '../orgs/orgs.types.js';

/** The minimum a caller must know about a person to mint them a token. */
export interface TokenSubject {
  id: string;
  email: string;
}

/**
 * Mints the two kinds of access token. See common/types/auth.types.ts for what
 * each one is allowed to do.
 *
 * This lives apart from AuthService for a structural reason, not a stylistic
 * one: minting is needed at the *end* of flows that AuthService knows nothing
 * about — creating an org, accepting an invite — and those services already sit
 * downstream of auth. If they had to inject AuthService (which injects
 * UsersService, MailService, the OTP store…) to get a token, OrgsService →
 * AuthService → … would close into a cycle the moment auth needed to look up an
 * org. A leaf provider with one dependency cannot participate in a cycle, so
 * AuthModule exports this and every wave injects it directly.
 */
@Injectable()
export class TokenService {
  constructor(private readonly jwt: JwtService) {}

  /**
   * An identity token: "this email verified an OTP". Deliberately carries no
   * org, so it cannot read tenant data (repository calls under it throw for
   * want of a scope). Hand it out immediately after OTP verification, when we
   * know who the caller is but not yet where they want to act.
   */
  async issueIdentityToken(user: TokenSubject): Promise<string> {
    const payload: JwtPayload = { typ: 'idn', sub: user.id, email: user.email };
    return this.jwt.signAsync(payload);
  }

  /**
   * An org token: the caller acting inside one tenant, at one role.
   *
   * `tv` is copied from the membership at issue time. A later role change,
   * removal or deactivation bumps `OrgMembership.tokenVersion`, at which point
   * every token minted before that bump fails the guard's comparison — so
   * revocation lands on the next request rather than at token expiry, and only
   * for this org.
   *
   * The membership is passed in rather than looked up here so the caller (which
   * has just read or written it) supplies the authoritative row, and so this
   * class stays free of storage dependencies.
   */
  async issueOrgToken(user: TokenSubject, membership: OrgMembership): Promise<string> {
    const payload: JwtPayload = {
      typ: 'org',
      sub: user.id,
      email: user.email,
      org: membership.orgId,
      role: membership.role,
      tv: membership.tokenVersion,
    };
    return this.jwt.signAsync(payload);
  }
}
