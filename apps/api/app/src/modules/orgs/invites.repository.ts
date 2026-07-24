import { Injectable } from '@nestjs/common';
import type { Invite } from './orgs.types.js';

/** An invite is redeemable only while it is neither accepted nor revoked nor expired. */
function isPending(invite: Invite, now: string): boolean {
  return !invite.acceptedAt && !invite.revokedAt && invite.expiresAt > now;
}

/**
 * Default in-memory implementation of the invites repository contract.
 * Production overrides this provider with `PostgresInvitesRepository` (see
 * orgs.module.ts).
 *
 * Invites are tenant-scoped documents (`pk = orgId`), with one exception baked
 * into the redemption flow: {@link findByTokenHash} runs before we know which
 * org the token belongs to — see the Postgres implementation.
 */
@Injectable()
export class InvitesRepository {
  private readonly byId = new Map<string, Invite>();

  /**
   * Redemption lookup. Takes the SHA-256 of the token the recipient presented —
   * the plaintext is never stored, so a database leak yields no usable invites.
   *
   * Returns the row whatever state it is in (accepted, revoked, expired) rather
   * than filtering: the caller has to distinguish "no such invite" from "already
   * used" to give a sensible error, and hiding the difference here would force
   * it to guess.
   */
  async findByTokenHash(tokenHash: string): Promise<Invite | null> {
    return [...this.byId.values()].find((i) => i.tokenHash === tokenHash) ?? null;
  }

  async findById(id: string): Promise<Invite | null> {
    return this.byId.get(id) ?? null;
  }

  /** Outstanding invites for the admin's roster page, newest first. */
  async listPendingForOrg(orgId: string, now = new Date().toISOString()): Promise<Invite[]> {
    return [...this.byId.values()]
      .filter((i) => i.orgId === orgId && isPending(i, now))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  /**
   * The duplicate guard: is this address already invited to this org? Scoped to
   * one org on purpose — the same person being invited to two orgs at once is
   * normal, not a conflict.
   */
  async findPendingByEmail(
    orgId: string,
    email: string,
    now = new Date().toISOString(),
  ): Promise<Invite | null> {
    const needle = email.toLowerCase();
    return (await this.listPendingForOrg(orgId, now)).find((i) => i.email === needle) ?? null;
  }

  async create(invite: Invite): Promise<Invite> {
    const stored: Invite = { ...invite, email: invite.email.toLowerCase() };
    this.byId.set(stored.id, stored);
    return stored;
  }

  async update(id: string, patch: Partial<Invite>): Promise<Invite | null> {
    const existing = this.byId.get(id);
    if (!existing) return null;
    // The org an invite belongs to is its partition; a patch may not move it.
    const updated: Invite = { ...existing, ...patch, id: existing.id, orgId: existing.orgId };
    this.byId.set(id, updated);
    return updated;
  }
}
