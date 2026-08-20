import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { v4 as uuidv4 } from 'uuid';
import { runInOrg } from '../../common/context/org-context.js';
import { TokenService } from '../auth/token.service.js';
import { InvitesRepository } from './invites.repository.js';
import { MembershipsRepository } from './memberships.repository.js';
import { OrgsRepository } from './orgs.repository.js';
import { seatUsage } from './seats.js';
import {
  deriveMembershipId,
  isReservedSlug,
  isValidSlug,
  MAX_MEMBER_PROJECT_SYNC,
  normalizeSlug,
  type DigestCadence,
  type Org,
  type OrgMembership,
  type OrgRole,
} from './orgs.types.js';

/** The org's "day" when the creator does not name one. */
export const DEFAULT_TIMEZONE = 'UTC';
/** Billing plan a self-serve org starts on. */
export const DEFAULT_PLAN = 'free';
/** Seats a self-serve org starts with — the ceiling on `active` memberships. */
export const DEFAULT_SEAT_LIMIT = 25;

/** Mirrors the 40-char ceiling enforced by `isValidSlug`. */
const MAX_SLUG_LENGTH = 40;
/**
 * How many `name`, `name-2`, `name-3`… candidates we try before giving up and
 * asking the caller for an explicit handle. A hundred orgs whose names all
 * normalise to the same slug is not a case worth engineering a random-suffix
 * fallback for; it is a case worth answering honestly.
 */
const MAX_SLUG_ATTEMPTS = 100;

/** Ceiling on `Org.autoJoinDomains`. Re-exported to the DTO so both agree. */
export const MAX_AUTO_JOIN_DOMAINS = 20;

/**
 * Domains we refuse to auto-join on, whatever the caller says.
 *
 * `Org.autoJoinDomains` means "anyone with a verified address at this domain is
 * a member" — which for a public mailbox provider means *the entire internet*.
 * There is no legitimate configuration in which `gmail.com` belongs in that
 * list, and the mistake is silent, self-inflicted and total, so it is refused at
 * the write rather than documented as a footgun. Not exhaustive by design: it
 * catches the providers a real admin might plausibly type, which is where the
 * accident actually happens.
 */
export const PUBLIC_EMAIL_DOMAINS: ReadonlySet<string> = new Set([
  'gmail.com',
  'googlemail.com',
  'yahoo.com',
  'yahoo.co.uk',
  'hotmail.com',
  'outlook.com',
  'live.com',
  'msn.com',
  'icloud.com',
  'me.com',
  'aol.com',
  'proton.me',
  'protonmail.com',
  'gmx.com',
  'gmx.net',
  'mail.com',
  'zoho.com',
  'yandex.com',
  'qq.com',
  '163.com',
  '126.com',
]);

/**
 * A plausible mail domain: dot-separated LDH labels ending in an alphabetic TLD.
 * This is a shape check, not a deliverability check — we cannot know whether
 * `acme.com` accepts mail, only that `@acme` and `not a domain` do not.
 */
const DOMAIN_RE =
  /^(?=.{4,253}$)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*\.[a-z]{2,}$/;

/** Why a candidate handle cannot be used. Distinct values so the UI can phrase each. */
export type SlugUnavailableReason = 'invalid' | 'reserved' | 'taken';

export interface SlugAvailability {
  /** The normalised form we actually checked — echo it so the form can show it. */
  slug: string;
  available: boolean;
  reason?: SlugUnavailableReason;
  /** Human-readable explanation. Present whenever `available` is false. */
  message?: string;
}

export interface CreateOrgInput {
  name: string;
  slug?: string;
  timezone?: string;
}

export interface CreateOrgResult {
  org: Org;
  membership: OrgMembership;
  /** An ORG token for the new org — the caller is already inside it. */
  accessToken: string;
  tokenType: 'Bearer';
}

/** One row of the org switcher: a membership joined with its org's public face. */
export interface OrgSummary {
  orgId: string;
  slug: string;
  name: string;
  timezone: string;
  /** The caller's role IN THIS ORG. Meaningless without `orgId` beside it. */
  role: OrgRole;
  joinedAt: string;
  /** The org's logo (branding doc) — the switcher wears it per row. */
  logoDataUrl: string | null;
}

export interface CurrentOrgResult {
  org: Org;
  membership: OrgMembership;
}

export interface UpdateOrgInput {
  name?: string;
  timezone?: string;
  autoJoinDomains?: string[];
  workDetail?: boolean;
  transcriptSync?: boolean;
  collabMcp?: boolean;
}

/** One org a user was auto-joined into by email domain. */
export interface AutoJoinResult {
  org: Org;
  membership: OrgMembership;
}

/** The caller of a roster mutation, as resolved by JwtAuthGuard for THIS org. */
export interface RosterActor {
  id: string;
  role: OrgRole;
}

/**
 * Organization lifecycle: create a tenant, read/patch the current one, and
 * manage its roster.
 *
 * Two rules run through everything here:
 *
 *   1. ORG is a global document, ORG_MEMBER is tenant-scoped. So org reads and
 *      writes work with no ambient scope (that is the bootstrap — an org record
 *      cannot live inside its own tenant), while every membership write made
 *      outside a request scope has to name its tenant via `runInOrg`.
 *
 *   2. Any change to a membership bumps `tokenVersion`. That counter is the
 *      entire revocation mechanism: JwtAuthGuard compares it on every request,
 *      so a demotion or removal lands on the target's *next* call instead of
 *      whenever their token happens to expire. Forgetting the bump is not a
 *      cosmetic bug — it is a removed member who keeps working.
 */
@Injectable()
export class OrgsService {
  private readonly logger = new Logger(OrgsService.name);

  constructor(
    private readonly orgs: OrgsRepository,
    private readonly memberships: MembershipsRepository,
    private readonly tokens: TokenService,
    private readonly invites: InvitesRepository,
  ) {}

  // ── slugs ───────────────────────────────────────────────────────────────

  /**
   * Is this handle usable? Backs the live check on the signup form.
   *
   * The three reasons are reported separately because they need three different
   * answers from the UI: `invalid` means "fix your typing", `reserved` means
   * "that name is ours, pick another", `taken` means "somebody got there first".
   * Reserved is tested BEFORE validity precisely because `isValidSlug` also
   * returns false for reserved names — checking the general rule first would
   * report every reserved handle as a typo.
   *
   * Advisory only: two signups can both be told "free" and race. Availability is
   * a hint for the form, never the uniqueness guarantee.
   */
  async checkSlug(raw: string): Promise<SlugAvailability> {
    const slug = raw.trim().toLowerCase();

    if (isReservedSlug(slug)) {
      return {
        slug,
        available: false,
        reason: 'reserved',
        message: `"${slug}" is reserved by the platform — please choose another handle.`,
      };
    }
    if (!isValidSlug(slug)) {
      return {
        slug,
        available: false,
        reason: 'invalid',
        message:
          'A handle must be 2–40 characters of lowercase letters, numbers and hyphens, ' +
          'and cannot start or end with a hyphen.',
      };
    }
    if (await this.orgs.slugExists(slug)) {
      return {
        slug,
        available: false,
        reason: 'taken',
        message: `"${slug}" is already taken.`,
      };
    }
    return { slug, available: true };
  }

  // ── creation ────────────────────────────────────────────────────────────

  /**
   * Create an org and make the caller its owner.
   *
   * ATOMICITY — deliberately NOT a database transaction. `PostgresService.
   * withTransaction` hands out a `PoolClient`, but every write below goes
   * through `PostgresBaseRepository`, which issues its statements on the pool
   * rather than on a caller-supplied client. Threading a client through the
   * repository layer would put "we are on Postgres" into a service that is also
   * expected to work against the in-memory repositories, so instead the two
   * writes are ORDERED so that the surviving state of a partial failure is the
   * harmless one:
   *
   *   org first, membership second.
   *
   * If the membership write fails we are left with an org nobody is a member of.
   * That org is unreachable — no membership means no org token can ever be
   * minted for it, and it appears in nobody's switcher — so the only real cost
   * is a burnt slug, and we log it loudly. The reverse order fails much worse: a
   * membership pointing at an org that does not exist would show up in the org
   * switcher and let `switchOrg` mint a token for a tenant with no record.
   *
   * The token is minted from the membership row we just WROTE, not a
   * reconstruction of it — `issueOrgToken` copies `tokenVersion` into the token,
   * and a value that does not match storage 401s on the very first request.
   */
  async createOrg(
    user: { id: string; email: string },
    input: CreateOrgInput,
  ): Promise<CreateOrgResult> {
    const name = input.name.trim();
    if (!name) throw new BadRequestException('An organization needs a name.');

    const timezone = assertValidTimezone(input.timezone?.trim() || DEFAULT_TIMEZONE);
    const slug = input.slug?.trim()
      ? await this.claimRequestedSlug(input.slug)
      : await this.deriveAvailableSlug(name);

    const now = new Date().toISOString();
    const orgId = uuidv4();

    const org = await this.orgs.create({
      id: orgId,
      slug,
      name,
      // Invite-only until an owner explicitly opts in. Defaulting this to the
      // creator's own email domain would silently admit every colleague — and,
      // for anyone signing up with a personal address, the whole internet.
      autoJoinDomains: [],
      timezone,
      plan: DEFAULT_PLAN,
      seatLimit: DEFAULT_SEAT_LIMIT,
      createdBy: user.id,
      createdAt: now,
      // Transcript sync on from day one so chat, work detail and the team feed
      // work out of the box — an off-by-default knob left every new org looking
      // broken until an admin found the toggle. Each member still has a
      // per-device off switch and private sessions never sync; an admin can turn
      // the whole thing off in Settings. transcriptSync implies workDetail.
      workDetail: true,
      transcriptSync: true,
    });

    let membership: OrgMembership;
    try {
      // ORG_MEMBER is tenant-scoped and this runs under an IDENTITY token, which
      // establishes no scope — so the write has to name the tenant it belongs
      // to. `role: 'owner'` is what the caller is about to become, and the scope
      // reaches exactly one row: their own membership of the org they just made.
      membership = await runInOrg({ orgId, userId: user.id, role: 'owner' }, () =>
        this.memberships.create({
          id: deriveMembershipId(orgId, user.id),
          orgId,
          userId: user.id,
          email: user.email.toLowerCase(),
          role: 'owner',
          status: 'active',
          joinedAt: now,
          // Starts at 1, and every later change to this row increments it.
          tokenVersion: 1,
        }),
      );
    } catch (err) {
      // The org survives with no owner. Unreachable rather than dangerous (see
      // the method comment), but it holds a slug forever, so it needs to be
      // findable in the logs by an operator who has to reclaim it by hand.
      this.logger.error(
        `Org ${orgId} ("${slug}") was created but its owner membership failed — ` +
          `the org is unreachable and its slug is stranded: ${(err as Error).message}`,
      );
      throw err;
    }

    this.logger.log(`Org "${name}" (${slug}, ${orgId}) created by ${user.id}`);

    return {
      org,
      membership,
      accessToken: await this.tokens.issueOrgToken(user, membership),
      tokenType: 'Bearer',
    };
  }

  /**
   * An explicitly requested handle, taken literally.
   *
   * We do NOT fall back to a suffixed variant here: the caller typed a specific
   * public handle, and quietly handing them `acme-2` is worse than telling them
   * `acme` is gone. Only the derived-from-name path (below) is allowed to
   * invent, because there the caller never asked for a handle at all.
   */
  private async claimRequestedSlug(raw: string): Promise<string> {
    const check = await this.checkSlug(raw);
    if (check.available) return check.slug;
    // 409 for a collision (retry with a different value), 400 for a handle that
    // could never be valid — the client treats the two very differently.
    throw check.reason === 'taken'
      ? new ConflictException(check.message)
      : new BadRequestException(check.message);
  }

  /**
   * Derive a free handle from the org name.
   *
   * `normalizeSlug` is best-effort by contract, so its output is RE-VALIDATED
   * rather than trusted: "☕" normalises to `''` and "Admin" to a reserved name,
   * and both would otherwise become an org's public handle.
   *
   * The numeric suffix fixes collisions and reserved names (`admin` → `admin-2`)
   * but cannot fix a too-short result, so `fallbackSlugBase` pads that case
   * before the loop starts.
   */
  private async deriveAvailableSlug(name: string): Promise<string> {
    const base = fallbackSlugBase(normalizeSlug(name));

    for (let n = 1; n <= MAX_SLUG_ATTEMPTS; n++) {
      const candidate = n === 1 ? base : withNumericSuffix(base, n);
      if (isValidSlug(candidate) && !(await this.orgs.slugExists(candidate))) return candidate;
    }
    throw new ConflictException(
      `Could not derive an available handle from "${name}" — please choose one explicitly.`,
    );
  }

  // ── reads ───────────────────────────────────────────────────────────────

  /**
   * Every org this person can enter, joined with the org's public face — the org
   * switcher, and the post-login "where am I going?" decision.
   *
   * OVERLAP, stated rather than forked: `AuthService.listEnterableOrgs` computes
   * the same join for the verify-otp response. It is private there and this
   * module owns orgs, so this is the copy that should survive; see the note in
   * the wave summary about collapsing the two.
   *
   * Only `active` memberships appear. An `invited` row is an unredeemed
   * invitation and a `deactivated` one is a closed door — listing either would
   * offer the client a destination `switchOrg` then refuses.
   */
  async listMyOrgs(userId: string): Promise<OrgSummary[]> {
    // The deliberate cross-tenant read (see memberships.repository.postgres.ts):
    // safe because its predicate is this one authenticated user's own rows, and
    // necessary because "which orgs?" is asked before any org is chosen.
    const rows = await this.memberships.listForUser(userId);

    const summaries: OrgSummary[] = [];
    for (const m of rows) {
      if (m.status !== 'active') continue;
      // ORG is global, so this needs no tenant scope — which is what makes the
      // whole listing callable under an identity token.
      const org = await this.orgs.findById(m.orgId);
      if (!org) {
        // A membership pointing at a missing org is data corruption, not a row
        // to render as a broken entry in the switcher.
        this.logger.warn(`Membership ${m.id} references missing org ${m.orgId} — skipping`);
        continue;
      }
      // Branding is a tenant-partition doc, so each org's logo needs its own
      // scope entry — same justification as the membership read above: the
      // caller's own membership row is what buys the peek. Decoration only,
      // never worth failing the listing over.
      let logoDataUrl: string | null = null;
      try {
        const branding = await runInOrg({ orgId: m.orgId, userId, role: 'member' }, () =>
          this.orgs.findBranding(m.orgId),
        );
        logoDataUrl = branding?.logoDataUrl ?? null;
      } catch {
        /* branding unavailable — the row just has no logo */
      }
      summaries.push({
        orgId: org.id,
        slug: org.slug,
        name: org.name,
        timezone: org.timezone,
        role: m.role,
        joinedAt: m.joinedAt,
        logoDataUrl,
      });
    }
    return summaries;
  }

  /** The org the caller is currently inside, plus their membership of it. */
  async getCurrentOrg(orgId: string, userId: string): Promise<CurrentOrgResult> {
    const org = await this.orgs.findById(orgId);
    if (!org) throw new NotFoundException('Organization not found.');
    return { org, membership: await this.requireMembership(orgId, userId) };
  }

  /**
   * The roster, whole rows — minus the one field that is nobody else's
   * business.
   *
   * Deliberately unprojected otherwise: OrgMembership *is* the per-org profile
   * (display name, avatar, manager, onboarding, status), and every roster
   * screen wants a different subset of it. `memberProjectSync` is the
   * exception: its 'off' rows carry the lowercased project names of the
   * member's OTHER clients, and this endpoint serves every plain member. Your
   * own map is read through GET /ropeteam/my/project-sync instead.
   */
  async listMembers(orgId: string): Promise<OrgMembership[]> {
    const rows = await this.memberships.listForOrg(orgId);
    return rows.map(({ memberProjectSync: _stripped, ...m }) => m);
  }

  // ── mutations ───────────────────────────────────────────────────────────

  /** Patch the current org's settings. `slug` is not patchable — see UpdateOrgDto. */
  /**
   * Branding lives on its own doc, deliberately NOT on the Org row. `findById`
   * has eleven call sites — the digest window reads it for a timezone, seats
   * reads it on every invite — and none of them want to drag a base64 image
   * along. A logo changes about once a year; those paths run constantly.
   */
  async getBranding(orgId: string): Promise<{ name: string; logoDataUrl: string | null }> {
    const [org, doc] = await Promise.all([
      this.orgs.findById(orgId),
      this.orgs.findBranding(orgId),
    ]);
    // Name rides along so the top bar needs one call, not two.
    return { name: org?.name ?? '', logoDataUrl: doc?.logoDataUrl ?? null };
  }

  async setBranding(orgId: string, logoDataUrl: string | null) {
    await this.orgs.saveBranding(orgId, logoDataUrl);
    return this.getBranding(orgId);
  }

  async updateCurrentOrg(orgId: string, input: UpdateOrgInput): Promise<Org> {
    const patch: Partial<Org> = {};

    if (input.name !== undefined) {
      const name = input.name.trim();
      if (!name) throw new BadRequestException('An organization needs a name.');
      patch.name = name;
    }
    if (input.timezone !== undefined) {
      patch.timezone = assertValidTimezone(input.timezone.trim());
    }
    if (input.autoJoinDomains !== undefined) {
      patch.autoJoinDomains = normalizeAutoJoinDomains(input.autoJoinDomains);
    }
    // Tier 2 implies Tier 1½, both directions: turning transcripts on brings
    // work detail with it, turning work detail off takes transcripts too — a
    // client must never see {workDetail: false, transcriptSync: true}.
    // transcriptSync first, so an explicit workDetail:false in the same patch
    // wins over a stale transcriptSync:true — revocation fails closed.
    if (input.transcriptSync !== undefined) {
      patch.transcriptSync = input.transcriptSync;
      if (input.transcriptSync) patch.workDetail = true;
    }
    if (input.workDetail !== undefined) {
      patch.workDetail = input.workDetail;
      if (!input.workDetail) patch.transcriptSync = false;
    }
    // Deliberately independent of the pair above: Collab MCP serves the PRD and
    // decision log, which are org artifacts, not conversations. Coupling it to
    // transcriptSync would imply it carries transcripts, which it does not.
    if (input.collabMcp !== undefined) patch.collabMcp = input.collabMcp;

    const updated = await this.orgs.update(orgId, patch);
    if (!updated) throw new NotFoundException('Organization not found.');
    return updated;
  }

  /**
   * Set the caller's own per-member preferences — digest cadence and whether the
   * stuck↔solved matcher may involve them. Member-level, not admin: you decide
   * what lands in your inbox and whether your work is offered as someone else's
   * answer. Only the fields present in `patch` are touched, so the two controls
   * write independently; an empty patch is a no-op that reads back the row.
   */
  async updateMemberPreferences(
    orgId: string,
    userId: string,
    patch: { digestCadence?: DigestCadence; stuckMatchOptOut?: boolean },
  ): Promise<OrgMembership> {
    const membership = await this.requireMembership(orgId, userId);
    const fields: Partial<OrgMembership> = {};
    if (patch.digestCadence !== undefined) fields.digestCadence = patch.digestCadence;
    if (patch.stuckMatchOptOut !== undefined) fields.stuckMatchOptOut = patch.stuckMatchOptOut;
    if (Object.keys(fields).length === 0) return membership;
    const updated = await this.memberships.update(membership.id, fields);
    if (!updated) throw new NotFoundException('Membership not found.');
    return updated;
  }

  /**
   * Set one row of the caller's own project→org routing, AS EXPRESSED FROM THIS
   * ORG. `'sync'` routes the project here, `'off'` keeps it off entirely, and
   * `'follow'` clears the row so the project follows the default again. There is
   * deliberately no way to record a route to a *different* org from here — the
   * web only ever expresses the org it is signed into, and the desktop keeps
   * cross-org pins local. The map is stored under lowercased project names to
   * match how ingest and the snapshot compare them, and capped so a hostile
   * client cannot grow it without bound.
   */
  async updateMemberProjectSync(
    orgId: string,
    userId: string,
    project: string,
    rule: 'sync' | 'off' | 'follow',
  ): Promise<OrgMembership> {
    const membership = await this.requireMembership(orgId, userId);
    const key = project.trim().toLowerCase().slice(0, 200);
    if (!key) return membership;
    const map: Record<string, 'sync' | 'off'> = { ...(membership.memberProjectSync ?? {}) };
    if (rule === 'follow') {
      if (!(key in map)) return membership;
      delete map[key];
    } else {
      if (map[key] === rule) return membership;
      if (!(key in map) && Object.keys(map).length >= MAX_MEMBER_PROJECT_SYNC) {
        throw new BadRequestException('Too many project routing rules.');
      }
      map[key] = rule;
    }
    const updated = await this.memberships.update(membership.id, { memberProjectSync: map });
    if (!updated) throw new NotFoundException('Membership not found.');
    return updated;
  }

  /**
   * Change a member's role in this org.
   *
   * Three guards, each closing a different way to lose control of a tenant:
   *   - only an owner may GRANT `owner`, so an admin cannot manufacture a peer
   *     with billing and deletion rights;
   *   - only an owner may change ANOTHER owner's role, so an admin cannot
   *     unseat the people above them;
   *   - the last active owner cannot be demoted, so an org can never reach zero
   *     owners — a state nothing in the product can recover from without
   *     operator intervention.
   */
  async setMemberRole(
    orgId: string,
    actor: RosterActor,
    targetUserId: string,
    role: OrgRole,
  ): Promise<OrgMembership> {
    assertStaff(actor, 'change roles');
    const target = await this.requireMembership(orgId, targetUserId);

    // Nothing changed, so nothing needs revoking. Bumping `tokenVersion` here
    // would sign the target out of every device to record a no-op.
    if (target.role === role) return target;

    if (role === 'owner' && actor.role !== 'owner') {
      throw new ForbiddenException('Only an owner can promote someone to owner.');
    }
    if (target.role === 'owner') {
      if (actor.role !== 'owner') {
        throw new ForbiddenException("Only an owner can change another owner's role.");
      }
      if ((await this.countActiveOwners(orgId)) <= 1) {
        throw new ConflictException(
          target.userId === actor.id
            ? 'You are the last owner — promote someone else to owner before stepping down.'
            : 'Cannot demote the last owner — promote someone else to owner first.',
        );
      }
    }

    const updated = await this.memberships.update(target.id, {
      role,
      // Immediate revocation: their existing tokens carry the old role and the
      // old version, and fail the guard's comparison on their next request.
      tokenVersion: target.tokenVersion + 1,
    });
    if (!updated) throw new NotFoundException('That person is not a member of this organization.');

    this.logger.log(
      `Role change in ${orgId} by ${actor.id}: ${target.email} ${target.role} → ${role}`,
    );
    return updated;
  }

  /**
   * Remove someone from this org.
   *
   * Deactivation, not deletion: the row and everything attached to it survive,
   * access is cut immediately (the guard rejects both `deactivated` and the
   * stale `tokenVersion`), and an operator can put them back. Erasing the row
   * would orphan their check-ins, tasks and messages.
   */
  async removeMember(
    orgId: string,
    actor: RosterActor,
    targetUserId: string,
  ): Promise<OrgMembership> {
    assertStaff(actor, 'remove members');
    const target = await this.requireMembership(orgId, targetUserId);

    // Idempotent: already out, nothing to revoke, no version to bump.
    if (target.status === 'deactivated') return target;

    if (target.role === 'owner') {
      if (actor.role !== 'owner') {
        throw new ForbiddenException('Only an owner can remove another owner.');
      }
      if ((await this.countActiveOwners(orgId)) <= 1) {
        throw new ConflictException(
          target.userId === actor.id
            ? 'You are the last owner — promote someone else to owner before removing yourself.'
            : 'Cannot remove the last owner — promote someone else to owner first.',
        );
      }
    }

    const updated = await this.memberships.update(target.id, {
      status: 'deactivated',
      deactivatedAt: new Date().toISOString(),
      tokenVersion: target.tokenVersion + 1,
    });
    if (!updated) throw new NotFoundException('That person is not a member of this organization.');

    this.logger.log(`${target.email} removed from ${orgId} by ${actor.id}`);
    return updated;
  }

  /**
   * Join every org that has claimed this person's email domain.
   *
   * A lookup plus a membership write, with no token minting and no route: the
   * invite wave calls it after an address is verified and decides what to do
   * with the result (usually: mint an org token when exactly one org matched).
   *
   * Two refusals are load-bearing:
   *   - an EXISTING membership is never touched, so auto-join can never undo a
   *     removal. Somebody deactivated from `acme.com` must not walk back in by
   *     signing in again with the same address.
   *   - the seat limit is honoured, because auto-join is the one path that adds
   *     members without an admin in the loop.
   */
  async joinByDomain(user: { id: string; email: string }): Promise<AutoJoinResult[]> {
    const domain = user.email.split('@')[1]?.trim().toLowerCase();
    if (!domain) return [];

    // ORG is global, so this reads fine with no scope. It is a full scan
    // filtered in memory — acceptable while the install has tens of orgs, and
    // the note in the wave summary asks for an indexed repository lookup before
    // it has thousands. `listAll` is bounded at DEFAULT_PAGE_SIZE (1000).
    const candidates = (await this.orgs.listAll()).filter((o) =>
      o.autoJoinDomains.includes(domain),
    );

    const joined: AutoJoinResult[] = [];
    for (const org of candidates) {
      // ORG_MEMBER is tenant-scoped and this runs pre-org (identity token), so
      // each org's reads and writes name their own tenant explicitly.
      const membership = await runInOrg(
        { orgId: org.id, userId: user.id, role: 'member' },
        async () => {
          const existing = await this.memberships.findByOrgAndUser(org.id, user.id);
          if (existing) return null;

          const usage = seatUsage(
            await this.memberships.listForOrg(org.id),
            await this.invites.listPendingForOrg(org.id),
            org.seatLimit,
          );
          if (usage.free < 1) {
            this.logger.warn(
              `Auto-join into ${org.slug} refused for ${user.email}: ` +
                `${usage.used}/${usage.limit} seats in use`,
            );
            return null;
          }

          return this.memberships.create({
            id: deriveMembershipId(org.id, user.id),
            orgId: org.id,
            userId: user.id,
            email: user.email.toLowerCase(),
            // Auto-join always lands at the lowest role. Domain ownership says
            // "this person belongs here", never "this person runs the place".
            role: 'member',
            status: 'active',
            joinedAt: new Date().toISOString(),
            tokenVersion: 1,
          });
        },
      );

      if (membership) {
        this.logger.log(`${user.email} auto-joined ${org.slug} via domain ${domain}`);
        joined.push({ org, membership });
      }
    }
    return joined;
  }

  // ── internals ───────────────────────────────────────────────────────────

  private async requireMembership(orgId: string, userId: string): Promise<OrgMembership> {
    const membership = await this.memberships.findByOrgAndUser(orgId, userId);
    if (!membership) {
      throw new NotFoundException('That person is not a member of this organization.');
    }
    return membership;
  }

  /**
   * Owners who can actually act. `invited` and `deactivated` owners are excluded
   * on purpose: an owner who has never redeemed their invitation, or who has
   * been removed, cannot sign in — counting them as cover for demoting the real
   * owner would leave the org with nobody able to administer it.
   */
  private async countActiveOwners(orgId: string): Promise<number> {
    const active = await this.memberships.listForOrg(orgId, 'active');
    return active.filter((m) => m.role === 'owner').length;
  }
}

/**
 * Re-check the caller's role in the service, not only in RolesGuard.
 *
 * The guard is the real gate on the HTTP route, but these two methods are the
 * ones that can hand somebody an org or lock everybody out of one, and they are
 * callable from anywhere in the process (a future job, a tool, another service).
 * A missing `@Roles()` decorator should degrade to a 403, not to a member
 * promoting themselves to owner.
 */
function assertStaff(actor: RosterActor, action: string): void {
  if (actor.role !== 'owner' && actor.role !== 'admin') {
    throw new ForbiddenException(
      `Only an owner or admin of this organization can ${action} — you are ${actor.role}.`,
    );
  }
}

/**
 * Reject a time zone the platform cannot actually format dates in.
 *
 * Constructing an `Intl.DateTimeFormat` is the only dependency-free IANA check
 * Node offers: an unrecognised zone throws `RangeError` here and nowhere else.
 * Catching it at the write matters because the value is consumed far away — a
 * bad zone stored today surfaces as a crash in the nightly digest, at which
 * point nobody remembers who typed it.
 */
export function assertValidTimezone(timezone: string): string {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: timezone }).format();
  } catch {
    throw new BadRequestException(
      `"${timezone}" is not a recognised IANA time zone — try something like "Asia/Kolkata" or "UTC".`,
    );
  }
  return timezone;
}

/**
 * Clean and vet an auto-join domain list.
 *
 * Lowercased and de-duplicated so `Acme.com` and `acme.com` cannot both sit in
 * the list and disagree with the single lowercase lookup `joinByDomain` does. A
 * leading `@` is stripped rather than rejected — `@acme.com` is an unambiguous
 * paste artefact — but anything else that fails the shape check is an error,
 * because a domain that never matches is a setting that silently does nothing.
 */
export function normalizeAutoJoinDomains(raw: string[]): string[] {
  const domains: string[] = [];

  for (const entry of raw) {
    const domain = entry.trim().toLowerCase().replace(/^@/, '');
    // An empty row in the UI's list editor means "no entry", not an error.
    if (!domain) continue;

    if (!DOMAIN_RE.test(domain)) {
      throw new BadRequestException(
        `"${entry}" is not a valid email domain — use the bare domain, e.g. "acme.com".`,
      );
    }
    if (PUBLIC_EMAIL_DOMAINS.has(domain)) {
      throw new BadRequestException(
        `"${domain}" is a public email provider — auto-joining it would let anyone ` +
          `with a ${domain} address into this organization.`,
      );
    }
    if (!domains.includes(domain)) domains.push(domain);
  }

  if (domains.length > MAX_AUTO_JOIN_DOMAINS) {
    throw new BadRequestException(
      `An organization can auto-join at most ${MAX_AUTO_JOIN_DOMAINS} email domains.`,
    );
  }
  return domains;
}

/**
 * Make a normalised name usable as the base of a slug.
 *
 * `normalizeSlug` can legitimately return `''` (a name of pure punctuation or
 * emoji) or a single character, and neither is a valid slug — the minimum is
 * two. The numeric-suffix loop cannot fix that, since it only ever appends to
 * something already too short, so the padding happens here instead. `org` is
 * not a reserved name, so both outputs are valid.
 */
function fallbackSlugBase(normalized: string): string {
  if (normalized.length >= 2) return normalized;
  return normalized ? `${normalized}-org` : 'org';
}

/**
 * `acme` + 2 → `acme-2`, staying inside the 40-char limit.
 *
 * The base is truncated BEFORE the suffix is appended (otherwise a 40-char name
 * produces a 42-char slug that `isValidSlug` rejects, and the loop spins to its
 * limit for no reason), then any hyphen the cut exposed is stripped — `acme--2`
 * and a trailing hyphen are both invalid.
 */
function withNumericSuffix(base: string, n: number): string {
  const suffix = `-${n}`;
  const head = base.slice(0, MAX_SLUG_LENGTH - suffix.length).replace(/-+$/, '');
  return `${head}${suffix}`;
}
