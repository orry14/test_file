import { Injectable } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';

/**
 * Rate limit per PERSON, not per IP address.
 *
 * The stock guard buckets on the client IP, which is the wrong unit for a
 * product a whole company uses: a team behind one office NAT shares a single
 * budget, so the limit divides by headcount. Measured shape: a member with chat
 * open polls ~14 times a minute (thread 8s, directory 30s, notifications 30s,
 * telemetry 30s), so 38 people on one egress IP produce ~530 req/min against a
 * 120/min ceiling — the customer locks itself out by growing, and the 429s land
 * on whoever happens to be typing.
 *
 * Keyed on the authenticated user id when there is one. Unauthenticated routes
 * (sign-in, OTP send) keep the IP bucket, which is exactly where an IP limit
 * belongs — there is no identity to key on yet, and abuse there is anonymous
 * by definition.
 *
 * ORDER IS LOAD-BEARING: this only works because CommonModule's JwtAuthGuard
 * runs first and resolves `req.user`. Nest applies global guards in
 * registration order and imported modules register before the importing
 * module's own providers — see CommonModule's header comment. If this guard is
 * ever moved ahead of JwtAuthGuard it silently degrades to IP bucketing, which
 * is the bug it exists to fix.
 */
@Injectable()
export class UserThrottlerGuard extends ThrottlerGuard {
  protected override async getTracker(req: Record<string, unknown>): Promise<string> {
    const user = req.user as { id?: string } | undefined;
    if (user?.id) return `user:${user.id}`;
    const ip = (req.ip as string) || 'unknown';
    return `ip:${ip}`;
  }
}
