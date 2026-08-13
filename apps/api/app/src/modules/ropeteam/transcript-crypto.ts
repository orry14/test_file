import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from 'node:crypto';

/**
 * Encryption at rest for transcript chunks — app-layer AES-256-GCM, so a
 * database dump, a backup, or a stray psql session yields ciphertext. The
 * read door decrypts; nothing else does.
 *
 * Key custody: one master key in env (ROPETEAM_TRANSCRIPT_MASTER_KEY, 32+
 * bytes base64); per-org keys are HKDF-derived from it with the orgId as
 * info, so no key material is ever stored and a leaked row from one org is
 * useless against another. Rotation means re-encrypting stored chunks under
 * a new master — accepted for v1, where the corpus is days old, not years.
 *
 * Fails closed: with no master key configured, transcript ingest refuses to
 * store anything rather than storing plaintext.
 */

export interface EncryptedBlob {
  v: 1;
  iv: string;
  tag: string;
  data: string;
}

const masterKey = (): Buffer | null => {
  const raw = (process.env.ROPETEAM_TRANSCRIPT_MASTER_KEY ?? '').trim();
  if (!raw) return null;
  const key = Buffer.from(raw, 'base64');
  return key.length >= 32 ? key : null;
};

export const transcriptCryptoConfigured = (): boolean => masterKey() !== null;

const orgKey = (orgId: string): Buffer => {
  const master = masterKey();
  if (!master) throw new Error('Transcript encryption is not configured');
  return Buffer.from(hkdfSync('sha256', master, 'ropeteam-transcript', orgId, 32));
};

export function encryptJson(orgId: string, value: unknown): EncryptedBlob {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', orgKey(orgId), iv);
  const data = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  return {
    v: 1,
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    data: data.toString('base64'),
  };
}

export function decryptJson<T>(orgId: string, blob: EncryptedBlob): T {
  const decipher = createDecipheriv('aes-256-gcm', orgKey(orgId), Buffer.from(blob.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(blob.tag, 'base64'));
  const plain = Buffer.concat([
    decipher.update(Buffer.from(blob.data, 'base64')),
    decipher.final(),
  ]);
  return JSON.parse(plain.toString('utf8')) as T;
}

// The server's second pass over turn text — a faithful port of the desktop's
// redact.cjs, because an old or hostile client may not have run it. More, never
// less: a false positive strips one value; a false negative stores a credential.
// Ordered most-specific first, so a bearer header is caught as a header rather
// than a bare token and the surrounding text survives.
const REDACTED = '[redacted]';
const SECOND_PASS = [
  /\b(?:sk|pk|rk|ak)-[A-Za-z0-9_-]{12,}/g,
  /\bsk-ant-[A-Za-z0-9_-]{8,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{16,}/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bAIza[0-9A-Za-z_-]{20,}/g,
  /\bey[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{6,}/g,
  /\b(?:Bearer|Basic|Token)\s+[A-Za-z0-9._~+/=-]{8,}/gi,
  /\b([A-Za-z0-9_.-]*(?:secret|token|passwd|password|apikey|api_key|access_key|private_key|client_secret|auth)[A-Za-z0-9_.-]*)("?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|`[^`]*`|[^\s,;)}\]]+)/gi,
  /\b([a-z][a-z0-9+.-]*:\/\/)[^/\s:@]+:[^/\s@]+@/gi,
  /-----BEGIN[^-]{0,40}PRIVATE KEY-----[\s\S]*?-----END[^-]{0,40}PRIVATE KEY-----/g,
];

/** Long, high-entropy, no vowels or separators — the shape of a raw secret. */
function looksLikeSecret(token: string): boolean {
  if (token.length < 32) return false;
  if (!/^[A-Za-z0-9+/_=-]+$/.test(token)) return false;
  const letters = token.replace(/[^a-zA-Z]/g, '');
  const vowelRatio = letters.length
    ? (letters.match(/[aeiou]/gi) || []).length / letters.length
    : 0;
  return vowelRatio < 0.2 && /[0-9]/.test(token);
}

export function secondPassRedact(text: string): string {
  if (typeof text !== 'string' || text === '') return '';
  let out = text;
  for (const re of SECOND_PASS) {
    out = out.replace(re, (match: string, ...groups: unknown[]) => {
      // The key=value and URL-userinfo patterns keep their leading capture, so
      // the text still says WHAT was configured, just not to what.
      const g0 = groups[0];
      if (typeof g0 === 'string' && g0 && match.startsWith(g0)) {
        const sep = typeof groups[1] === 'string' ? groups[1] : '';
        return g0.endsWith('://') ? `${g0}${REDACTED}@` : `${g0}${sep}${REDACTED}`;
      }
      return REDACTED;
    });
  }
  // Catch-all for tokens with no recognisable prefix.
  return out.replace(/[A-Za-z0-9+/_=-]{32,}/g, (t) => (looksLikeSecret(t) ? REDACTED : t));
}

const searchKey = (orgId: string): Buffer => {
  const master = masterKey();
  if (!master) throw new Error('Transcript encryption is not configured');
  return Buffer.from(hkdfSync('sha256', master, 'ropeteam-search', orgId, 32));
};

/**
 * A transcript's searchable form: each word keyed through a per-org HMAC, so
 * the search index holds only opaque tokens. A raw tsvector would have voided
 * the encryption — `to_tsvector('simple', …)` keeps word POSITIONS, and
 * sorting lexemes by position reads the conversation back without the key.
 * Hashed tokens keep exact-word matching (the query side runs through the
 * same function) and surrender phrase search, which was never promised. What
 * a database reader still learns: how many words, and which repeat.
 */
export function searchTokens(orgId: string, text: string): string {
  const key = searchKey(orgId);
  const words = text.toLowerCase().match(/[\p{L}\p{N}_][\p{L}\p{N}_.-]*/gu) ?? [];
  return words
    .slice(0, 15000)
    .map((w) => createHmac('sha256', key).update(w).digest('hex').slice(0, 16))
    .join(' ');
}
