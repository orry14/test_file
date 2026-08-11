import { Injectable } from '@nestjs/common';
import { createCipheriv, createDecipheriv, randomBytes, type CipherGCMTypes } from 'node:crypto';
import { AppConfigService } from '../config/config.service.js';

const ALGORITHM: CipherGCMTypes = 'aes-256-gcm';
const IV_BYTES = 12; // 96-bit nonce, recommended for GCM
const KEY_BYTES = 32; // AES-256

/**
 * Symmetric encryption for Bitbucket refresh tokens at rest. Mirrors the Gmail
 * / Jira crypto services but reads `bitbucket.tokenEncryptionKey`, so the
 * integrations stay independent. The key is resolved lazily so the app still
 * boots when the Bitbucket integration is unconfigured.
 *
 * Wire format (all base64, dot-separated): `iv.authTag.ciphertext`.
 */
@Injectable()
export class BitbucketTokenCryptoService {
  private key: Buffer | null = null;

  constructor(private readonly cfg: AppConfigService) {}

  encrypt(plaintext: string): string {
    const key = this.getKey();
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv(ALGORITHM, key, iv);
    const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const authTag = cipher.getAuthTag();
    return [iv.toString('base64'), authTag.toString('base64'), ciphertext.toString('base64')].join(
      '.',
    );
  }

  decrypt(payload: string): string {
    const key = this.getKey();
    const [ivB64, tagB64, dataB64] = payload.split('.');
    if (!ivB64 || !tagB64 || !dataB64) {
      throw new Error('Malformed encrypted payload');
    }
    const decipher = createDecipheriv(ALGORITHM, key, Buffer.from(ivB64, 'base64'));
    decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
    return Buffer.concat([
      decipher.update(Buffer.from(dataB64, 'base64')),
      decipher.final(),
    ]).toString('utf8');
  }

  private getKey(): Buffer {
    if (this.key) return this.key;
    const raw = this.cfg.bitbucket.tokenEncryptionKey.trim();
    if (!raw) {
      throw new Error('bitbucket.tokenEncryptionKey is not configured');
    }
    const key = this.decodeKey(raw);
    if (key.length !== KEY_BYTES) {
      throw new Error(
        `bitbucket.tokenEncryptionKey must decode to ${KEY_BYTES} bytes (got ${key.length})`,
      );
    }
    this.key = key;
    return key;
  }

  private decodeKey(raw: string): Buffer {
    if (/^[0-9a-fA-F]{64}$/.test(raw)) return Buffer.from(raw, 'hex');
    return Buffer.from(raw, 'base64');
  }
}
