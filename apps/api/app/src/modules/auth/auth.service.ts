import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  ServiceUnavailableException,
  UnauthorizedException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { createHash, randomInt, timingSafeEqual } from 'node:crypto';
import { runInOrg } from '../../common/context/org-context.js';
import { AppConfigService } from '../config/config.service.js';
import { MailService } from '../mail/mail.service.js';
import { MailSuppressionStore } from '../mail/suppression.store.js';
import { MembershipsRepository } from '../orgs/memberships.repository.js';
import { OrgsRepository } from '../orgs/orgs.repository.js';
import type { OrgMembership, OrgRole } from '../orgs/orgs.types.js';
import { UsersService } from '../users/users.service.js';
import type { User } from '../users/users.types.js';
import { OtpStore } from './otp.store.js';
import { TokenService } from './token.service.js';

const MAX_OTP_ATTEMPTS = 5;

/** Cloudflare's server-side Turnstile validation endpoint. */
const TURNSTILE_VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

/** How long we wait on Cloudflare before failing the captcha check. */
const TURNSTILE_TIMEOUT_MS = 5_000;

/** One row of the post-login org picker. */
export interface MembershipSummary {
  orgId: string;
  slug: string;
  name: string;
  role: OrgRole;
}

export interface VerifyOtpResult {
  /** An IDENTITY token — see common/types/auth.types.ts. Not usable on tenant data. */
  accessToken: string;
  tokenType: 'Bearer';
  user: User;
  /**
   * Every org this person can enter right now. The client routes on its length:
   * 0 → create an org, 1 → switch straight in, >1 → show the picker.
   */
  memberships: MembershipSummary[];
}

export interface SwitchOrgResult {
  /** An ORG token for `orgId`. */
  accessToken: string;
  tokenType: 'Bearer';
  orgId: string;
  role: OrgRole;
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly cfg: AppConfigService,
    private readonly users: UsersService,
    private readonly mail: MailService,
    private readonly otps: OtpStore,
    private readonly tokens: TokenService,
    private readonly memberships: MembershipsRepository,
    private readonly orgs: OrgsRepository,
    private readonly suppressions: MailSuppressionStore,
  ) {}

  /**
   * Step 1 — signup. Verifies the captcha when the install demands one (public
   * signup + Turnstile configured), validates the email domain against the
   * install-wide gate, creates a pending user record if new, and dispatches an
   * OTP. Idempotent for repeated signups with the same email (new OTP
   * overwrites the previous one).
   */
  async signup(
    email: string,
    captchaToken?: string,
  ): Promise<{ message: string; expiresInSeconds: number }> {
    await this.verifyCaptcha(captchaToken);
    this.assertDomainAllowed(email);
    await this.users.ensureUser(email);
    return this.issueOtp(email);
  }

  /**
   * Step 2 (resend) — request a fresh OTP for an existing account. We do NOT
   * reveal whether the email exists, to avoid leaking account enumeration.
   */
  async requestOtp(email: string): Promise<{ message: string; expiresInSeconds: number }> {
    this.assertDomainAllowed(email);
    const user = await this.users.findByEmail(email);
    if (!user) {
      // Same response as the happy path — don't leak which emails are registered.
      return {
        message: 'If an account exists, an OTP has been sent.',
        expiresInSeconds: this.cfg.auth.otpTtlSeconds,
      };
    }
    return this.issueOtp(email);
  }

  /**
   * Step 3 — verify the OTP and hand back an IDENTITY token.
   *
   * Deliberately NOT an org token. At this point we know who signed in but not
   * where they want to act, and one person can belong to several orgs — so the
   * only honest thing to issue is proof of identity plus the list of orgs to
   * choose from. The client then calls /api/auth/switch-org (or creates an org,
   * or accepts an invite), each of which mints the org token.
   *
   * The upside is not just modelling: an identity token cannot read tenant data
   * at all (no org in scope ⇒ every repository call throws), so the window
   * between "signed in" and "chose an org" carries no tenant authority.
   */
  async verifyOtp(email: string, otp: string): Promise<VerifyOtpResult> {
    const rec = await this.otps.get(email);
    if (!rec) throw new UnauthorizedException('OTP expired or never issued');

    const attempts = await this.otps.incrementAttempts(email);
    if (attempts > MAX_OTP_ATTEMPTS) {
      await this.otps.delete(email);
      throw new UnauthorizedException('Too many attempts — request a new OTP');
    }

    if (!this.constantTimeMatch(this.hash(otp), rec.hash)) {
      throw new UnauthorizedException('Invalid OTP');
    }

    await this.otps.delete(email);
    const user = await this.users.findByEmail(email);
    if (!user) throw new UnauthorizedException('Account not found');
    // A deactivated user must not be able to log themselves back in — only an
    // admin can reactivate them. Refuse here (the OTP is already consumed).
    if (user.status === 'deactivated') {
      throw new UnauthorizedException('Your account has been deactivated. Contact an admin.');
    }
    const active = await this.users.markActive(user.id);
    await this.activateImportedMemberships(active.id);

    return {
      accessToken: await this.tokens.issueIdentityToken(active),
      tokenType: 'Bearer',
      user: active,
      memberships: await this.listEnterableOrgs(active.id),
    };
  }

  /**
   * Roster-imported members are stored as `invited` — the admin vouched for the
   * membership, but nobody had proven they control the email. A verified OTP is
   * that proof, so the membership activates here and sign-in lands them in the
   * org instead of the create-org screen. Safe because an `invited` membership
   * ROW only ever comes from an admin-driven import: the emailed-invite flow
   * keeps its claim in a separate invite record and creates the membership as
   * `active` at accept, after checking its own token.
   */
  private async activateImportedMemberships(userId: string): Promise<void> {
    const rows = await this.memberships.listForUser(userId);
    for (const m of rows) {
      if (m.status !== 'invited') continue;
      await runInOrg({ orgId: m.orgId, userId, role: 'member' }, () =>
        this.memberships.update(m.id, { status: 'active' }),
      );
      this.logger.log(`Activated imported membership for ${userId} in org ${m.orgId}`);
    }
  }

  /**
   * Exchange an identity token (or an org token for a different org) for an ORG
   * token — the org switcher, and the last step of every sign-in.
   *
   * Authorization is re-derived from storage, never from the presented token:
   * the caller's identity is all we take from it. Somebody holding a valid
   * token for org A therefore gains nothing towards org B beyond what their own
   * membership rows already grant.
   */
  async switchOrg(user: { id: string; email: string }, orgId: string): Promise<SwitchOrgResult> {
    const membership = await this.loadMembership(orgId, user.id);

    // "Not a member" and "removed from this org" answer identically on purpose:
    // distinguishing them would turn this endpoint into an oracle for which
    // orgs any given account belongs to.
    if (!membership || membership.status === 'deactivated') {
      throw new ForbiddenException('You do not have access to that organization.');
    }
    // `invited` means an invitation exists that has never been redeemed. The
    // redemption path (which also enforces the seat limit) owns that
    // transition; letting a switch quietly perform it would bypass the check.
    if (membership.status !== 'active') {
      throw new ForbiddenException(
        'Your invitation to that organization has not been accepted yet.',
      );
    }

    return {
      accessToken: await this.tokens.issueOrgToken(user, membership),
      tokenType: 'Bearer',
      orgId: membership.orgId,
      role: membership.role,
    };
  }

  /**
   * The orgs this person can enter, decorated with the org's public name/slug.
   *
   * Only `active` memberships appear: `invited` rows were already activated at
   * verify-otp (see activateImportedMemberships) and a `deactivated`
   * one is a closed door. Listing either would offer the client a destination
   * that {@link switchOrg} then refuses.
   */
  private async listEnterableOrgs(userId: string): Promise<MembershipSummary[]> {
    // `listForUser` is the deliberate cross-tenant read (see
    // memberships.repository.postgres.ts): it is restricted to this one user's
    // own membership rows, and it necessarily runs before any org is chosen.
    const rows = await this.memberships.listForUser(userId);
    const summaries: MembershipSummary[] = [];
    for (const m of rows) {
      if (m.status !== 'active') continue;
      // ORG is a global doc type, so this needs no tenant scope — which is what
      // makes it callable from an unauthenticated (@Public) request at all.
      const org = await this.orgs.findById(m.orgId);
      // Defensive: a membership pointing at a deleted org is data corruption,
      // not something to surface as a broken row in the picker.
      if (!org) {
        this.logger.warn(`Membership ${m.id} references missing org ${m.orgId} — skipping`);
        continue;
      }
      summaries.push({ orgId: org.id, slug: org.slug, name: org.name, role: m.role });
    }
    return summaries;
  }

  /**
   * Point-read one membership from inside the org it belongs to.
   *
   * Same shape, and the same justification, as JwtAuthGuard.loadMembership:
   * ORG_MEMBER is tenant-scoped, this call happens before the request has a
   * scope, and the scope we enter buys access to exactly one row — the caller's
   * own membership of the org they just named. `role: 'member'` is hardcoded so
   * entering the scope cannot confer the privilege it is about to look up.
   */
  private loadMembership(orgId: string, userId: string): Promise<OrgMembership | null> {
    return runInOrg({ orgId, userId, role: 'member' }, () =>
      this.memberships.findByOrgAndUser(orgId, userId),
    );
  }

  /**
   * Generate, store and send a one-time code.
   *
   * The store-then-send ordering is not negotiable (we cannot mail a code we
   * have not committed), which makes the send the dangerous half: it talks to a
   * third party and can fail. Previously it was awaited bare, so a provider
   * outage surfaced as an opaque 500 *and* left a valid, undeliverable code
   * sitting in the store — the user then had to wait out its TTL, because a
   * retry would overwrite a code they never saw with another code they never
   * saw. Undoing the write turns a confusing dead end into an honest "try
   * again".
   */
  private async issueOtp(email: string): Promise<{ message: string; expiresInSeconds: number }> {
    // Suppression first, before anything is stored or sent. Once the provider
    // has told us this mailbox bounces (or its owner complained), every further
    // send "succeeds" in our logs and delivers nothing — so the honest answer
    // is a refusal the user can act on, not another code into the void.
    const suppressed = await this.suppressions.get(email);
    if (suppressed) {
      this.logger.warn(
        `Refusing OTP for ${email}: suppressed since ${suppressed.at} ` +
          `(${suppressed.eventType}: ${suppressed.reason})`,
      );
      throw new UnprocessableEntityException("This address can't receive email — contact support.");
    }

    const otp = this.generateOtp(this.cfg.auth.otpLength);
    const ttl = this.cfg.auth.otpTtlSeconds;
    await this.otps.set(email, this.hash(otp), ttl);

    try {
      await this.mail.sendOtp({ to: email, otp, expiresInSeconds: ttl });
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      try {
        await this.otps.delete(email);
      } catch (cleanupErr) {
        // Best effort. The code still expires on its own, and the 503 below is
        // the thing the caller needs either way — so a failed cleanup is logged
        // and swallowed rather than masking the real error with a second one.
        this.logger.error(
          `Failed to discard the unsent OTP for ${email}: ${(cleanupErr as Error).message}`,
        );
      }
      this.logger.error(`OTP delivery failed for ${email}: ${reason}`);
      // 503, not 500: nothing is wrong with the request, a dependency is down,
      // and retrying is the correct client behaviour.
      throw new ServiceUnavailableException(
        `Could not send your one-time code — the email provider rejected the send (${reason}). ` +
          'No code was kept, so please try again.',
      );
    }

    return { message: 'OTP sent', expiresInSeconds: ttl };
  }

  /**
   * The install-wide gate on account creation.
   *
   * Per-org auto-join (`Org.autoJoinDomains`) is a separate, finer decision made
   * when somebody joins a tenant; this is only "may this address hold an account
   * here at all". An empty allowlist still means closed — unless the operator
   * has explicitly said this install takes public signups
   * (`auth.openSignup`), which is exactly the multi-tenant case where there is
   * no list to write. See config.schema.ts.
   */
  private assertDomainAllowed(email: string): void {
    const domain = email.split('@')[1]?.trim().toLowerCase();
    if (!domain) throw new BadRequestException('Invalid email');

    const allowed = this.cfg.auth.allowedEmailDomains
      .map((d) => d.trim().toLowerCase())
      .filter(Boolean);

    if (allowed.length === 0) {
      if (this.cfg.auth.openSignup) return;
      throw new ForbiddenException('No email domains are currently whitelisted');
    }
    if (!allowed.includes(domain)) {
      throw new ForbiddenException(`Email domain "${domain}" is not whitelisted`);
    }
  }

  /**
   * The signup captcha gate — Cloudflare Turnstile, and deliberately inert
   * unless BOTH switches are on: a Turnstile secret is configured AND the
   * install takes public signups. A domain-allowlisted install already has a
   * stronger gate than any captcha, and an unconfigured one must behave
   * exactly as it did before this method existed.
   *
   * Any verification failure — missing token, Cloudflare says no, Cloudflare
   * unreachable — is a 400: the request as presented cannot be accepted, and
   * retrying with a fresh token is the correct client behaviour.
   */
  private async verifyCaptcha(captchaToken: string | undefined): Promise<void> {
    const secret = this.cfg.turnstileSecret;
    if (!secret || !this.cfg.auth.openSignup) return;

    if (!captchaToken) {
      throw new BadRequestException('Captcha required — retry signup with a captchaToken.');
    }

    let success = false;
    try {
      const res = await fetch(TURNSTILE_VERIFY_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ secret, response: captchaToken }).toString(),
        signal: AbortSignal.timeout(TURNSTILE_TIMEOUT_MS),
      });
      const body = (await res.json()) as { success?: boolean; 'error-codes'?: string[] };
      success = res.ok && body.success === true;
      if (!success) {
        this.logger.warn(
          `Turnstile rejected a signup captcha (status ${res.status}, ` +
            `errors: ${(body['error-codes'] ?? []).join(', ') || 'none'})`,
        );
      }
    } catch (err) {
      // Treated as a failed check, not a 5xx: the token may well be fine, but
      // an unverifiable captcha must not wave the request through.
      const reason = err instanceof Error ? err.message : String(err);
      this.logger.error(`Turnstile verification errored: ${reason}`);
    }

    if (!success) {
      throw new BadRequestException('Captcha verification failed — please try again.');
    }
  }

  private generateOtp(length: number): string {
    const max = 10 ** length;
    return randomInt(0, max).toString().padStart(length, '0');
  }

  private hash(otp: string): string {
    return createHash('sha256').update(otp).digest('hex');
  }

  /**
   * Constant-time string comparison. SHA-256 hex is always 64 chars, but we
   * defensively short-circuit on length mismatch since `timingSafeEqual`
   * throws when the buffers differ in size.
   */
  private constantTimeMatch(a: string, b: string): boolean {
    if (a.length !== b.length) return false;
    return timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
  }
}
