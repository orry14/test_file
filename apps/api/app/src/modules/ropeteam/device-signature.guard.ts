import {
  ConflictException,
  Injectable,
  Logger,
  Optional,
  type CanActivate,
  type ExecutionContext,
  UnauthorizedException,
  UnprocessableEntityException,
} from '@nestjs/common';
import type { Request } from 'express';
import { runInOrg } from '../../common/context/org-context.js';
import type { AuthenticatedUser } from '../../common/types/auth.types.js';
import { MembershipsRepository } from '../orgs/memberships.repository.js';
import type { OrgMembership, OrgRole } from '../orgs/orgs.types.js';
import { UsersService } from '../users/users.service.js';
import { computeContentHash, signedMessage, verifyRopeSignature } from './ropeteam-crypto.util.js';
import { RopeteamRepository } from './ropeteam.repository.js';
import { recordSeqConflict } from './collab-metrics.js';
import {
  MAX_ISSUED_AT_SKEW_MS,
  SYNC_PROTOCOL_VERSION,
  type RopeDevice,
  type RopeEvent,
} from './ropeteam.types.js';

export interface RopeSyncContext {
  device: RopeDevice;
  /**
   * The tenant this request acts in — taken from the SERVER-SIDE device record,
   * never from the payload. Handlers that need to re-enter the scope outside the
   * request (timers, fan-out) should use this rather than re-deriving it.
   */
  orgId: string;
  /** The member's role IN `orgId` (OrgMembership.role), not the legacy User.role. */
  role: OrgRole;
  /** Set when this exact (memberId, deviceId, seq) was already accepted — retry, not a fresh event. */
  duplicateOf?: RopeEvent;
}

/** One device row that could be the signer, paired with the tenant it lives in. */
interface DeviceCandidate {
  device: RopeDevice;
  orgId: string;
  membership: OrgMembership;
}

/**
 * Verifies a Rope Team sync envelope's `X-Rope-Signature` header per
 * SYNC-PROTOCOL.md §4. Applies to `/sync` and `/keys/rotate` only — NOT
 * `/enroll` (the one-time token is the bootstrap credential there, no key
 * exists yet) and NOT `/admin/revoke` (that's a JWT-authenticated admin
 * action, not device-signed).
 *
 * ── TENANCY ────────────────────────────────────────────────────────────────
 * This guard is the tenant entry point for every device-signed route. Nothing
 * else can be: `OrgScopeInterceptor` reads `req.user`, and a desktop request
 * carries no JWT — so before this change every /sync, /my-checkins, /call-session
 * … ran with NO ambient scope while reading and writing tenant-scoped documents
 * (ROPE_DEVICE, ROPE_SEQ, ROPE_EVENT, ROPE_SNAPSHOT, CHECKIN).
 *
 * It resolves the tenant and then hands it to the existing interceptor by
 * setting `req.user`, rather than wrapping the handler itself. One
 * scope-establishing mechanism is easier to reason about than two, and it means
 * a device-signed request and a browser request reach the repository layer
 * through exactly the same path.
 */
@Injectable()
export class DeviceSignatureGuard implements CanActivate {
  private readonly logger = new Logger(DeviceSignatureGuard.name);

  constructor(
    private readonly repo: RopeteamRepository,
    // NOT optional, for the same reason JwtAuthGuard's copy isn't: this is what
    // tells us which tenant the caller belongs to. Without it the guard would
    // have to either reject everything or fall back to an unscoped read, and an
    // unscoped read is the bug this whole guard exists to close. A missing
    // provider must fail at boot, not degrade silently at runtime.
    private readonly memberships: MembershipsRepository,
    // Optional so narrow test modules can wire the guard without the whole
    // users graph — same reasoning as JwtAuthGuard's own optional injection.
    // In the real app this is always present.
    @Optional() private readonly users?: UsersService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx
      .switchToHttp()
      .getRequest<Request & { ropeSync?: RopeSyncContext; user?: AuthenticatedUser }>();
    const body = req.body as {
      memberId?: unknown;
      deviceId?: unknown;
      seq?: unknown;
      issuedAt?: unknown;
      body?: unknown;
      contentHash?: unknown;
      protocol?: unknown;
    };

    const { memberId, deviceId, seq, issuedAt, contentHash } = body;
    if (
      typeof memberId !== 'string' ||
      typeof deviceId !== 'string' ||
      typeof seq !== 'number' ||
      typeof issuedAt !== 'string' ||
      typeof contentHash !== 'string' ||
      typeof body.body !== 'object' ||
      body.body === null
    ) {
      throw new UnprocessableEntityException('Malformed sync envelope');
    }

    const signatureHeader = req.headers['x-rope-signature'];
    if (typeof signatureHeader !== 'string') {
      throw new UnauthorizedException('Missing X-Rope-Signature header');
    }

    const candidates = await this.candidateDevices(memberId, deviceId);
    if (candidates.length === 0) {
      throw new UnauthorizedException('Unknown or revoked device');
    }

    // contentHash must match what the client actually sent as `body` — guards
    // against a valid signature over a hash that doesn't describe this payload.
    const expectedHash = computeContentHash(body.body);
    if (expectedHash !== contentHash) {
      throw new UnprocessableEntityException('contentHash does not match body');
    }

    // The signature is checked once per candidate tenant, each time against
    // THAT tenant's id. This is what makes the org part of the credential
    // rather than part of the request: whichever org the device actually signed
    // for is the one that verifies, and an envelope signed for org A cannot be
    // replayed into org B even by a member of both.
    const matched = candidates.find((c) =>
      verifyRopeSignature(
        signedMessage({ memberId, orgId: c.orgId, seq, issuedAt, contentHash }),
        signatureHeader,
        c.device.publicKeyBase64,
      ),
    );
    if (!matched) {
      // `protocol` is unsigned and therefore untrusted — it never selects a
      // verification path (that would be a downgrade attack: omit the field,
      // get the old tenant-less signature accepted). It is used for one thing:
      // turning the inevitable "every device 401s after the deploy" into a
      // message that names the actual cause.
      const claimed = typeof body.protocol === 'number' ? body.protocol : 1;
      if (claimed < SYNC_PROTOCOL_VERSION) {
        throw new UnauthorizedException(
          `This server requires sync protocol v${SYNC_PROTOCOL_VERSION} ` +
            '(the signed message now includes your organization) — update the Ropeteam desktop app.',
        );
      }
      throw new UnauthorizedException('Invalid signature');
    }

    // Everything from here reads tenant-scoped documents, so it runs inside the
    // resolved tenant. `req.user` is set at the end for OrgScopeInterceptor,
    // which re-enters the same scope around the route handler.
    return runInOrg(
      { orgId: matched.orgId, userId: memberId, role: matched.membership.role },
      async () => {
        // A valid device signature alone isn't enough — an admin may have removed
        // this person (UsersService.removeUser resets status to 'pending') since
        // the device was enrolled. Checked live, on every request, same reasoning
        // as JwtAuthGuard's deactivation check for the web. The message is
        // deliberately distinct from "Unknown or revoked device" above — that's
        // this SPECIFIC device being compromised (lost laptop); this is the
        // MEMBER no longer being active — the desktop app tells them apart to
        // decide whether to clear its local identity and return to onboarding.
        if (this.users) {
          const user = await this.users.findByIdOrNull(memberId);
          if (user && user.status !== 'active') {
            throw new UnauthorizedException('Member removed — re-enrollment required');
          }
        }

        const skewMs = Math.abs(Date.now() - new Date(issuedAt).getTime());
        if (!Number.isFinite(skewMs) || skewMs > MAX_ISSUED_AT_SKEW_MS) {
          throw new UnauthorizedException('issuedAt outside the allowed clock-skew window');
        }

        const base: RopeSyncContext = {
          device: matched.device,
          orgId: matched.orgId,
          role: matched.membership.role,
        };

        const lastSeq = await this.repo.getLastSeq(memberId, deviceId);
        if (seq <= lastSeq) {
          // Exact duplicate of the last accepted envelope → idempotent retry, not a replay.
          const existing = await this.repo.findEvent(memberId, deviceId, seq);
          if (existing && existing.contentHash === contentHash) {
            req.ropeSync = { ...base, duplicateOf: existing };
            this.attachUser(req, matched);
            return true;
          }
          this.logger.warn(
            `Rejecting stale/replayed seq=${seq} (lastSeq=${lastSeq}) for device ${deviceId}`,
          );
          // Counted for alerting: the desktop's serialized send queue makes
          // this impossible, so a sustained rate means it is broken or bypassed
          // — which breaks sync, not only Collab.
          recordSeqConflict(memberId, deviceId, seq);
          throw new ConflictException('seq conflict — stale or replayed envelope');
        }

        req.ropeSync = base;
        this.attachUser(req, matched);
        return true;
      },
    );
  }

  /**
   * The device rows that could belong to this (memberId, deviceId), one per
   * tenant the member is in.
   *
   * The chicken-and-egg: ROPE_DEVICE is tenant-scoped, so reading the device
   * needs the org — and the device is where the org comes from. Resolved by
   * asking the one question that is legitimately cross-tenant and already has
   * an answer in this codebase: "which orgs does this person belong to?"
   * (`MembershipsRepository.listForUser`, the org-switcher read). That is an
   * EXISTING cross-org call site, not a new one; nothing here widens the
   * tenancy boundary. Each candidate org is then entered explicitly and asked a
   * single point read — the same shape of narrowly-justified lookup
   * JwtAuthGuard uses to load a membership before the request has a scope.
   *
   * Why entering a candidate scope is safe: the scope buys exactly one row —
   * `(orgId, pk = memberId, id = deviceId)`, a device belonging to the member
   * named in the payload — and the caller learns nothing at all unless they
   * also hold that device's private key. `role: 'member'` is hardcoded, never
   * taken from the payload: this lookup must not grant the privilege it is
   * still verifying.
   *
   * `memberId` is attacker-controlled at this point, so note what it can reach:
   * one person's own membership rows and their own device rows. It cannot
   * enumerate an org, and every path out of here still ends at a signature
   * check.
   */
  private async candidateDevices(memberId: string, deviceId: string): Promise<DeviceCandidate[]> {
    const memberships = await this.memberships.listForUser(memberId);
    const usable = memberships.filter((m) => m.status !== 'deactivated');
    // Deactivated everywhere is the org-level twin of the platform-level
    // removal check below: the account still exists, the person is simply no
    // longer in any tenant this device could sync into. Same actionable
    // message, because the desktop's response is the same — drop the local
    // identity and go back to onboarding.
    if (memberships.length > 0 && usable.length === 0) {
      throw new UnauthorizedException('Member removed — re-enrollment required');
    }

    const found: DeviceCandidate[] = [];
    for (const membership of usable) {
      const device = await runInOrg(
        { orgId: membership.orgId, userId: memberId, role: 'member' },
        () => this.repo.findDevice(memberId, deviceId),
      );
      if (device && device.status === 'active') {
        found.push({ device, orgId: membership.orgId, membership });
      }
    }
    return found;
  }

  /**
   * Hand the resolved tenant to OrgScopeInterceptor.
   *
   * `req.user` here is the same shape a JWT session produces, so everything
   * downstream — the interceptor, `@Roles`, `currentOrgContextOrNull()` — treats
   * a device-signed request identically to a browser one. `email` and `role`
   * come from the membership row that was just read, not from the payload.
   */
  private attachUser(req: Request & { user?: AuthenticatedUser }, matched: DeviceCandidate): void {
    req.user = {
      id: matched.membership.userId,
      email: matched.membership.email,
      orgId: matched.orgId,
      role: matched.membership.role,
      membershipId: matched.membership.id,
    };
  }
}
