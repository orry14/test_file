import { Injectable } from '@nestjs/common';
import { PostgresBaseRepository } from '../postgres/postgres-base.repository.js';
import { DOC_TYPE } from '../storage/doc-types.js';
import { InvitesRepository } from './invites.repository.js';
import type { Invite } from './orgs.types.js';

/**
 * Postgres-backed invites repository.
 *
 *   pk   = orgId — an org's outstanding invites are one partition
 *   id   = random uuid (unlike memberships, an invite has no natural key: the
 *          same address can be invited, revoked and invited again)
 *   type = 'invite' — TENANT-SCOPED
 *
 * Everything here runs inside the caller's org scope except {@link findByTokenHash},
 * which cannot — see its comment.
 */
@Injectable()
export class PostgresInvitesRepository extends InvitesRepository {
  constructor(private readonly base: PostgresBaseRepository) {
    super();
  }

  /**
   * The second (and last) cross-tenant read in this module, for the same
   * structural reason as MembershipsRepository.listForUser: an invite link is
   * redeemed by an anonymous, pre-auth request that carries a token and nothing
   * else. The org it belongs to is the *answer*, so it cannot also be the input.
   *
   * Safe because the predicate is a SHA-256 of a random token: an attacker who
   * can guess one has already defeated the invite system, and a caller who
   * cannot guess one learns nothing. Note this returns at most a single invite
   * — the row it identifies — never a listing.
   */
  override async findByTokenHash(tokenHash: string): Promise<Invite | null> {
    const rows = await this.base.queryDocsAcrossOrgs<Invite>(
      'invite redemption is pre-auth: the token is the only input and the org is what it resolves to',
      `type = $1 AND doc->>'tokenHash' = $2`,
      [DOC_TYPE.INVITE, tokenHash],
      { limit: 1 },
    );
    return rows[0] ?? null;
  }

  /**
   * By id within the current tenant. An invite id alone does not encode its
   * partition, so this is a query rather than a point read — but it is still
   * confined to the caller's org, so an id belonging to another tenant simply
   * resolves to null.
   */
  override async findById(id: string): Promise<Invite | null> {
    const rows = await this.base.queryDocs<Invite>(`type = $1 AND id = $2`, [DOC_TYPE.INVITE, id], {
      limit: 1,
    });
    return rows[0] ?? null;
  }

  override async listPendingForOrg(
    orgId: string,
    now = new Date().toISOString(),
  ): Promise<Invite[]> {
    // "Pending" is the absence of an end state plus a future expiry. Comparing
    // the ISO strings works because they are UTC and fixed-width, which is why
    // every timestamp in this codebase is stored that way.
    return this.base.queryDocs<Invite>(
      `type = $1 AND doc->>'orgId' = $2
         AND (doc->>'acceptedAt') IS NULL AND (doc->>'revokedAt') IS NULL
         AND doc->>'expiresAt' > $3`,
      [DOC_TYPE.INVITE, orgId, now],
      { orderBy: `doc->>'createdAt' DESC` },
    );
  }

  override async findPendingByEmail(
    orgId: string,
    email: string,
    now = new Date().toISOString(),
  ): Promise<Invite | null> {
    const rows = await this.base.queryDocs<Invite>(
      `type = $1 AND doc->>'orgId' = $2 AND doc->>'email' = $3
         AND (doc->>'acceptedAt') IS NULL AND (doc->>'revokedAt') IS NULL
         AND doc->>'expiresAt' > $4`,
      [DOC_TYPE.INVITE, orgId, email.toLowerCase(), now],
      { orderBy: `doc->>'createdAt' DESC`, limit: 1 },
    );
    return rows[0] ?? null;
  }

  override async create(invite: Invite): Promise<Invite> {
    const stored: Invite = { ...invite, email: invite.email.toLowerCase() };
    return this.base.upsert(DOC_TYPE.INVITE, stored.orgId, stored);
  }

  /**
   * Note for the redemption flow: this is a tenant-scoped WRITE, so it must run
   * inside `runInOrg(invite.orgId, …)`. The pre-auth handler that just resolved
   * the token via {@link findByTokenHash} therefore has to enter that org's scope
   * before marking the invite accepted — the base repository refuses the write
   * otherwise rather than parking the row in the global partition.
   */
  override async update(id: string, patch: Partial<Invite>): Promise<Invite | null> {
    const existing = await this.findById(id);
    if (!existing) return null;
    const merged: Invite = { ...existing, ...patch, id: existing.id, orgId: existing.orgId };
    return this.base.upsert(DOC_TYPE.INVITE, existing.orgId, merged);
  }
}
