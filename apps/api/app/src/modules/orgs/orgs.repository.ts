import { Injectable } from '@nestjs/common';
import type { Org } from './orgs.types.js';

/**
 * Default in-memory implementation of the orgs repository contract. Production
 * overrides this provider with `PostgresOrgsRepository` (see orgs.module.ts) —
 * the same factory pattern as every other module.
 *
 * SCOPING: none of these methods take or need a tenant scope. ORG is a global
 * doc type (see GLOBAL_DOC_TYPES), which is what makes org creation possible at
 * all: `slugExists` and `findBySlug` are called at signup, before the caller
 * belongs to any org and therefore before any scope can exist.
 */
@Injectable()
export class OrgsRepository {
  private readonly byId = new Map<string, Org>();
  private readonly branding = new Map<string, string | null>();

  async findBranding(orgId: string): Promise<{ logoDataUrl: string | null } | null> {
    return this.branding.has(orgId) ? { logoDataUrl: this.branding.get(orgId) ?? null } : null;
  }

  async saveBranding(orgId: string, logoDataUrl: string | null): Promise<void> {
    this.branding.set(orgId, logoDataUrl);
  }

  async findById(id: string): Promise<Org | null> {
    return this.byId.get(id) ?? null;
  }

  /** Resolve a public handle to its tenant — the entry point for slug-based routing. */
  async findBySlug(slug: string): Promise<Org | null> {
    const needle = slug.toLowerCase();
    return [...this.byId.values()].find((o) => o.slug === needle) ?? null;
  }

  /**
   * Availability probe for the signup form.
   *
   * Note this is advisory only: two signups can both see "free" and race. The
   * authoritative uniqueness guarantee has to come from the write path, not
   * from asking first.
   */
  async slugExists(slug: string): Promise<boolean> {
    return (await this.findBySlug(slug)) !== null;
  }

  async create(org: Org): Promise<Org> {
    const stored: Org = { ...org, slug: org.slug.toLowerCase() };
    this.byId.set(stored.id, stored);
    return stored;
  }

  async update(id: string, patch: Partial<Org>): Promise<Org | null> {
    const existing = this.byId.get(id);
    if (!existing) return null;
    const updated: Org = { ...existing, ...patch, id: existing.id };
    this.byId.set(id, updated);
    return updated;
  }

  /**
   * Every org, name-ordered.
   *
   * Platform-operator surface (support tooling, metrics) — NOT something a
   * tenant-facing endpoint should ever expose: it enumerates the customer list.
   */
  async listAll(): Promise<Org[]> {
    return [...this.byId.values()].sort((a, b) => a.name.localeCompare(b.name));
  }
}
