import { Injectable } from '@nestjs/common';
import { PostgresBaseRepository } from '../postgres/postgres-base.repository.js';
import { DOC_TYPE } from '../storage/doc-types.js';
import { OrgsRepository } from './orgs.repository.js';
import type { Org } from './orgs.types.js';

/**
 * Postgres-backed orgs repository.
 *
 *   id/pk = orgId (self-partition — `findById` is a cheap point read)
 *   type  = 'org'
 *
 * SCOPING: ORG is in GLOBAL_DOC_TYPES, so every statement below resolves to the
 * GLOBAL_ORG partition and none of them requires (or consults) an ambient tenant
 * scope. That is not a loophole, it is the bootstrap: an org record cannot live
 * inside its own tenant, and `findBySlug` / `slugExists` are called during signup
 * when the caller belongs to no org at all. The tenant's *contents* are scoped;
 * the sign on the door is not.
 */
@Injectable()
export class PostgresOrgsRepository extends OrgsRepository {
  constructor(private readonly base: PostgresBaseRepository) {
    super();
  }

  override async findBranding(orgId: string): Promise<{ logoDataUrl: string | null } | null> {
    return this.base.pointRead<{ logoDataUrl: string | null }>(
      DOC_TYPE.ORG_BRANDING,
      orgId,
      orgId,
    );
  }

  override async saveBranding(orgId: string, logoDataUrl: string | null): Promise<void> {
    await this.base.upsert(DOC_TYPE.ORG_BRANDING, orgId, { id: orgId, logoDataUrl });
  }

  override async findById(id: string): Promise<Org | null> {
    return this.base.pointRead<Org>(DOC_TYPE.ORG, id, id);
  }

  override async findBySlug(slug: string): Promise<Org | null> {
    const rows = await this.base.queryDocs<Org>(
      `type = $1 AND doc->>'slug' = $2`,
      [DOC_TYPE.ORG, slug.toLowerCase()],
      { limit: 1 },
    );
    return rows[0] ?? null;
  }

  override async slugExists(slug: string): Promise<boolean> {
    return (await this.findBySlug(slug)) !== null;
  }

  override async create(org: Org): Promise<Org> {
    const stored: Org = { ...org, slug: org.slug.toLowerCase() };
    return this.base.upsert(DOC_TYPE.ORG, stored.id, stored);
  }

  override async update(id: string, patch: Partial<Org>): Promise<Org | null> {
    const existing = await this.findById(id);
    if (!existing) return null;
    const merged: Org = { ...existing, ...patch, id: existing.id };
    return this.base.upsert(DOC_TYPE.ORG, id, merged);
  }

  override async listAll(): Promise<Org[]> {
    return this.base.queryDocs<Org>(`type = $1`, [DOC_TYPE.ORG], { orderBy: `doc->>'name'` });
  }
}
