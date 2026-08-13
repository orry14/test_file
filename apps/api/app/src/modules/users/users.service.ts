import {
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { v5 as uuidv5 } from 'uuid';
import { currentOrgContextOrNull, GLOBAL_ORG } from '../../common/context/org-context.js';
import { AppConfigService } from '../config/config.service.js';
import { InvitesRepository } from '../orgs/invites.repository.js';
import { MembershipsRepository } from '../orgs/memberships.repository.js';
import { OrgsRepository } from '../orgs/orgs.repository.js';
import type { OrgMembership } from '../orgs/orgs.types.js';
import { seatLimitMessage, seatUsage, type SeatUsage } from '../orgs/seats.js';
import type { RosterImportResult, RosterRow } from './roster-import.js';
import { USER_EVENTS, type UserRenamedEvent } from './users.events.js';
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

/**
 * Present a roster row through its membership in the CURRENT org: the admin
 * badge follows the per-org membership role (owner/admin → admin), not the
 * legacy global `User.role` that authorization no longer consults, and the
 * status reflects this org so a member only invited here never reads as active.
 * `User.role` is `admin | member`, so an owner collapses to `admin` for display.
 */
function withOrgMembership(u: User, m: OrgMembership | undefined): User {
  if (!m) return u;
  const role: UserRole = m.role === 'member' ? 'member' : 'admin';
  const status = m.status === 'invited' && u.status !== 'invited' ? 'invited' : u.status;
  return u.role === role && u.status === status ? u : { ...u, role, status };
}

@Injectable()
export class UsersService {
  private readonly logger = new Logger(UsersService.name);

  constructor(
    private readonly repo: UsersRepository,
    private readonly cfg: AppConfigService,
    // Optional so unit tests (and the pre-org seed tools) can construct the
    // service without the orgs domain. In the running app the module always
    // provides it — and the roster methods below fail CLOSED without it, so
    // "optional" never degrades into "global roster for everyone".
    @Optional() private readonly memberships?: MembershipsRepository,
    @Optional() private readonly invites?: InvitesRepository,
    @Optional() private readonly orgs?: OrgsRepository,
    @Optional() private readonly events?: EventEmitter2,
  ) {}

  /**
   * Seats in use right now, or null when the orgs domain isn't wired (the seed
   * tools construct this service without it).
   *
   * Both roster doors below go through here rather than counting for
   * themselves, so they can never disagree with the invite endpoint — or with
   * `pnpm org:seats`, which prints the same numbers from the same function.
   */
  private async seats(): Promise<{ usage: SeatUsage; orgName: string } | null> {
    const ctx = currentOrgContextOrNull();
    if (!ctx || ctx.orgId === GLOBAL_ORG || !this.memberships || !this.invites || !this.orgs) {
      return null;
    }
    const org = await this.orgs.findById(ctx.orgId);
    if (!org) return null;
    return {
      usage: seatUsage(
        await this.memberships.listForOrg(ctx.orgId),
        await this.invites.listPendingForOrg(ctx.orgId),
        org.seatLimit,
      ),
      orgName: org.name,
    };
  }

  /**
   * The current org's roster, as a userId → membership map.
   *
   * Every user-listing endpoint routes through here, because USER is a GLOBAL
   * doc type: one row per human, shared by every org they belong to. The
   * ambient org scope that protects tenant-scoped documents does nothing for
   * users, so without this intersection any signed-in caller — even one holding
   * only an identity token — would read the entire platform's user table. That
   * is the one cross-tenant leak the storage layer cannot close by itself,
   * which is why it is closed here, in one place, rather than per-route.
   */
  private async orgMemberships(): Promise<Map<string, OrgMembership>> {
    const ctx = currentOrgContextOrNull();
    if (!ctx || ctx.orgId === GLOBAL_ORG || !this.memberships) {
      throw new ForbiddenException(
        'The roster is org-scoped — switch into an organization first (POST /api/auth/switch-org).',
      );
    }
    const rows = await this.memberships.listForOrg(ctx.orgId);
    return new Map(rows.map((m) => [m.userId, m]));
  }

  /** Phase-1 role model: admin iff the email is on `auth.bootstrapAdminEmails`. */
  private roleFor(email: string): UserRole {
    return this.cfg.isAdminEmail(email) ? 'admin' : 'member';
  }

  findByEmail(email: string): Promise<User | null> {
    return this.repo.findByEmail(email);
  }

  /** Read-only roster for the desktop People view (device door, staff only). */
  listOrgMemberships(orgId: string) {
    if (!this.memberships) return Promise.resolve([]);
    return this.memberships.listForOrg(orgId);
  }

  /** Ids that have opted out of peer visibility — one read, not one per member. */
  async listHiddenFromPeers(): Promise<Set<string>> {
    return this.repo.listHiddenFromPeerIds();
  }

  /** Many users at once — one round trip instead of one per id. */
  async findManyByIds(ids: string[]): Promise<Map<string, User>> {
    const rows = await this.repo.findByIds(ids);
    return new Map(rows.map((u) => [u.id, u]));
  }

  /** Admin-only: hide or unhide someone from their teammates. */
  async setHiddenFromPeers(targetUserId: string, hidden: boolean): Promise<User> {
    const user = await this.findById(targetUserId);
    const saved = await this.repo.update(user.id, { hideFromPeers: hidden });
    if (!saved) throw new NotFoundException(`User ${targetUserId} not found`);
    return saved;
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
   * straight back to `active` and they reappear on the roster on their own —
   * there's no separate "restore" action, by design. Team staffing does NOT
   * survive: both doors call `TeamsService.removeUserFromRoster`, which
   * unstaffs on top of this flip. Admin-only, never your own, same reasoning
   * as {@link setRole}.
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

  /** All active teammates IN THE CURRENT ORG. */
  async listActive(): Promise<User[]> {
    const members = await this.orgMemberships();
    const users = await this.repo.listActive();
    return users.filter((u) => {
      const m = members.get(u.id);
      return m !== undefined && m.status === 'active';
    });
  }

  /** Everyone assignable in the current org — active plus invited-but-not-yet-onboarded. */
  async listAssignable(): Promise<User[]> {
    const members = await this.orgMemberships();
    const users = await this.repo.listAssignable();
    return users
      .filter((u) => {
        const m = members.get(u.id);
        return m !== undefined && m.status !== 'deactivated';
      })
      .map((u) => {
        // The MEMBERSHIP is the org-scoped truth for both status and role:
        // someone active in another org but only invited here must read as
        // invited here, and their admin badge follows THIS org's membership,
        // not the legacy global `User.role` that authorization ignores.
        const m = members.get(u.id);
        return withOrgMembership(u, m);
      });
  }

  /** Full roster for the admin Team page — the current org's members in every status. */
  async listForAdmin(): Promise<User[]> {
    const members = await this.orgMemberships();
    const users = await this.repo.listForAdmin();
    return users
      .filter((u) => members.has(u.id))
      .map((u) => withOrgMembership(u, members.get(u.id)));
  }

  /**
   * Ids of the current org's active staff (owners + admins) — the recipients
   * for org-wide notifications (e.g. a blocked task). Reads the MEMBERSHIP
   * role, not the legacy global `User.role`: the same person can be an admin
   * here and a plain member elsewhere, and a notification about this org's
   * work must follow this org's hierarchy.
   */
  async listActiveAdminIds(): Promise<string[]> {
    const members = await this.orgMemberships();
    return [...members.values()]
      .filter((m) => m.status === 'active' && (m.role === 'owner' || m.role === 'admin'))
      .map((m) => m.userId);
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
   * Put one person on THIS org's roster — what `POST /users/invite` calls, and
   * the single-row twin of {@link importRoster}.
   *
   * {@link inviteUser} alone is not enough and used to be all this endpoint
   * did. USER is a global doc type, so creating the user row put nobody in an
   * org: the person never appeared on the roster, could not be assigned, and
   * surfaced only if they later signed in from an auto-join domain. The
   * membership write below is what actually adds them.
   *
   * Someone who already exists globally (they belong to another org, or signed
   * in before) is reused rather than rejected — the duplicate that matters
   * under multi-tenancy is the membership in THIS org, exactly as the bulk
   * import treats it.
   */
  async addToRoster(
    email: string,
    profile: { name?: string; role?: 'admin' | 'member' } = {},
  ): Promise<User> {
    const orgRoster = await this.orgMemberships();
    const ctx = currentOrgContextOrNull();
    const normalized = email.trim().toLowerCase();
    if (!EMAIL_RE.test(normalized)) {
      throw new ConflictException(`"${email}" is not an email address.`);
    }

    const seats = await this.seats();
    if (seats && seats.usage.used + 1 > seats.usage.limit) {
      throw new ConflictException(seatLimitMessage(seats.orgName, seats.usage, 1));
    }

    let user = await this.repo.findByEmail(normalized);
    if (user && orgRoster.has(user.id)) {
      const status = orgRoster.get(user.id)?.status;
      throw new ConflictException(
        status === 'deactivated'
          ? `${normalized} was deactivated — reactivate them instead of re-adding.`
          : `${normalized} is already on this organization's roster.`,
      );
    }
    if (!user) user = await this.inviteUser(normalized, profile);

    if (this.memberships && ctx) {
      await this.memberships.create({
        id: '', // repository derives the deterministic `${orgId}:${userId}` id
        orgId: ctx.orgId,
        userId: user.id,
        email: user.email,
        role: profile.role === 'admin' ? 'admin' : 'member',
        status: 'invited',
        joinedAt: new Date().toISOString(),
        tokenVersion: 1,
        ...(profile.name?.trim() ? { displayName: profile.name.trim() } : {}),
      });
    }
    return user;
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
    // The import is org-scoped: a row lands somebody on THIS org's roster, so
    // resolving the tenant up front also makes an identity-token call fail
    // before any row is processed rather than after the first write.
    const orgRoster = await this.orgMemberships();
    const ctx = currentOrgContextOrNull();

    // Seats are counted once and then spent down as rows land. A file that runs
    // past the limit imports everyone it can and reports the rest as per-row
    // errors — the same way a bad address is handled — rather than aborting:
    // rejecting all 200 rows because the last 3 overflow loses the 197 that
    // fit, and the admin has no way to tell which 3 to remove.
    const seats = await this.seats();
    let budget = seats ? seats.usage.free : Number.POSITIVE_INFINITY;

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
        // A person may already EXIST globally (they belong to another org, or
        // signed in before) — that is not a duplicate. The duplicate check that
        // matters under multi-tenancy is the MEMBERSHIP in this org.
        let user = await this.repo.findByEmail(email);
        const isNewUser = !user;

        // Someone already on this org's roster costs nothing and is skipped
        // before the seat is charged. Checked ahead of the user-row write so an
        // out-of-seats file doesn't leave orphan user docs behind: a brand new
        // person is never on the roster, so this reads the same either way.
        if (user && orgRoster.has(user.id)) {
          skipped.push({ email, reason: 'Already a member of this organization' });
          continue;
        }
        if (budget < 1) {
          errors.push({
            row: rowNo,
            email,
            reason: `No seats left — ${seats?.orgName ?? 'this organization'} is full at ${seats?.usage.limit} seat(s). Everyone above was imported.`,
          });
          continue;
        }

        if (!user) user = await this.inviteUser(email, { name: raw.name });

        if (this.memberships && ctx) {
          const membership = await this.memberships.create({
            id: '', // repository derives the deterministic `${orgId}:${userId}` id
            orgId: ctx.orgId,
            userId: user.id,
            email: user.email,
            role: raw.role === 'admin' ? 'admin' : 'member',
            status: 'invited',
            joinedAt: new Date().toISOString(),
            tokenVersion: 1,
            ...(raw.name?.trim() ? { displayName: raw.name.trim() } : {}),
          });
          orgRoster.set(user.id, membership);
          budget -= 1;
        }
        created.push(email);
        if (isNewUser) {
          // Keep the legacy global-role field roughly in step for old readers;
          // authorization no longer consults it, the membership role above is
          // what counts.
          if (raw.role === 'admin' && user.id !== actorId) {
            await this.repo.update(user.id, { role: 'admin' }).catch(() => undefined);
          }
        }
      } catch (err) {
        errors.push({ row: rowNo, email, reason: (err as Error).message });
      }
    }

    // Second pass — reporting lines. Runs after every row so a manager listed
    // later in the file (or already on the roster) still resolves. Each failure
    // is a per-row error, never an abort: an org chart with one bad edge is an
    // org chart with 34 good ones.
    for (let i = 0; i < rows.length; i++) {
      const raw = rows[i];
      const rowNo = raw.line ?? i + 1;
      const managerEmail = (raw.manager ?? '').trim().toLowerCase();
      if (!managerEmail) continue;
      const email = (raw.email ?? '').trim().toLowerCase();
      if (!EMAIL_RE.test(email)) continue; // already reported above
      try {
        const person = await this.repo.findByEmail(email);
        const manager = await this.repo.findByEmail(managerEmail);
        if (!person) continue; // row failed above; already reported
        if (!manager) {
          errors.push({
            row: rowNo,
            email,
            reason: `Manager "${managerEmail}" is not on the roster — add them to the file or assign later`,
          });
          continue;
        }
        // setManager owns the self-management and reporting-cycle rejections;
        // surface its message per row rather than duplicating the checks here.
        await this.setManager(person.id, manager.id);
      } catch (err) {
        errors.push({ row: rowNo, email, reason: `Manager not set: ${(err as Error).message}` });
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
    if (cleaned.name) {
      // Ropeteam keeps a denormalized name copy on the member snapshot —
      // announce the rename so it converges no matter which door it came in.
      this.events?.emit(USER_EVENTS.RENAMED, {
        userId: id,
        name: cleaned.name,
      } satisfies UserRenamedEvent);
    }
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
