import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * How far a webhook's `svix-timestamp` may sit from our clock, in seconds.
 * Five minutes is Svix's own documented tolerance. Outside the window the
 * signature no longer proves freshness — a captured request could be replayed
 * to resurrect a suppression long after support cleared it — so both stale and
 * far-future timestamps are refused alike.
 */
export const SVIX_TOLERANCE_SECONDS = 300;

export interface SvixVerifyInput {
  /** The endpoint's signing secret, `whsec_<base64>` (a bare base64 value also works). */
  secret: string;
  /** `svix-id` header. */
  id: string;
  /** `svix-timestamp` header — seconds since epoch. */
  timestamp: string;
  /** `svix-signature` header — space-separated `v1,<base64>` candidates. */
  signature: string;
  /** The raw request body, byte-for-byte as received. */
  payload: Buffer;
  /** Clock override for tests. */
  nowMs?: number;
}

/**
 * Verify a webhook per the Svix scheme Resend signs with: the signed content
 * is `${id}.${timestamp}.${rawBody}`, HMAC-SHA256 keyed with the base64 bytes
 * after the `whsec_` prefix, and the header carries one or more space-separated
 * `v1,<base64>` candidates (several coexist while a secret is being rotated —
 * any one matching is enough). Implemented on node:crypto alone; no SDK.
 */
export function verifySvixSignature(input: SvixVerifyInput): boolean {
  const { secret, id, timestamp, signature, payload } = input;
  if (!secret || !id || !timestamp || !signature) return false;

  const tsSeconds = Number(timestamp);
  if (!Number.isFinite(tsSeconds)) return false;
  const nowSeconds = (input.nowMs ?? Date.now()) / 1000;
  if (Math.abs(nowSeconds - tsSeconds) > SVIX_TOLERANCE_SECONDS) return false;

  const key = Buffer.from(secret.startsWith('whsec_') ? secret.slice(6) : secret, 'base64');
  if (key.length === 0) return false;

  const expected = createHmac('sha256', key)
    .update(`${id}.${timestamp}.`)
    .update(payload)
    .digest('base64');

  // Every candidate is checked timing-safe; the loop leaks only how many
  // candidates the caller sent, which the caller already knows.
  let match = false;
  for (const candidate of signature.split(' ')) {
    const [version, sig] = candidate.split(',', 2);
    if (version !== 'v1' || !sig) continue;
    if (timingSafeEqualStrings(expected, sig)) match = true;
  }
  return match;
}

/** Constant-time comparison of two base64 strings (length mismatch short-circuits). */
function timingSafeEqualStrings(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}
