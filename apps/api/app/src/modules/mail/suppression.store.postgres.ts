import { Injectable } from '@nestjs/common';
import { DOC_TYPE } from '../storage/doc-types.js';
import { PostgresBaseRepository } from '../postgres/postgres-base.repository.js';
import { MailSuppressionStore, type MailSuppression } from './suppression.store.js';

/**
 * Postgres-backed suppression store.
 *
 *   id/pk = email (lowercased) — every lookup is a point op
 *   type  = 'mail_suppression' (GLOBAL — see doc-types.ts: an address bounces
 *           for every tenant equally, and both reader and writer run pre-auth)
 *
 * No TTL: a suppression stands until support resolves it with the provider.
 * A repeated event for the same address upserts in place, so the record always
 * reflects the most recent report.
 */
@Injectable()
export class PostgresMailSuppressionStore extends MailSuppressionStore {
  constructor(private readonly base: PostgresBaseRepository) {
    super();
  }

  override async set(record: MailSuppression): Promise<void> {
    const key = record.email.toLowerCase();
    await this.base.upsert(DOC_TYPE.MAIL_SUPPRESSION, key, { ...record, id: key, email: key });
  }

  override async get(email: string): Promise<MailSuppression | null> {
    const key = email.toLowerCase();
    const rec = await this.base.pointRead<MailSuppression & { id: string }>(
      DOC_TYPE.MAIL_SUPPRESSION,
      key,
      key,
    );
    if (!rec) return null;
    return { email: rec.email, reason: rec.reason, eventType: rec.eventType, at: rec.at };
  }
}
