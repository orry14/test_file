import {
  createHash,
  createPublicKey,
  randomBytes,
  verify as edVerify,
  type KeyObject,
} from 'node:crypto';

/**
 * Crypto primitives for the Rope Team sync protocol (see Ropeteam's
 * `docs/SYNC-PROTOCOL.md` §3-4). Must match the Electron client's
 * `electron/sync.cjs` byte-for-byte — canonicalization and hashing are
 * cross-implementation contracts, not internal details.
 */

/**
 * Deterministic JSON: object keys sorted recursively, arrays left in order,
 * no insignificant whitespace. This is what `contentHash` is computed over.
 */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalize(value));
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value !== null && typeof value === 'object') {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      sorted[key] = canonicalize((value as Record<string, unknown>)[key]);
    }
    return sorted;
  }
  return value;
}

/** `sha256:<hex>` over the canonical JSON of `body` — matches the protocol's example format. */
export function computeContentHash(body: unknown): string {
  const digest = createHash('sha256').update(canonicalJson(body)).digest('hex');
  return `sha256:${digest}`;
}

/**
 * The literal signed message, protocol v2:
 * `memberId | orgId | seq | issuedAt | contentHash`.
 *
 * `orgId` joined the tuple in v2 (see SYNC_PROTOCOL_VERSION). Without it a
 * signature says only "this key signed this payload at this time" — it names no
 * tenant, so an envelope captured from a member who belongs to two orgs could be
 * presented against either one and verify. With it, the bytes the device signed
 * commit to a specific tenant, and the server checks them against the org on
 * its OWN device record: a mismatch simply fails to verify.
 *
 * Note the orgId is never transmitted in the request — the client folds it into
 * the signature and the server supplies its own copy. A field the client can
 * change is a field the client can lie about; a field that only has to *agree*
 * is one it cannot.
 */
export function signedMessage(params: {
  memberId: string;
  orgId: string;
  seq: number;
  issuedAt: string;
  contentHash: string;
}): Buffer {
  return Buffer.from(
    `${params.memberId}|${params.orgId}|${params.seq}|${params.issuedAt}|${params.contentHash}`,
    'utf8',
  );
}

/** Import a raw 32-byte Ed25519 public key (as sent by `/enroll`) via JWK — no DER wrapping needed. */
export function importEd25519PublicKey(publicKeyBase64: string): KeyObject {
  const raw = Buffer.from(publicKeyBase64, 'base64');
  if (raw.length !== 32) {
    throw new Error(`Expected a 32-byte raw Ed25519 public key, got ${raw.length} bytes`);
  }
  return createPublicKey({
    key: { kty: 'OKP', crv: 'Ed25519', x: raw.toString('base64url') },
    format: 'jwk',
  });
}

/** Verify an `X-Rope-Signature: ed25519=<base64>` header value against a message + public key. */
export function verifyRopeSignature(
  message: Buffer,
  signatureHeader: string,
  publicKeyBase64: string,
): boolean {
  const match = /^ed25519=(.+)$/.exec(signatureHeader.trim());
  if (!match) return false;
  try {
    const signature = Buffer.from(match[1], 'base64');
    const key = importEd25519PublicKey(publicKeyBase64);
    // Ed25519 verification in Node takes a null algorithm — the curve fixes it.
    return edVerify(null, message, key, signature);
  } catch {
    return false;
  }
}

/** Random 128-bit token, hex-encoded — device ids and enrollment-token secrets. */
export function randomEnrollToken(): string {
  return randomBytes(16).toString('hex');
}

/**
 * An enrollment token: `${orgId}.${secret}`.
 *
 * `/enroll` is the one route in the sync protocol that arrives with no tenant
 * anywhere — no device (that is what it is creating), no session, no signature.
 * The stored RopeEnrollToken is itself tenant-scoped, so looking it up requires
 * knowing the org we would only learn *from* it. Rather than open a cross-tenant
 * read for the bootstrap, the org travels in the credential: the token names its
 * own partition, and the lookup inside that partition is what proves the token
 * is real.
 *
 * The prefix is not a secret and grants nothing on its own — a fabricated
 * `${someOrgId}.${guess}` still has to match a stored, unexpired, unused row,
 * i.e. still has to guess 128 bits. It only tells us where to look.
 */
export function formatEnrollToken(orgId: string): string {
  return `${orgId}.${randomEnrollToken()}`;
}

/** Split a pasted token back into its parts. Null when it isn't v2-shaped. */
export function parseEnrollToken(token: string): { orgId: string; secret: string } | null {
  const idx = token.indexOf('.');
  if (idx <= 0 || idx === token.length - 1) return null;
  return { orgId: token.slice(0, idx), secret: token.slice(idx + 1) };
}
