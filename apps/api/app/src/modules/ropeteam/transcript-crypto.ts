import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';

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

// The server's second pass over turn text — a lean port of the desktop's
// redact.cjs shapes, because an old or hostile client may not have run it.
// More, never less: a false positive strips one value; a false negative
// stores a credential.
const SECOND_PASS = [
  /\b(?:sk|rk|pk)-[A-Za-z0-9_-]{16,}\b/g,
  /\b(?:ghp|gho|ghu|ghs|glpat|xoxb|xoxp|xoxa|xoxs)[-_][A-Za-z0-9-]{10,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
  /(\b(?:bearer|basic)\s+)[A-Za-z0-9+/_=.-]{16,}/gi,
  /-----BEGIN [A-Z ]+PRIVATE KEY-----[\s\S]*?-----END [A-Z ]+PRIVATE KEY-----/g,
  /([A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD)[A-Z0-9_]*\s*[=:]\s*['"]?)[^\s'"]{8,}/gi,
];

export function secondPassRedact(text: string): string {
  let out = text;
  for (const re of SECOND_PASS) {
    out = out.replace(re, (m, keep) =>
      typeof keep === 'string' ? `${keep}[redacted]` : '[redacted]',
    );
  }
  return out;
}
