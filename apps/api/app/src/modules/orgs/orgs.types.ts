/**
 * The multi-tenant domain model: an Org (the tenant), an OrgMembership (one
 * person's place inside one tenant) and an Invite (a pending membership).
 *
 * The shape follows the Slack model deliberately: identity is global (one User
 * per human, see users.types.ts) and *everything* that can differ between the
 * orgs a person belongs to — role, display name, avatar, manager, onboarding,
 * whether they are still allowed in — lives on the membership. Asking "what is
 * this person's role?" without naming an org is a question with no answer.
 */

/**
 * Per-org role. Distinct from the legacy global `UserRole` on the User document:
 * the same human can be an `owner` of their own org and a `member` of a
 * customer's, so authorization must always resolve the role for the org in the
 * current scope, never read it off the user.
 *
 *   - `owner`  — created the org (or was promoted); billing + can delete the org.
 *   - `admin`  — manages the roster, invites, teams. No billing/destruction.
 *   - `member` — everyone else.
 */
export type OrgRole = 'owner' | 'admin' | 'member';

/**
 *   - `invited`     — an invite exists (or auto-join matched) but they have never
 *                     signed in to this org.
 *   - `active`      — a full member.
 *   - `deactivated` — removed from the org without erasing them: the row and all
 *                     their history stay, access is cut. Reversible.
 *
 * Note this is per-org: being deactivated in one org says nothing about the
 * others, which is exactly why it cannot live on the User.
 */
export type MemberStatus = 'invited' | 'active' | 'deactivated';

/**
 * How often a recipient wants the manager digest email. `weekly` (the default
 * when unset) is the Monday recap of the closed week; `daily` is the current
 * week-so-far every morning; `off` stops the email without touching what the
 * person can see in the app.
 */
export type DigestCadence = 'off' | 'daily' | 'weekly';

/**
 * The tenant record.
 *
 * Storage: `pk = id = orgId`, type `org`. ORG is a GLOBAL doc type — it lives in
 * the GLOBAL_ORG partition, because it is the thing that defines a partition and
 * must be readable (by slug) before any scope exists.
 */
export interface Org {
  id: string;
  /** URL-safe handle, unique across the install. See {@link isValidSlug}. */
  slug: string;
  name: string;
  /**
   * Email domains (bare, lowercase, e.g. `acme.com`) whose verified users may
   * join without an invite. Empty = invite-only. Never put a public mail
   * provider in here — anyone with a gmail.com address would become a member.
   */
  autoJoinDomains: string[];
  /** IANA zone, e.g. `Asia/Kolkata` — the org's "day" for check-ins and digests. */
  timezone: string;
  plan: string;
  /**
   * Max seats. A seat is an active OR invited membership, plus any outstanding
   * invitation without a membership behind it — see `seatUsage`, which every
   * door enforces with. Raised only by a platform operator (there is no
   * self-serve upgrade): `pnpm org:seats`, or PATCH /platform/orgs/:id/seat-limit.
   */
  seatLimit: number;
  /** userId of the creator. Kept even if they later leave, so the audit trail holds. */
  createdBy: string;
  createdAt: string;
  /**
   * Work-detail sharing (Tier 1½): members' desktops may sync repo-relative
   * file paths and per-session file sets. Off until an admin turns it on.
   */
  workDetail?: boolean;
  /**
   * Transcript sync (Tier 2): members' desktops may sync conversations,
   * secrets redacted. Implies workDetail — the write path keeps the pair
   * consistent. Consent is on by default under this knob; each member keeps
   * a per-device off switch.
   */
  transcriptSync?: boolean;
  /**
   * Collab MCP: members' desktops may expose this org's project context to
   * their own Claude through the local MCP server.
   *
   * Independent of the transcript knobs on purpose — it opens the PRD and the
   * decision log, which are org artifacts already readable in the app, and
   * nothing else. Off until an admin turns it on, so an org that has not opted
   * into Collab has no MCP surface at all.
   */
  collabMcp?: boolean;
}

/**
 * One person's membership of one org — the join row, and the home of every
 * per-org profile field.
 *
 * Storage: `pk = orgId`, `id = ${orgId}:${userId}` (see
 * {@link deriveMembershipId}), type `org_member`, tenant-scoped.
 */
export interface OrgMembership {
  /** `${orgId}:${userId}` — deterministic, never random. */
  id: string;
  orgId: string;
  userId: string;
  /** Denormalised from the User at join time so roster listings need no fan-out. */
  email: string;
  role: OrgRole;
  status: MemberStatus;
  joinedAt: string;
  /** Per-org display name. Falls back to the User's name, then the email. */
  displayName?: string;
  /** Per-org avatar, inline `data:image/...;base64` (the UI resizes first). */
  avatarDataUrl?: string;
  /**
   * Who they report to *in this org* — a userId, resolved against this org's
   * roster. `null` = top of the org chart or unassigned.
   */
  managerId?: string | null;
  /** When they finished/skipped onboarding for THIS org. Null/undefined = pending. */
  onboardingCompletedAt?: string | null;
  /**
   * How often this person receives the digest email. Unset means `weekly` — the
   * default nobody has to opt into. Per-org because the same human can manage a
   * team in one org and want nothing from another.
   */
  digestCadence?: DigestCadence;
  /**
   * The stuck↔solved matcher is on for everyone by default. `true` opts this
   * member out entirely — they are never DM'd a match, and their shipped work is
   * never surfaced to someone else as the answer to a blocker.
   */
  stuckMatchOptOut?: boolean;
  /**
   * The member's own project→org routing, AS EXPRESSED FROM THIS ORG. The only
   * values are `'sync'` (route this project to this org) and `'off'` (don't sync
   * it). A project routed to a DIFFERENT org is never recorded here — that would
   * leak another client's project name to this org's admins — so the desktop
   * keeps those rows local and unions them itself. Keyed by lowercased project
   * name. Absent key = follow the default (unassigned projects follow the
   * signed-in org). This is the single source of truth both clients edit; the
   * device pulls it via companion-config and stays authoritative only for rows
   * only it can express. Distinct from the snapshot's derived
   * `memberExcludedProjects` and from admin-purge `excludedProjects`.
   */
  memberProjectSync?: Record<string, 'sync' | 'off'>;
  deactivatedAt?: string;
  /**
   * Bumped on every event that must invalidate already-issued tokens for this
   * org — role change, deactivation, removal. A token carrying an older
   * `tokenVersion` is rejected, so revocation is immediate instead of waiting
   * out the token's TTL. Starts at 1.
   */
  tokenVersion: number;
}

/**
 * Upper bound on rows stored in {@link OrgMembership.memberProjectSync}. A member
 * has a handful of active projects; this only guards against an unbounded map
 * from a buggy or hostile client. Mirrors the snapshot's excluded-projects cap.
 */
export const MAX_MEMBER_PROJECT_SYNC = 500;

/**
 * A pending invitation.
 *
 * Storage: `pk = orgId`, `id = <random uuid>`, type `invite`, tenant-scoped.
 * Only the HASH of the token is stored: the plaintext exists once, in the email
 * we send. A leaked database therefore cannot be used to accept invitations.
 */
export interface Invite {
  id: string;
  orgId: string;
  /** Lowercased. The invite is only redeemable by this address. */
  email: string;
  role: OrgRole;
  /** SHA-256 of the emailed token. Never the token itself. */
  tokenHash: string;
  invitedBy: string;
  createdAt: string;
  expiresAt: string;
  acceptedAt?: string;
  revokedAt?: string;
}

/**
 * The membership id for `(orgId, userId)` — always this, never a random uuid.
 *
 * Two properties fall out of making it deterministic:
 *   1. A membership is addressable without a lookup: given a JWT's org + user we
 *      can point-read the row (pk = orgId, id = derived) in one round trip, on
 *      every authenticated request.
 *   2. It is naturally unique — the same person cannot be joined to the same org
 *      twice, because the second write is an upsert of the first row rather than
 *      a duplicate.
 *
 * The `:` separator is safe because both halves are uuids, which contain no
 * colons — so the encoding is unambiguous and {@link parseMembershipId} can undo
 * it.
 */
export function deriveMembershipId(orgId: string, userId: string): string {
  return `${orgId}:${userId}`;
}

/**
 * Split a membership id back into its parts, or null if it isn't one.
 *
 * Used by the Postgres repository to recover the partition key (the orgId) from
 * an id alone, which is what lets `findById` stay a point read instead of a scan.
 */
export function parseMembershipId(id: string): { orgId: string; userId: string } | null {
  const sep = id.indexOf(':');
  if (sep <= 0 || sep === id.length - 1) return null;
  return { orgId: id.slice(0, sep), userId: id.slice(sep + 1) };
}

/**
 * Slugs we refuse to hand out.
 *
 * These collide with hostnames and top-level routes we either already serve or
 * will want to (`app.ropeteam.…`, `/admin`, `/docs`). Handing one to a tenant
 * means either a broken tenant or a broken platform route, and taking it back
 * later breaks every link they have shared.
 */
export const RESERVED_SLUGS: ReadonlySet<string> = new Set([
  'api',
  'app',
  'www',
  'admin',
  'help',
  'mail',
  'auth',
  'status',
  'docs',
  'blog',
  'static',
]);

/**
 * Slug shape: 2–40 chars of [a-z0-9-], not starting or ending with a hyphen.
 * The first and last characters are matched separately (and are mandatory, which
 * is what sets the minimum length at 2); the 0–38 middle characters are the only
 * place a hyphen may appear.
 */
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,38}[a-z0-9]$/;

/** True when `slug` is one of the platform-reserved names in {@link RESERVED_SLUGS}. */
export function isReservedSlug(slug: string): boolean {
  return RESERVED_SLUGS.has(slug);
}

/**
 * Is this an acceptable org slug?
 *
 * Reserved names are invalid, not merely "taken" — {@link isReservedSlug} is
 * exported separately so a caller can tell the user *why* ("that name is
 * reserved" reads very differently from "invalid characters").
 *
 * The leading/trailing-hyphen rule is not cosmetic: `-acme` and `acme-` are
 * legal DNS labels in some resolvers and not others, and a slug that resolves as
 * a subdomain on one host and not another is a support ticket forever.
 */
export function isValidSlug(slug: string): boolean {
  return SLUG_RE.test(slug) && !isReservedSlug(slug);
}

/**
 * Best-effort conversion of human input ("Acme Corp!") into a candidate slug
 * ("acme-corp").
 *
 * This normalises; it does not validate. The result can still be reserved, too
 * short, or empty, so callers MUST run {@link isValidSlug} on the output rather
 * than assuming normalisation succeeded — silently accepting whatever falls out
 * is how `""` becomes an org's public handle.
 */
export function normalizeSlug(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[\s_.]+/g, '-') // spaces, underscores and dots read as separators
    .replace(/[^a-z0-9-]/g, '') // drop everything else (accents, emoji, punctuation)
    .replace(/-{2,}/g, '-') // collapse runs
    .replace(/^-+/, '') // no leading hyphen — see isValidSlug
    .slice(0, 40) // truncate FIRST …
    .replace(/-+$/, ''); // … then strip a hyphen the cut may have left exposed
}
