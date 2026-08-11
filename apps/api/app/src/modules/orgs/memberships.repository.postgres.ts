import { Injectable } from '@nestjs/common';
import { PostgresBaseRepository } from '../postgres/postgres-base.repository.js';
import { DOC_TYPE } from '../storage/doc-types.js';
import { MembershipsRepository } from './memberships.repository.js';
import {
  deriveMembershipId,
  parseMembershipId,
  type MemberStatus,
  type OrgMembership,
} from './orgs.types.js';

/**
 * Postgres-backed memberships repository.
 *
 *   pk   = orgId — one partition holds an org's entire roster, so listing or
 *          counting the roster never touches another tenant's rows
 *   id   = `${orgId}:${userId}` (deterministic — see deriveMembershipId)
 *   type = 'org_member' — TENANT-SCOPED
 *
 * Because ORG_MEMBER is tenant-scoped, PostgresBaseRepository pins every
 * statement below to the caller's active org and throws if there isn't one. The
 * `orgId` arguments these methods take are therefore a *narrowing* within the
 * scope, never the thing that provides isolation: passing another org's id from
 * a scoped request returns nothing rather than that org's data.
 */
@Injectable()
export class PostgresMembershipsRepository extends MembershipsRepository {
  constructor(private readonly base: PostgresBaseRepository) {
    super();
  }

  override async findByOrgAndUser(orgId: string, userId: string): Promise<OrgMembership | null> {
    // The payoff of the deterministic id: the per-request "who is this caller
    // here?" lookup is a single point read, no query, no index scan.
    return this.base.pointRead<OrgMembership>(
      DOC_TYPE.ORG_MEMBER,
      deriveMembershipId(orgId, userId),
      orgId,
    );
  }

  override async findById(id: string): Promise<OrgMembership | null> {
    // The id encodes its own partition key, so this stays a point read too.
    const parts = parseMembershipId(id);
    if (!parts) return null;
    return this.base.pointRead<OrgMembership>(DOC_TYPE.ORG_MEMBER, id, parts.orgId);
  }

  override async listForOrg(orgId: string, status?: MemberStatus): Promise<OrgMembership[]> {
    const clauses = ['type = $1', `doc->>'orgId' = $2`];
    const params: unknown[] = [DOC_TYPE.ORG_MEMBER, orgId];
    if (status !== undefined) {
      params.push(status);
      clauses.push(`doc->>'status' = $${params.length}`);
    }
    return this.base.queryDocs<OrgMembership>(clauses.join(' AND '), params, {
      orderBy: `doc->>'email'`,
    });
  }

  /**
   * ╔══════════════════════════════════════════════════════════════════════╗
   * ║ THE ONLY CROSS-ORG READ IN THIS MODULE. Read this before adding one. ║
   * ╚══════════════════════════════════════════════════════════════════════╝
   *
   * "Which orgs does this person belong to?" is, by definition, a question that
   * spans tenants — it powers the org switcher and the post-login "where am I
   * going?" decision, both of which happen when the answer is precisely what we
   * do not yet know. There is no scope to run it in.
   *
   * It is safe for exactly one reason: the predicate is `userId = <the
   * authenticated user>`, so the blast radius is the caller's OWN membership
   * rows. It returns nothing about anybody else in any org. That property is
   * load-bearing — a future "list everyone with this email domain" written this
   * way would be a cross-tenant leak, not a variation on this method.
   *
   * `runUnscoped()` is deliberately NOT used here: it means "the GLOBAL_ORG
   * partition", not "every partition", so it would silently return zero rows for
   * tenant-scoped documents. The hole has to be opened at the query itself,
   * where it is one statement wide instead of an entire async subtree.
   */
  override async listForUser(userId: string): Promise<OrgMembership[]> {
    return this.base.queryDocsAcrossOrgs<OrgMembership>(
      'org switcher: a person belongs to many orgs, and this runs before one is chosen; ' +
        'restricted to the membership rows of the one authenticated user',
      `type = $1 AND doc->>'userId' = $2`,
      [DOC_TYPE.ORG_MEMBER, userId],
      { orderBy: `doc->>'orgId'` },
    );
  }

  override async create(membership: OrgMembership): Promise<OrgMembership> {
    const stored: OrgMembership = {
      ...membership,
      id: deriveMembershipId(membership.orgId, membership.userId),
      email: membership.email.toLowerCase(),
    };
    return this.base.upsert(DOC_TYPE.ORG_MEMBER, stored.orgId, stored);
  }

  override async update(id: string, patch: Partial<OrgMembership>): Promise<OrgMembership | null> {
    const existing = await this.findById(id);
    if (!existing) return null;
    const merged: OrgMembership = {
      ...existing,
      ...patch,
      id: existing.id,
      orgId: existing.orgId,
      userId: existing.userId,
    };
    return this.base.upsert(DOC_TYPE.ORG_MEMBER, existing.orgId, merged);
  }

  override async countActiveForOrg(orgId: string): Promise<number> {
    return this.base.count(`type = $1 AND doc->>'orgId' = $2 AND doc->>'status' = $3`, [
      DOC_TYPE.ORG_MEMBER,
      orgId,
      'active',
    ]);
  }
}
