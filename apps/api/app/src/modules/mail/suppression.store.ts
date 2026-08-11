import { Injectable } from '@nestjs/common';

/**
 * One suppressed recipient address, as reported by the mail provider's
 * webhooks. Existence of a record means "do not send here": the provider has
 * already told us delivery fails (hard bounce), the recipient complained, or
 * the address landed on the provider-side suppression list — after which sends
 * "succeed" in our logs while nothing ever arrives. This record is what turns
 * that silent black hole into an honest 422 at sign-in.
 */
export interface MailSuppression {
  /** The address, lowercased — also the record's identity. */
  email: string;
  /** Human-readable cause, e.g. the bounce message from the provider. */
  reason: string;
  /** The webhook event that created the record, e.g. "email.bounced". */
  eventType: string;
  /** When the provider reported it (ISO timestamp). */
  at: string;
}

/**
 * Default in-memory implementation of the suppression store contract.
 * Production modules override this with the Postgres subclass (see
 * mail.module.ts) — same pattern as OtpStore.
 */
@Injectable()
export class MailSuppressionStore {
  private readonly store = new Map<string, MailSuppression>();

  async set(record: MailSuppression): Promise<void> {
    const key = record.email.toLowerCase();
    this.store.set(key, { ...record, email: key });
  }

  async get(email: string): Promise<MailSuppression | null> {
    return this.store.get(email.toLowerCase()) ?? null;
  }
}
