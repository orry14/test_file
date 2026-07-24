import { Injectable } from '@nestjs/common';

export interface OtpRecord {
  hash: string;
  expiresAt: number;
  attempts: number;
}

/**
 * Default in-memory implementation of the OTP store contract.
 * Production modules override this with `RedisOtpStore` (see auth.module.ts).
 *
 * The contract is async even for in-memory so the Redis-backed implementation
 * can drop in without changing callers.
 */
@Injectable()
export class OtpStore {
  private readonly store = new Map<string, OtpRecord>();

  async set(email: string, hash: string, ttlSeconds: number): Promise<void> {
    this.store.set(email.toLowerCase(), {
      hash,
      expiresAt: Date.now() + ttlSeconds * 1000,
      attempts: 0,
    });
  }

  async get(email: string): Promise<OtpRecord | null> {
    const key = email.toLowerCase();
    const rec = this.store.get(key);
    if (!rec) return null;
    if (rec.expiresAt < Date.now()) {
      this.store.delete(key);
      return null;
    }
    return rec;
  }

  async incrementAttempts(email: string): Promise<number> {
    const rec = this.store.get(email.toLowerCase());
    if (!rec) return 0;
    rec.attempts += 1;
    return rec.attempts;
  }

  async delete(email: string): Promise<void> {
    this.store.delete(email.toLowerCase());
  }
}
