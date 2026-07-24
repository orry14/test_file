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
import { UsersService } from '../users/users.service.js';
import { computeContentHash, signedMessage, verifyRopeSignature } from './ropeteam-crypto.util.js';
import { RopeteamRepository } from './ropeteam.repository.js';
import { MAX_ISSUED_AT_SKEW_MS, type RopeDevice, type RopeEvent } from './ropeteam.types.js';

export interface RopeSyncContext {
  device: RopeDevice;
  /** Set when this exact (memberId, deviceId, seq) was already accepted — retry, not a fresh event. */
  duplicateOf?: RopeEvent;
}

/**
 * Verifies a Rope Team sync envelope's `X-Rope-Signature` header per
 * SYNC-PROTOCOL.md §4. Applies to `/sync` and `/keys/rotate` only — NOT
 * `/enroll` (the one-time token is the bootstrap credential there, no key
 * exists yet) and NOT `/admin/revoke` (that's a JWT-authenticated admin
 * action, not device-signed).
 *
 * Attaches the resolved `RopeSyncContext` to `req.ropeSync` for the
 * controller/service to reuse — no re-fetching the device downstream.
 */
@Injectable()
export class DeviceSignatureGuard implements CanActivate {
  private readonly logger = new Logger(DeviceSignatureGuard.name);

  constructor(
    private readonly repo: RopeteamRepository,
    // Optional so narrow test modules can wire the guard without the whole
    // users graph — same reasoning as JwtAuthGuard's own optional injection.
    // In the real app this is always present.
    @Optional() private readonly users?: UsersService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<Request & { ropeSync?: RopeSyncContext }>();
    const body = req.body as {
      memberId?: unknown;
      deviceId?: unknown;
      seq?: unknown;
      issuedAt?: unknown;
      body?: unknown;
      contentHash?: unknown;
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

    const device = await this.repo.findDevice(memberId, deviceId);
    if (!device || device.status !== 'active') {
      throw new UnauthorizedException('Unknown or revoked device');
    }

    // contentHash must match what the client actually sent as `body` — guards
    // against a valid signature over a hash that doesn't describe this payload.
    const expectedHash = computeContentHash(body.body);
    if (expectedHash !== contentHash) {
      throw new UnprocessableEntityException('contentHash does not match body');
    }

    const message = signedMessage({ memberId, seq, issuedAt, contentHash });
    if (!verifyRopeSignature(message, signatureHeader, device.publicKeyBase64)) {
      throw new UnauthorizedException('Invalid signature');
    }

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

    const lastSeq = await this.repo.getLastSeq(memberId, deviceId);
    if (seq <= lastSeq) {
      // Exact duplicate of the last accepted envelope → idempotent retry, not a replay.
      const existing = await this.repo.findEvent(memberId, deviceId, seq);
      if (existing && existing.contentHash === contentHash) {
        req.ropeSync = { device, duplicateOf: existing };
        return true;
      }
      this.logger.warn(
        `Rejecting stale/replayed seq=${seq} (lastSeq=${lastSeq}) for device ${deviceId}`,
      );
      throw new ConflictException('seq conflict — stale or replayed envelope');
    }

    req.ropeSync = { device };
    return true;
  }
}
