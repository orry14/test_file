import { Injectable } from '@nestjs/common';
import { deriveMembershipId, type MemberStatus, type OrgMembership } from './orgs.types.js';

/**
 * Default in-memory implementation of the memberships repository contract.
 * Production overrides this provider with `PostgresMembershipsRepository` (see
 * orgs.module.ts).
 *
 * This is the roster: which humans are in which org, as what. Every method
 * except {@link listForUser} names an org explicitly, because ORG_MEMBER is a
 * tenant-scoped doc type and the Postgres implementation additionally confines
 * each of them to the caller's active scope.
 */
@Injectable()
export class MembershipsRepository {
  /** Keyed by the deterministic `${orgId}:${userId}` id. */
  private readonly byId = new Map<string, OrgMembership>();

  /** The hot path: resolve "who is this caller, here?" on every request. */
  async findByOrgAndUser(orgId: string, userId: string): Promise<OrgMembership | null> {
    return this.byId.get(deriveMembershipId(orgId, userId)) ?? null;
  }

  async findById(id: string): Promise<OrgMembership | null> {
    return this.byId.get(id) ?? null;
  }

  /** One org's roster, optionally narrowed to a status. Email-ordered. */
  async listForOrg(orgId: string, status?: MemberStatus): Promise<OrgMembership[]> {
    return [...this.byId.values()]
      .filter((m) => m.orgId === orgId && (status === undefined || m.status === status))
      .sort((a, b) => a.email.localeCompare(b.email));
  }

  /**
   * Every org this person belongs to — the org switcher.
   *
   * The one deliberately cross-tenant read in this module; see the Postgres
   * implementation for how that is done safely and why it needs an explicit
   * escape hatch there.
   */
  async listForUser(userId: string): Promise<OrgMembership[]> {
    return [...this.byId.values()]
      .filter((m) => m.userId === userId)
      .sort((a, b) => a.orgId.localeCompare(b.orgId));
  }

  async create(membership: OrgMembership): Promise<OrgMembership> {
    const stored: OrgMembership = {
      ...membership,
      // Never trust a caller-supplied id: the id IS the (org, user) pair, and a
      // mismatched one would make the row unfindable by the path that matters.
      id: deriveMembershipId(membership.orgId, membership.userId),
      email: membership.email.toLowerCase(),
    };
    this.byId.set(stored.id, stored);
    return stored;
  }

  async update(id: string, patch: Partial<OrgMembership>): Promise<OrgMembership | null> {
    const existing = this.byId.get(id);
    if (!existing) return null;
    // id / orgId / userId are the identity of the row — a patch may not move a
    // membership to another org or person.
    const updated: OrgMembership = {
      ...existing,
      ...patch,
      id: existing.id,
      orgId: existing.orgId,
      userId: existing.userId,
    };
    this.byId.set(id, updated);
    return updated;
  }

  /** Seats in use — checked against `Org.seatLimit` before a join or invite accept. */
  async countActiveForOrg(orgId: string): Promise<number> {
    return (await this.listForOrg(orgId, 'active')).length;
  }
}
