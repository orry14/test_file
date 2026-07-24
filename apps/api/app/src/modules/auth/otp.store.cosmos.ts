import { Injectable } from '@nestjs/common';
import { CosmosBaseRepository } from '../cosmos/cosmos-base.repository.js';
import { DOC_TYPE } from '../cosmos/cosmos.types.js';
import { OtpStore, type OtpRecord } from './otp.store.js';

/**
 * Cosmos-backed OTP store.
 *
 *   id   = email (lowercased)
 *   pk   = email (lowercased) — every OTP op is a point op
 *   type = 'otp'
 *   ttl  = otpTtlSeconds (Cosmos auto-deletes when TTL is enabled on the
 *          container with default-off, i.e. defaultTtl = -1)
 *
 * One active OTP per email; issuing a new one upserts and resets attempts.
 */
@Injectable()
export class CosmosOtpStore extends OtpStore {
  constructor(private readonly base: CosmosBaseRepository) {
    super();
  }

  override async set(email: string, hash: string, ttlSeconds: number): Promise<void> {
    const key = email.toLowerCase();
    const record: OtpRecord & { id: string } = {
      id: key,
      hash,
      expiresAt: Date.now() + ttlSeconds * 1000,
      attempts: 0,
    };
    await this.base.upsert(DOC_TYPE.OTP, key, record, { ttl: ttlSeconds });
  }

  override async get(email: string): Promise<OtpRecord | null> {
    const key = email.toLowerCase();
    const rec = await this.base.pointRead<OtpRecord & { id: string }>(DOC_TYPE.OTP, key, key);
    if (!rec) return null;
    if (rec.expiresAt < Date.now()) {
      await this.delete(email);
      return null;
    }
    return { hash: rec.hash, expiresAt: rec.expiresAt, attempts: rec.attempts };
  }

  override async incrementAttempts(email: string): Promise<number> {
    const key = email.toLowerCase();
    const existing = await this.base.pointRead<OtpRecord & { id: string }>(DOC_TYPE.OTP, key, key);
    if (!existing) return 0;
    const next = existing.attempts + 1;
    // We don't extend TTL on update — let the original expiry stand.
    await this.base.upsert(DOC_TYPE.OTP, key, { ...existing, attempts: next });
    return next;
  }

  override async delete(email: string): Promise<void> {
    const key = email.toLowerCase();
    await this.base.pointDelete(key, key);
  }
}
