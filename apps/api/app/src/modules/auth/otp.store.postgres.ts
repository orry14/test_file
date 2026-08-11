import { Injectable } from '@nestjs/common';
import { DOC_TYPE } from '../storage/doc-types.js';
import { PostgresBaseRepository } from '../postgres/postgres-base.repository.js';
import { OtpStore, type OtpRecord } from './otp.store.js';

/**
 * Postgres-backed OTP store.
 *
 *   id/pk = email (lowercased) — every OTP op is a point op
 *   type  = 'otp'
 *   ttl   = otpTtlSeconds → row.expires_at; the `<table>_live` view hides it
 *           after expiry and the periodic reaper deletes it.
 *
 * The app-level `expiresAt` check is kept alongside the DB TTL so behaviour is
 * identical to the in-memory store even in the second before the row is reaped.
 */
@Injectable()
export class PostgresOtpStore extends OtpStore {
  constructor(private readonly base: PostgresBaseRepository) {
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
    await this.base.upsert(DOC_TYPE.OTP, key, record, { ttlSeconds });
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
    // No ttlSeconds → upsert preserves the original expires_at (see base.upsert).
    await this.base.upsert(DOC_TYPE.OTP, key, { ...existing, attempts: next });
    return next;
  }

  override async delete(email: string): Promise<void> {
    const key = email.toLowerCase();
    await this.base.pointDelete(DOC_TYPE.OTP, key, key);
  }
}
