import {
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { createHash, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import { runInOrg } from '../../common/context/org-context.js';
import type { AuthenticatedUser } from '../../common/types/auth.types.js';
import { OtpStore } from '../auth/otp.store.js';
import { TokenService } from '../auth/token.service.js';
import { AppConfigService } from '../config/config.service.js';
import { MailService } from '../mail/mail.service.js';
import { InvitesRepository } from '../orgs/invites.repository.js';
import { MembershipsRepository } from '../orgs/memberships.repository.js';
import { OrgsRepository } from '../orgs/orgs.repository.js';
import { seatLimitMessage, seatUsage } from '../orgs/seats.js';
import {
  deriveMembershipId,
  type Invite,
  type OrgMembership,
  type OrgRole,
} from '../orgs/orgs.types.js';
import { callerIsOrgStaff } from '../teams/org-staff.js';
import { TeamsService } from '../teams/teams.service.js';
import type { Team } from '../teams/teams.types.js';
import { UsersService } from '../users/users.service.js';
import type { User } from '../users/users.types.js';

/**
 * How long an invitation stays redeemable. Long enough to survive a weekend and
 * a holiday, short enough that a link forwarded into a group chat or left in an
 * archived mailbox stops being a way into the tenant.
 */
export const INVITE_TTL_DAYS = 7;

/**
 * 32 bytes = 256 bits of entropy in the token. Guessing one is not a threat
 * model any storage-side defence needs to cover, which is what makes the
 * hash-only storage below sufficient: the database holds a verifier nobody can
 * invert, and the secret it verifies is unguessable.
 */
const INVITE_TOKEN_BYTES = 32;

/** Mirrors AuthService — the accept flow reuses the same OTP semantics. */
const MAX_OTP_ATTEMPTS = 5;

/**
 * `Invite` plus the team the invitee should land in.
 *
 * `teamId` is not on the shared `Invite` type yet (orgs.types.ts is owned by the
 * tenancy wave), so it is carried as a structural extension: the repositories
 * store the document verbatim, so the field round-trips through both the
 * in-memory and the Postgres implementation untouched. See crossFileNotes — this
 * alias should collapse into `Invite` once the field lands there.
 */
export type TeamScopedInvite = Invite & { teamId?: string };

/** One outstanding invitation as an admin sees it. NEVER carries `tokenHash`. */
export interface PendingInviteView {
  id: string;
  email: string;
  role: OrgRole;
  invitedBy: string;
  createdAt: string;
  expiresAt: string;
  teamId?: string;
  revokedAt?: string;
}

export interface CreateInvitesResult {
  /** Invitations created AND mailed. Deliberately carries no token. */
  invited: { id: string; email: string; role: OrgRole; expiresAt: string }[];
  /** Addresses we declined to invite, and why. Not errors — expected outcomes. */
  skipped: { email: string; reason: string }[];
  /** Addresses whose invitation was created but could not be delivered. */
  failed: { email: string; reason: string }[];
}

/** What an anonymous holder of an invite link is allowed to learn about it. */
export interface InvitePreview {
  orgName: string;
  inviterName: string;
  email: string;
  expiresAt: string;
}

/** Phase one of accept: prove you control the mailbox before anything is written. */
export interface AcceptChallengeResult {
  requiresOtp: true;
  expiresInSeconds: number;
}

/** Phase two: the membership exists and this is the token that uses it. */
export interface AcceptedInviteResult {
  requiresOtp: false;
  accessToken: string;
  tokenType: 'Bearer';
  orgId: string;
  role: OrgRole;
  /** Present when the inviter picked a team; the client routes the newcomer there. */
  teamId?: string;
}

export type AcceptInviteResult = AcceptChallengeResult | AcceptedInviteResult;

/**
 * Invitations: creating them, listing them, revoking them, and redeeming them.
 *
 * Two security properties shape almost every line here.
 *
 * 1. THE TOKEN IS NEVER AT REST. `randomBytes(32)` exists in memory for the
 *    duration of one request, goes out in one email, and is thrown away. What is
 *    stored is `sha256(token)`, which cannot be replayed. A database dump — or a
 *    log aggregator, or an admin reading the invites table — therefore yields no
 *    usable invitations. The corollary is that we cannot re-send an invitation:
 *    revoking and re-inviting is the supported path, and that is a feature.
 *
 * 2. A LINK CLICK IS NOT PROOF OF IDENTITY. The link proves someone received the
 *    email; it does not prove they own the mailbox (forwarded mail, a shared
 *    inbox, a compromised mail archive, a corporate scanner that pre-fetches
 *    URLs). So {@link accept} runs the ordinary OTP challenge against the
 *    address the invite names before it creates a membership.
 */
@Injectable()
export class InvitesService {
  private readonly logger = new Logger(InvitesService.name);

  constructor(
    private readonly cfg: AppConfigService,
    private readonly invites: InvitesRepository,
    private readonly memberships: MembershipsRepository,
    private readonly orgs: OrgsRepository,
    private readonly users: UsersService,
    private readonly mail: MailService,
    private readonly otps: OtpStore,
    private readonly tokens: TokenService,
    private readonly teams: TeamsService,
  ) {}

  // ── admin surface (org token, owner/admin) ────────────────────────────────

  /**
   * Invite one or more addresses into the caller's current org.
   *
   * Partial success is the norm, not an error case: a batch pasted from a
   * spreadsheet routinely contains people who are already members. Those are
   * reported in `skipped` so the admin sees what happened, because failing the
   * whole request would force them to diff the list by hand and retry.
   *
   * The seat limit, by contrast, fails the WHOLE request. Filling the remaining
   * seats and silently dropping the rest would leave the admin believing everyone
   * was invited; refusing tells them exactly what to do about it.
   */
  async createInvites(
    actor: AuthenticatedUser,
    input: { emails: string[]; role?: OrgRole; teamId?: string },
  ): Promise<CreateInvitesResult> {
    const { orgId, role: actorRole } = actor;
    // Belt and braces: RolesGuard has already rejected an identity token on this
    // route. Reading `orgId!` instead would make a future routing mistake a
    // cross-tenant write rather than a 403.
    if (!orgId || !actorRole) {
      throw new ForbiddenException(
        'This action requires an organization — switch into one first (POST /api/auth/switch-org).',
      );
    }

    const role: OrgRole = input.role ?? 'member';
    // Privilege escalation guard: an admin who could mint owners could promote
    // themselves via a second account, which would make the owner/admin split
    // decorative. RolesGuard cannot express this — it only knows the caller's
    // role, not the role being handed out.
    if (role === 'owner' && actorRole !== 'owner') {
      throw new ForbiddenException('Only an owner can invite someone as an owner.');
    }

    const org = await this.orgs.findById(orgId);
    if (!org) throw new NotFoundException('Organization not found.');

    // Dedupe while preserving the admin's ordering, so the result reads back in
    // the order they typed. The DTO has already trimmed and lowercased.
    const requested = [...new Set(input.emails)];

    const roster = await this.memberships.listForOrg(orgId);
    const activeEmails = new Set(roster.filter((m) => m.status === 'active').map((m) => m.email));
    const pending = await this.invites.listPendingForOrg(orgId);
    const pendingEmails = new Set(pending.map((i) => i.email));

    const skipped: CreateInvitesResult['skipped'] = [];
    const toCreate: string[] = [];
    for (const email of requested) {
      if (activeEmails.has(email)) {
        skipped.push({ email, reason: 'Already an active member of this organization.' });
      } else if (pendingEmails.has(email)) {
        // No re-send: the previous token is unrecoverable (we only kept its
        // hash), so "invite again" can only mean "issue a second live token for
        // the same person". Revoke first if that is what you want.
        skipped.push({ email, reason: 'Already has a pending invitation.' });
      } else {
        toCreate.push(email);
      }
    }

    // Shared with the roster doors — see `seatUsage`. This used to count active
    // members only, which ignored everyone sitting on the roster unsigned-in
    // and let an org quietly commit past its own limit.
    const usage = seatUsage(roster, pending, org.seatLimit);
    if (toCreate.length > 0 && usage.used + toCreate.length > org.seatLimit) {
      throw new ConflictException(seatLimitMessage(org.name, usage, toCreate.length));
    }

    const invited: CreateInvitesResult['invited'] = [];
    const failed: CreateInvitesResult['failed'] = [];
    for (const email of toCreate) {
      try {
        invited.push(await this.createOne({ org, email, role, teamId: input.teamId, actor }));
      } catch (err) {
        failed.push({ email, reason: err instanceof Error ? err.message : String(err) });
      }
    }

    return { invited, skipped, failed };
  }

  /**
   * Invite by email INTO a team — the Teams page's "Add members" door. An
   * ACTIVE member of this org is simply added to the team; anyone else — a new
   * address, a roster row that never signed in, someone who only exists in
   * another org — gets a real org invitation (email, seat check, OTP-gated
   * accept) carrying the team, and lands on it at acceptance. This replaced a
   * TeamsService path that appended global user ids straight to the team: no
   * membership, no seat check, no email — org-A staff could attach any org-B
   * user by address and the team gained a ghost the roster couldn't resolve.
   */
  async inviteToTeam(
    actor: AuthenticatedUser,
    teamId: string,
    email: string,
  ): Promise<
    | { status: 'added'; team: Team; user: User }
    | { status: 'invited'; email: string; expiresAt: string }
    | { status: 'pending'; email: string; reason: string }
  > {
    const { orgId } = actor;
    if (!orgId) {
      throw new ForbiddenException(
        'This action requires an organization — switch into one first (POST /api/auth/switch-org).',
      );
    }
    // Team-manager authorization lives with the team; a manager is org-role
    // 'member', which is why this door exists beside the admin-only batch one.
    const team = await this.teams.requireManageable(actor.id, teamId, actor.role);
    const normalized = email.trim().toLowerCase();

    const user = await this.users.findByEmail(normalized);
    if (user) {
      if (user.status === 'deactivated') {
        throw new ConflictException(`${normalized} is deactivated — reactivate them first.`);
      }
      // Membership decides, not the global row — the same person can be active
      // in another org and a stranger here.
      const membership = await this.memberships.findByOrgAndUser(orgId, user.id);
      if (membership?.status === 'active') {
        const updated = await this.teams.attachInvitedMember(teamId, user.id);
        if (!updated) throw new NotFoundException(`Team ${teamId} not found`);
        this.logger.log(`${normalized} added to team "${team.name}" by ${actor.id}`);
        return { status: 'added', team: updated, user };
      }
      // A deactivated membership is an admin's closed door — accepting a fresh
      // invitation would re-open it (materializeMembership revives the row), so
      // a team manager must not be able to trigger that; org staff still can.
      if (membership?.status === 'deactivated' && !callerIsOrgStaff(actor.role)) {
        throw new ForbiddenException(
          `${normalized} was removed from this organization — ask an admin to re-invite them.`,
        );
      }
    }

    const result = await this.createInvites(actor, { emails: [normalized], teamId });
    if (result.invited.length > 0) {
      return { status: 'invited', email: normalized, expiresAt: result.invited[0].expiresAt };
    }
    if (result.skipped.length > 0) {
      return { status: 'pending', email: normalized, reason: result.skipped[0].reason };
    }
    // `failed` means the invite row was created and revoked because the email
    // could not be delivered — a retryable provider condition, not a conflict.
    throw new ServiceUnavailableException(
      result.failed[0]?.reason ?? 'Invitation could not be sent.',
    );
  }

  /** Outstanding invitations for the roster page. Projected — no `tokenHash` leaves here. */
  async listPending(orgId: string): Promise<PendingInviteView[]> {
    const rows = await this.invites.listPendingForOrg(orgId);
    return rows.map((row) => this.toView(row));
  }

  /**
   * Revoke a pending invitation.
   *
   * `revokedAt` rather than a delete: the row is the audit trail for "who was
   * invited and by whom", and the redemption path needs to be able to tell
   * "revoked" from "never existed" internally even though it reports both to the
   * outside world identically.
   */
  async revoke(orgId: string, inviteId: string): Promise<PendingInviteView> {
    const existing = await this.invites.findById(inviteId);
    // The Postgres repository already confines `findById` to the caller's scope;
    // the explicit orgId comparison keeps the in-memory implementation (and any
    // future unscoped one) equally safe, and costs one branch.
    if (!existing || existing.orgId !== orgId) {
      throw new NotFoundException('Invitation not found.');
    }
    if (existing.acceptedAt) {
      throw new ConflictException(
        'That invitation has already been accepted — remove the member instead.',
      );
    }
    // Idempotent: revoking twice is not an error, it is the same outcome.
    if (existing.revokedAt) return this.toView(existing);

    const updated = await this.invites.update(inviteId, { revokedAt: new Date().toISOString() });
    if (!updated) throw new NotFoundException('Invitation not found.');
    this.logger.log(`Invite ${inviteId} for ${updated.email} revoked in org ${orgId}`);
    return this.toView(updated);
  }

  // ── public surface (no token — the invite link is the credential) ──────────

  /**
   * What the invite landing page shows before anyone commits to anything.
   *
   * Strictly read-only: no OTP is sent, no row is written, nothing is consumed.
   * A page that had side effects would mean every link preview crawler, mail
   * scanner and chat-app unfurler that touches the URL would spend the
   * invitation on the recipient's behalf.
   */
  async preview(token: string): Promise<InvitePreview> {
    const invite = await this.requireRedeemable(token);

    // ORG is a global doc type, so this needs no tenant scope — which is exactly
    // what makes it readable from an unauthenticated request.
    const org = await this.orgs.findById(invite.orgId);
    // An invite pointing at a missing org is corrupt data, and the caller must
    // not be able to tell that apart from a bad token.
    if (!org) throw this.genericInviteNotFound();

    // The inviter's GLOBAL user record, not their per-org membership: the
    // membership would carry a nicer per-org display name, but reading it means
    // entering the tenant's scope on an unauthenticated route for a cosmetic
    // field. Not a trade worth making.
    const inviter = await this.users.findByIdOrNull(invite.invitedBy);

    return {
      orgName: org.name,
      inviterName: inviter?.name?.trim() || inviter?.email || 'A teammate',
      email: invite.email,
      expiresAt: invite.expiresAt,
    };
  }

  /**
   * Redeem an invitation. Two phases against one route — see AcceptInviteDto.
   *
   * Phase 1 (no `otp`): mail a one-time code to the address the INVITE names,
   * never to an address supplied by the caller. That is what makes the challenge
   * meaningful: a token holder who does not own the mailbox has nowhere to read
   * the code from.
   *
   * Phase 2 (`otp` supplied): create or reactivate the membership, burn the
   * invitation, and mint the org token.
   */
  async accept(token: string, otp?: string): Promise<AcceptInviteResult> {
    const invite = await this.requireRedeemable(token);

    if (!otp) {
      return { requiresOtp: true, expiresInSeconds: await this.issueOtp(invite.email) };
    }

    await this.consumeOtp(invite.email, otp);

    // Identity is global, so it is established outside any tenant scope. The
    // deterministic id (deriveUserId) means an invitee who already has an
    // account keeps it — accepting an invite never forks a second identity.
    const existingUser = await this.users.ensureUser(invite.email);
    // A platform-level ban outranks any org's invitation. Checked after the OTP
    // is consumed, exactly as in AuthService.verifyOtp: telling an anonymous
    // caller "that account is banned" before they prove they own it is an
    // account-status oracle.
    if (existingUser.status === 'deactivated') {
      throw new UnauthorizedException('Your account has been deactivated. Contact an admin.');
    }
    const user = await this.users.markActive(existingUser.id);

    // ORG_MEMBER and INVITE are both tenant-scoped, and this request has NO
    // ambient scope — it arrived @Public(), so OrgScopeInterceptor established
    // nothing. Without this wrapper every write below throws (see
    // common/context/org-context.ts), which is the fail-closed behaviour working
    // as intended rather than something to route around.
    //
    // `role: 'member'` is hardcoded, NOT `invite.role`: the scope must not be
    // the thing that confers the privilege it is in the middle of granting.
    // Nothing in the repository layer reads the scope's role, so this is
    // least-privilege insurance, and it matches JwtAuthGuard.loadMembership.
    const membership = await runInOrg(
      { orgId: invite.orgId, userId: user.id, role: 'member' },
      async () => {
        const created = await this.materializeMembership(invite, user.id);
        // The team an admin picked when inviting. This used to be stored on the
        // invitation and then only echoed back in the response, so everyone
        // invited into a team landed with no team at all.
        if (invite.teamId) {
          const attached = await this.teams.attachInvitedMember(invite.teamId, user.id);
          if (!attached) {
            this.logger.warn(
              `Invitation named team ${invite.teamId}, which no longer exists — ${invite.email} joined with no team`,
            );
          }
        }
        return created;
      },
    );

    return {
      requiresOtp: false,
      // Minted from the row we JUST wrote, so `tv` matches storage. Reusing a
      // membership read before the write would carry a stale tokenVersion and
      // the very first request under this token would 401.
      accessToken: await this.tokens.issueOrgToken({ id: user.id, email: user.email }, membership),
      tokenType: 'Bearer',
      orgId: membership.orgId,
      role: membership.role,
      ...(invite.teamId ? { teamId: invite.teamId } : {}),
    };
  }

  // ── internals ─────────────────────────────────────────────────────────────

  /**
   * Create + mail exactly one invitation.
   *
   * Ordering is store-then-send, and it has to be: we cannot mail a token we
   * have not committed the hash of. That makes the send the fallible half, so a
   * delivery failure revokes the row it just wrote — an invitation nobody
   * received is worse than no invitation, because it occupies a seat and blocks
   * the retry (`Already has a pending invitation`) that would fix it.
   */
  private async createOne(args: {
    org: { id: string; name: string };
    email: string;
    role: OrgRole;
    teamId?: string;
    actor: AuthenticatedUser;
  }): Promise<{ id: string; email: string; role: OrgRole; expiresAt: string }> {
    const { org, email, role, teamId, actor } = args;

    // The raw token lives in this local for the length of this function and is
    // never assigned to a field, returned, or logged. Everything downstream sees
    // either its hash (storage) or its URL (the email).
    const token = randomBytes(INVITE_TOKEN_BYTES).toString('base64url');
    const now = new Date();
    const invite: TeamScopedInvite = {
      id: randomUUID(),
      orgId: org.id,
      email,
      role,
      tokenHash: this.sha256(token),
      invitedBy: actor.id,
      createdAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + INVITE_TTL_DAYS * 86_400_000).toISOString(),
      ...(teamId ? { teamId } : {}),
    };

    const stored = await this.invites.create(invite);

    try {
      await this.mail.sendInvite({
        to: email,
        orgName: org.name,
        inviterName: await this.describeActor(actor),
        acceptUrl: `${this.frontendOrigin()}/invite/${token}`,
        expiresInDays: INVITE_TTL_DAYS,
      });
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      try {
        await this.invites.update(stored.id, { revokedAt: new Date().toISOString() });
      } catch (cleanupErr) {
        // Best effort. The invitation expires on its own and the caller is being
        // told about the real failure either way, so a failed cleanup is logged
        // rather than allowed to mask it.
        this.logger.error(
          `Failed to revoke the undeliverable invite ${stored.id}: ${(cleanupErr as Error).message}`,
        );
      }
      this.logger.error(`Invite delivery failed for ${email} in org ${org.id}: ${reason}`);
      throw new ServiceUnavailableException(
        `Could not email the invitation (${reason}). The invitation was discarded, so you can retry.`,
      );
    }

    // Note what is absent: no token, no hash. An invite id and an address are
    // all an operator needs to correlate this with a support ticket.
    this.logger.log(`Invite ${stored.id} created for ${email} as ${role} in org ${org.id}`);
    return { id: stored.id, email, role, expiresAt: stored.expiresAt };
  }

  /**
   * Resolve a raw token to a redeemable invitation, or throw the one generic
   * 404 this class ever produces for a bad link.
   *
   * "No such token", "already accepted", "revoked" and "expired" all answer
   * identically and deliberately. Distinguishing them would confirm to an
   * anonymous caller that a particular token existed — and, since the preview
   * response names the org, would turn this route into a probe for which
   * organizations exist on the install.
   */
  private async requireRedeemable(token: string): Promise<TeamScopedInvite> {
    // Tenant-scoped rows read pre-auth: the org is the ANSWER, so it cannot also
    // be the input. InvitesRepository owns that sanctioned cross-org read (see
    // invites.repository.postgres.ts); we do not open a new one here.
    const invite = (await this.invites.findByTokenHash(
      this.sha256(token),
    )) as TeamScopedInvite | null;
    if (
      !invite ||
      invite.acceptedAt ||
      invite.revokedAt ||
      invite.expiresAt <= new Date().toISOString()
    ) {
      throw this.genericInviteNotFound();
    }
    return invite;
  }

  private genericInviteNotFound(): NotFoundException {
    return new NotFoundException(
      'This invitation link is not valid — it may have expired, been revoked, or already been used.',
    );
  }

  /**
   * Create the membership (or revive an existing row) and burn the invitation.
   *
   * MUST run inside `runInOrg(invite.orgId, …)` — every call below touches a
   * tenant-scoped doc type.
   */
  private async materializeMembership(
    invite: TeamScopedInvite,
    userId: string,
  ): Promise<OrgMembership> {
    const now = new Date().toISOString();
    const existing = await this.memberships.findByOrgAndUser(invite.orgId, userId);

    // Re-check the seat limit at redemption, not just at invitation: seats can
    // fill between the two (other acceptances, a plan downgrade), and the
    // invitation is not a reservation. Skipped when the row is already active,
    // because re-accepting consumes no new seat.
    if (existing?.status !== 'active') {
      const org = await this.orgs.findById(invite.orgId);
      const seats = await this.memberships.countActiveForOrg(invite.orgId);
      if (org && seats >= org.seatLimit) {
        throw new ConflictException(
          `${org.name} has no seats left (${seats} of ${org.seatLimit} in use). ` +
            'Ask an owner or admin to free a seat, then open your invitation link again.',
        );
      }
    }

    const membership = existing
      ? await this.memberships.update(existing.id, {
          role: invite.role,
          status: 'active',
          // EVERY membership change bumps the version — that is the entire
          // revocation mechanism (see orgs.types.ts). It matters here even on a
          // reactivation: any token minted while the row was `deactivated` must
          // die the moment the row changes, rather than becoming valid again.
          tokenVersion: existing.tokenVersion + 1,
          deactivatedAt: undefined,
        })
      : await this.memberships.create({
          id: deriveMembershipId(invite.orgId, userId),
          orgId: invite.orgId,
          userId,
          email: invite.email,
          role: invite.role,
          status: 'active',
          joinedAt: now,
          tokenVersion: 1,
        });

    if (!membership) {
      // `update` only returns null when the row vanished between the read and
      // the write — a concurrent removal. Fail rather than mint a token for a
      // membership we cannot point at.
      throw new ConflictException('Your membership changed while you were joining — try again.');
    }

    // Burn the invitation LAST, and only once the membership exists: if this
    // ordering were reversed, a failure in the membership write would leave the
    // invitee holding a spent link and no way in.
    await this.invites.update(invite.id, { acceptedAt: now });

    this.logger.log(
      `Invite ${invite.id} accepted: ${invite.email} joined org ${invite.orgId} as ${invite.role}`,
    );
    return membership;
  }

  /**
   * Generate, store and mail a one-time code for the invite's address.
   *
   * Same store-then-send-then-roll-back shape as AuthService.issueOtp, for the
   * same reason: a code that was committed but never delivered is worse than no
   * code, because the user can neither use it nor replace it until it expires.
   */
  private async issueOtp(email: string): Promise<number> {
    const ttl = this.cfg.auth.otpTtlSeconds;
    const otp = randomInt(0, 10 ** this.cfg.auth.otpLength)
      .toString()
      .padStart(this.cfg.auth.otpLength, '0');
    await this.otps.set(email, this.sha256(otp), ttl);

    try {
      await this.mail.sendOtp({ to: email, otp, expiresInSeconds: ttl });
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      try {
        await this.otps.delete(email);
      } catch (cleanupErr) {
        this.logger.error(
          `Failed to discard the unsent invite OTP for ${email}: ${(cleanupErr as Error).message}`,
        );
      }
      this.logger.error(`Invite OTP delivery failed for ${email}: ${reason}`);
      throw new ServiceUnavailableException(
        `Could not send your one-time code — the email provider rejected the send (${reason}). ` +
          'No code was kept, so please try again.',
      );
    }

    return ttl;
  }

  /**
   * Verify and burn the one-time code. Lifted from AuthService.verifyOtp
   * deliberately rather than shared through it: importing AuthService here would
   * drag the whole sign-in graph into this module (and back, once auth needs to
   * read an invite), which is precisely the cycle TokenService exists to avoid.
   */
  private async consumeOtp(email: string, otp: string): Promise<void> {
    const rec = await this.otps.get(email);
    if (!rec) throw new UnauthorizedException('OTP expired or never issued');

    // Counted BEFORE the comparison, so a wrong guess costs an attempt whether
    // or not the code happens to be close.
    const attempts = await this.otps.incrementAttempts(email);
    if (attempts > MAX_OTP_ATTEMPTS) {
      await this.otps.delete(email);
      throw new UnauthorizedException('Too many attempts — request a new OTP');
    }

    if (!this.constantTimeMatch(this.sha256(otp), rec.hash)) {
      throw new UnauthorizedException('Invalid OTP');
    }
    await this.otps.delete(email);
  }

  /** How the invitee sees the sender. Falls back through name → email → generic. */
  private async describeActor(actor: AuthenticatedUser): Promise<string> {
    const user = await this.users.findByIdOrNull(actor.id);
    return user?.name?.trim() || actor.email || 'A teammate';
  }

  /**
   * Where the invite link points.
   *
   * There is no top-level `frontendOrigin` in the config schema yet — the value
   * exists three times, once per OAuth integration, because each of them needed
   * it first. They all hold the same web origin in every real deployment, so we
   * read them in order and fall back to the first CORS origin (which production
   * refuses to boot without). See crossFileNotes: this wants to become one
   * `app.frontendOrigin` field.
   *
   * Failing loudly beats emitting `/invite/<token>`: a relative link in an email
   * is a dead link, and the invitation it carried is unrecoverable because the
   * token is not stored anywhere we could re-send it from.
   */
  private frontendOrigin(): string {
    const candidate =
      this.cfg.google.frontendOrigin ||
      this.cfg.jira.frontendOrigin ||
      this.cfg.bitbucket.frontendOrigin ||
      this.cfg.corsOrigins[0] ||
      '';
    const origin = candidate.trim().replace(/\/+$/, '');
    if (!origin) {
      throw new ServiceUnavailableException(
        'Cannot build an invitation link: no web origin is configured. Set SERVER_CORS_ORIGINS ' +
          '(or GOOGLE_FRONTEND_ORIGIN) to the origin the Ropeteam UI is served from.',
      );
    }
    return origin;
  }

  /** The admin-facing projection. `tokenHash` is dropped by construction, not by omission. */
  private toView(invite: Invite): PendingInviteView {
    const row = invite as TeamScopedInvite;
    return {
      id: row.id,
      email: row.email,
      role: row.role,
      invitedBy: row.invitedBy,
      createdAt: row.createdAt,
      expiresAt: row.expiresAt,
      ...(row.teamId ? { teamId: row.teamId } : {}),
      ...(row.revokedAt ? { revokedAt: row.revokedAt } : {}),
    };
  }

  private sha256(value: string): string {
    return createHash('sha256').update(value).digest('hex');
  }

  /**
   * Constant-time comparison of two sha256 hex digests. The length check is
   * defensive — they are always 64 chars — because `timingSafeEqual` throws
   * rather than returning false when the buffers differ in size.
   */
  private constantTimeMatch(a: string, b: string): boolean {
    if (a.length !== b.length) return false;
    return timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
  }
}
