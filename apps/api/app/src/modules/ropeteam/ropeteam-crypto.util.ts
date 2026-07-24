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

/** The literal signed message: `memberId | seq | issuedAt | contentHash`. */
export function signedMessage(params: {
  memberId: string;
  seq: number;
  issuedAt: string;
  contentHash: string;
}): Buffer {
  return Buffer.from(
    `${params.memberId}|${params.seq}|${params.issuedAt}|${params.contentHash}`,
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

/** Random 128-bit token, hex-encoded — used for one-time enrollment tokens. */
export function randomEnrollToken(): string {
  return randomBytes(16).toString('hex');
}
