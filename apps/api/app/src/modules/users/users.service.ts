import { ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { v5 as uuidv5 } from 'uuid';
import { AppConfigService } from '../config/config.service.js';
import type { RosterImportResult, RosterRow } from './roster-import.js';
import { UsersRepository } from './users.repository.js';
import type { User, UserRole } from './users.types.js';

/** Loose email shape check — good enough to reject obviously-bad rows before hitting storage. */
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

/**
 * Namespace for deterministic user IDs derived from email — see
 * {@link deriveUserId}. Any fixed UUID works as a namespace under RFC 4122
 * §4.3; this one was generated once and pinned. Do NOT change this constant
 * — every existing user ID derived from an email is keyed to it.
 */
const USERS_NAMESPACE = 'b3e3d6d2-2c0a-4f7b-8a3d-5c1f2b0e7a91';

/**
 * Deterministically derive a user ID from an email address.
 *
 * UUIDv5 = SHA-1(namespace + name), formatted as a v5 UUID. Same email →
 * same ID, forever. Different emails → different IDs. Deterministic IDs mean a
 * user who is deleted and signs up again keeps their original id (and anything
 * attached to it).
 */
export function deriveUserId(email: string): string {
  return uuidv5(email.toLowerCase(), USERS_NAMESPACE);
}

@Injectable()
export class UsersService {
  private readonly logger = new Logger(UsersService.name);

  constructor(
    private readonly repo: UsersRepository,
    private readonly cfg: AppConfigService,
  ) {}

  /** Phase-1 role model: admin iff the email is on `auth.bootstrapAdminEmails`. */
  private roleFor(email: string): UserRole {
    return this.cfg.isAdminEmail(email) ? 'admin' : 'member';
  }

  findByEmail(email: string): Promise<User | null> {
    return this.repo.findByEmail(email);
  }

  async findById(id: string): Promise<User> {
    const user = await this.repo.findById(id);
    if (!user) throw new NotFoundException(`User ${id} not found`);
    return user;
  }

  /**
   * Like {@link findById} but returns `null` instead of throwing when the row is
   * absent. Used by the auth guard, which must tell "missing row" apart from
   * "row exists but deactivated".
   */
  findByIdOrNull(id: string): Promise<User | null> {
    return this.repo.findById(id);
  }

  /**
   * Self-healing user lookup keyed by JWT identity. If the row is missing but
   * the caller holds a valid JWT, recreate it from the JWT identity so a live
   * session survives an externally-deleted row. Also reconciles the role with
   * the current admin allowlist on every authenticated hit (so promoting an
   * email to admin in config takes effect without a DB edit).
   */
  async findOrRecreateForJwt(id: string, email: string): Promise<User> {
    const existing = await this.repo.findById(id);
    if (existing) return this.reconcileRole(existing);

    this.logger.warn(
      `User ${id} missing from storage but JWT was valid — recreating (email=${email}).`,
    );

    const now = new Date().toISOString();
    return this.repo.create({
      id,
      email: email.toLowerCase(),
      role: this.roleFor(email),
      // A valid JWT means they passed verify-otp at some point — restore active.
      status: 'active',
      createdAt: now,
      lastLoginAt: now,
    });
  }

  /**
   * The allowlist BOOTSTRAPS admins — it only ever elevates. Roles are
   * otherwise DB-authoritative: an admin promoted via PATCH /users/:id/role
   * must not be demoted back to member on their next sign-in just because
   * their email isn't on the bootstrap list.
   */
  private async reconcileRole(user: User): Promise<User> {
    if (user.role === 'admin' || !this.cfg.isAdminEmail(user.email)) return user;
    this.logger.log(`Bootstrapping admin role for allowlisted ${user.email}`);
    return (await this.repo.update(user.id, { role: 'admin' })) ?? user;
  }

  /**
   * Change a user's PLATFORM role (admin ⇄ member) — admin-only (route
   * guard), and never your own: self-demotion could lock the org out of
   * admin actions, and self-promotion is meaningless (you're already admin
   * to be calling this).
   */
  async setRole(actorId: string, userId: string, role: UserRole): Promise<User> {
    if (actorId === userId) {
      throw new ConflictException('You cannot change your own role — ask another admin');
    }
    const user = await this.findById(userId);
    if (user.role === role) return user;
    this.logger.log(`Role change by ${actorId}: ${user.email} ${user.role} → ${role}`);
    return (await this.repo.update(userId, { role })) ?? user;
  }

  /**
   * "Delete" a user from an admin's perspective — but NOT destructive.
   * Resets status to `pending`, the same state a fresh signup starts in
   * before their first OTP verification: they drop out of every
   * roster-driven page (`listAssignable` excludes `pending`), but nothing
   * about their row or data is touched. If they ever log back in,
   * `AuthService.verifyOtp`'s unconditional `markActive()` flips them
   * straight back to `active` and they reappear everywhere on their own —
   * there's no separate "restore" action, by design. Admin-only, never your
   * own, same reasoning as {@link setRole}.
   */
  async removeUser(actorId: string, userId: string): Promise<User> {
    if (actorId === userId) {
      throw new ConflictException('You cannot remove your own account — ask another admin');
    }
    const updated = await this.repo.update(userId, { status: 'pending' });
    if (!updated) throw new NotFoundException(`User ${userId} not found`);
    this.logger.log(`Removed (reset to pending) by ${actorId}: ${updated.email}`);
    return updated;
  }

  /** All active teammates. */
  listActive(): Promise<User[]> {
    return this.repo.listActive();
  }

  /** Everyone assignable — active teammates plus invited-but-not-yet-onboarded ones. */
  listAssignable(): Promise<User[]> {
    return this.repo.listAssignable();
  }

  /** Full roster for the admin Team page — active + invited + deactivated. */
  listForAdmin(): Promise<User[]> {
    return this.repo.listForAdmin();
  }

  /**
   * Ids of active platform admins — the recipients for team-wide notifications
   * (e.g. a blocked task). Deactivated/invited admins are excluded: no point
   * notifying someone who can't sign in.
   */
  async listActiveAdminIds(): Promise<string[]> {
    const roster = await this.repo.listForAdmin();
    return roster.filter((u) => u.role === 'admin' && u.status === 'active').map((u) => u.id);
  }

  /**
   * Add a teammate to the roster so they can be assigned work before they've
   * ever signed in. Creates a row at the deterministic id for `email` with
   * status `invited`. Enforces the domain allowlist and rejects duplicates.
   */
  async inviteUser(email: string, profile: { name?: string } = {}): Promise<User> {
    const normalized = email.trim().toLowerCase();
    if (!this.cfg.isEmailDomainAllowed(normalized)) {
      throw new ConflictException(
        `Email domain is not on the allowlist — cannot invite "${email}".`,
      );
    }
    const existing = await this.repo.findByEmail(normalized);
    if (existing) {
      const msg =
        existing.status === 'deactivated'
          ? `${normalized} was deactivated — reactivate them instead of re-inviting.`
          : existing.status === 'invited'
            ? `${normalized} has already been invited.`
            : `${normalized} is already on the team.`;
      throw new ConflictException(msg);
    }
    const now = new Date().toISOString();
    return this.repo.create({
      id: deriveUserId(normalized),
      email: normalized,
      role: this.roleFor(normalized),
      status: 'invited',
      createdAt: now,
      ...(profile.name?.trim() ? { name: profile.name.trim() } : {}),
    });
  }

  /**
   * Bulk roster import — the multi-row counterpart to {@link inviteUser}. Each
   * valid row is invited (created with status `invited`); a `role: 'admin'` cell
   * elevates that user after creation. A row whose user already exists is
   * recorded as `skipped`, not an error. Reporting lines are NOT set here — the
   * roster file is just email/name/role; managers are assigned later in the UI.
   *
   * Every row's outcome is reported back so the admin sees exactly what landed,
   * what was already there, and what failed — nothing is silently dropped.
   */
  async importRoster(actorId: string, rows: RosterRow[]): Promise<RosterImportResult> {
    const created: string[] = [];
    const skipped: { email: string; reason: string }[] = [];
    const errors: { row: number; email?: string; reason: string }[] = [];

    for (let i = 0; i < rows.length; i++) {
      const raw = rows[i];
      // Report the file line the admin sees (title/blank lines counted), or the
      // row index for pre-structured JSON rows that carry no line number.
      const rowNo = raw.line ?? i + 1;
      const email = (raw.email ?? '').trim().toLowerCase();
      if (!EMAIL_RE.test(email)) {
        errors.push({ row: rowNo, email: raw.email, reason: 'Invalid email address' });
        continue;
      }
      try {
        const user = await this.inviteUser(email, { name: raw.name });
        created.push(email);
        if (raw.role === 'admin' && user.id !== actorId) {
          await this.setRole(actorId, user.id, 'admin').catch((err: unknown) =>
            errors.push({
              row: rowNo,
              email,
              reason: `Invited, but role not set: ${(err as Error).message}`,
            }),
          );
        }
      } catch (err) {
        // Already on the roster (or domain-blocked) — record why, not an error.
        const existing = await this.repo.findByEmail(email);
        if (existing) {
          skipped.push({ email, reason: (err as Error).message });
        } else {
          errors.push({ row: rowNo, email, reason: (err as Error).message });
        }
      }
    }

    this.logger.log(
      `Roster import by ${actorId}: ${created.length} created, ${skipped.length} skipped, ${errors.length} errors (of ${rows.length} rows)`,
    );
    return { totalRows: rows.length, created, skipped, errors };
  }

  async ensureUser(email: string): Promise<User> {
    const existing = await this.repo.findByEmail(email);
    if (existing) return existing;
    return this.repo.create({
      id: deriveUserId(email),
      email: email.toLowerCase(),
      role: this.roleFor(email),
      status: 'pending',
      createdAt: new Date().toISOString(),
    });
  }

  async markActive(id: string): Promise<User> {
    const updated = await this.repo.update(id, {
      status: 'active',
      lastLoginAt: new Date().toISOString(),
    });
    if (!updated) throw new NotFoundException(`User ${id} not found`);
    return updated;
  }

  /**
   * Patch the user's editable profile fields (display name, avatar). Identity
   * fields (`id`, `email`, `status`, `role`) are NOT patchable here. `undefined`
   * fields are stripped so a spread can't wipe previously-set values. An empty
   * `avatarDataUrl` is the "remove my photo" signal.
   */
  async updateProfile(id: string, patch: { name?: string; avatarDataUrl?: string }): Promise<User> {
    const cleaned: Partial<Pick<User, 'name' | 'avatarDataUrl'>> = {};
    if (patch.name !== undefined) cleaned.name = patch.name;
    if (patch.avatarDataUrl !== undefined) {
      cleaned.avatarDataUrl = patch.avatarDataUrl === '' ? undefined : patch.avatarDataUrl;
    }
    const updated = await this.repo.update(id, cleaned);
    if (!updated) throw new NotFoundException(`User ${id} not found`);
    return updated;
  }

  /** Hard-delete a user row. */
  async deleteUser(id: string): Promise<void> {
    const ok = await this.repo.delete(id);
    if (!ok) throw new NotFoundException(`User ${id} not found`);
  }

  /**
   * Deactivate a user — the reversible alternative to {@link deleteUser}. Keeps
   * the row but flips `status` to `deactivated`, which the auth guard and OTP
   * login both reject, so access is cut immediately.
   */
  async deactivateUser(id: string): Promise<User> {
    const updated = await this.repo.update(id, {
      status: 'deactivated',
      deactivatedAt: new Date().toISOString(),
    });
    if (!updated) throw new NotFoundException(`User ${id} not found`);
    return updated;
  }

  /** Reactivate a previously-deactivated user, restoring access. */
  async reactivateUser(id: string): Promise<User> {
    const updated = await this.repo.update(id, { status: 'active' });
    if (!updated) throw new NotFoundException(`User ${id} not found`);
    return updated;
  }

  /** Mark the user as having finished (or skipped) the onboarding wizard. */
  async completeOnboarding(id: string): Promise<User> {
    const updated = await this.repo.update(id, {
      onboardingCompletedAt: new Date().toISOString(),
    });
    if (!updated) throw new NotFoundException(`User ${id} not found`);
    return updated;
  }

  /** Mark the user as having finished (or skipped) the first-run product tour. */
  async completeTutorial(id: string): Promise<User> {
    const updated = await this.repo.update(id, {
      tutorialCompletedAt: new Date().toISOString(),
    });
    if (!updated) throw new NotFoundException(`User ${id} not found`);
    return updated;
  }

  // ── reporting hierarchy ─────────────────────────────────────────────────

  /**
   * Set (or clear, with `null`) who a user reports to. Rejects a self-assignment
   * and any assignment that would create a cycle (walks up from the proposed
   * manager; if that walk reaches back to `targetUserId`, the assignment would
   * make someone their own descendant's report).
   */
  async setManager(targetUserId: string, managerId: string | null): Promise<User> {
    await this.findById(targetUserId); // 404s if the target doesn't exist

    if (managerId !== null) {
      if (managerId === targetUserId) {
        throw new ConflictException('A user cannot be their own manager');
      }
      await this.findById(managerId); // 404s if the proposed manager doesn't exist

      const seen = new Set<string>();
      let cur: string | null = managerId;
      while (cur) {
        if (cur === targetUserId) {
          throw new ConflictException(
            `Cannot set ${managerId} as the manager for ${targetUserId} — it would create a ` +
              'reporting cycle',
          );
        }
        if (seen.has(cur)) break; // defensive: stop rather than loop forever on pre-existing bad data
        seen.add(cur);
        const ancestor = await this.repo.findById(cur);
        cur = ancestor?.managerId ?? null;
      }
    }

    const updated = await this.repo.update(targetUserId, { managerId });
    if (!updated) throw new NotFoundException(`User ${targetUserId} not found`);
    this.logger.log(`Manager for ${targetUserId} set to ${managerId ?? '(none)'}`);
    return updated;
  }

  /** Everyone whose manager is this user (solid-line reports, one level down). */
  listDirectReports(managerId: string): Promise<User[]> {
    return this.repo.listDirectReports(managerId);
  }

  /**
   * How many people sit under this user in the reporting chain, at any depth.
   * Loads the full roster once and walks the tree in memory rather than
   * issuing a query per level — the roster is small enough (tens to low
   * hundreds) that this is simpler and cheaper than a recursive DB traversal.
   */
  async getSubtreeCount(id: string): Promise<number> {
    const all = await this.repo.listForAdmin();
    const childrenOf = new Map<string, string[]>();
    for (const u of all) {
      if (u.managerId) {
        const arr = childrenOf.get(u.managerId) ?? [];
        arr.push(u.id);
        childrenOf.set(u.managerId, arr);
      }
    }
    let count = 0;
    const stack = [...(childrenOf.get(id) ?? [])];
    while (stack.length > 0) {
      const cur = stack.pop() as string;
      count += 1;
      stack.push(...(childrenOf.get(cur) ?? []));
    }
    return count;
  }
}
