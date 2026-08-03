// Domain models for the Lead platform.
// Mirrors connect-ui's `types/models.ts` convention: plain interfaces + string-union enums.

export type UserRole = 'admin' | 'member';

/**
 * Member status is derived from ingested signals (Jira/GitHub/check-ins), never
 * self-reported. Kept deliberately process-oriented per the PRD's non-surveillance framing.
 */
export type MemberStatus =
  | 'on-track' // work flowing, recent check-in
  | 'checked-in' // completed today's twin exchange
  | 'blocked' // flagged a blocker (ALR-1 candidate if >3 days)
  | 'needs-input' // twin flagged this person for leader attention (FR-3.3)
  | 'idle'; // no recent signal / missed check-in (ALR-2)

export interface AuthUser {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  avatarUrl: string;
  /**
   * ISO timestamp when they finished/skipped the onboarding wizard. `null`
   * means pending → the router redirects to /onboarding. `undefined` on
   * sessions stored before this field existed — treated as pending too.
   */
  onboardingCompletedAt?: string | null;
}

export type IngestSource = 'Jira' | 'Bitbucket' | 'Check-in' | 'Email';

/** A source's signal for one person on one day — absent entries mean no activity that day. */
export interface SourceDayStatus {
  status: MemberStatus;
  detail?: string; // e.g. "LEAD-231 flagged blocked" / "PR #482 awaiting review"
  count: number; // items touched that day — PRs (Bitbucket), tickets (Jira)
  unit: string; // e.g. "PR", "ticket" — label for `count`
  secondaryCount?: number; // e.g. commit count behind a Bitbucket PR day
  secondaryUnit?: string; // e.g. "commit"
}

/** One day of per-source signals for a single person — the heatmap's raw cell data. */
export interface MemberDay {
  date: string; // ISO date (yyyy-mm-dd)
  sources: Partial<Record<IngestSource, SourceDayStatus>>;
}

export interface TeamMember {
  /** Their work is hidden from teammates; manager and admins still see it. */
  hideFromPeers?: boolean;
  id: string;
  name: string;
  email: string;
  avatarUrl: string;
  role: string; // job title, e.g. "Senior Backend Engineer"
  team: string; // which team they're on, e.g. "Engineering"
  status: MemberStatus;
  currentTask: string; // auto-ingested "current work" line (FR-3.1)
  source: IngestSource; // where currentTask came from
  blockedForDays?: number; // populated when status === 'blocked'
  lastCheckIn: string; // ISO timestamp of last twin exchange
  openActionItems: number; // AUT-1 generated items still open
  /**
   * True for someone added to a team by email who hasn't signed in yet (mirrors
   * the API's `invited` user status). They carry no ingested work yet.
   */
  invited?: boolean;
  /**
   * Who they report to (another member's `id`), or null/absent when nobody has
   * said yet. The org view is built from this and nothing else — absent renders
   * as Unassigned rather than a guessed parent. See @data/orgSource.
   */
  managerId?: string | null;
}

/** Per-team role — platform `admin` (UserRole) is separate and outranks both. */
export type TeamRole = 'manager' | 'member';

export interface TeamMembership {
  userId: string;
  role: TeamRole;
  /** ISO timestamp when they were added to the team. */
  addedAt: string;
}

/**
 * A team an admin creates and staffs. Membership is many-to-many — a member
 * can belong to several teams. Backed by the API's teams store (Cosmos);
 * `memberIds` is derived from `members` for the pages that only need ids.
 */
export interface Team {
  id: string;
  name: string;
  description?: string;
  /** The roster with per-team roles — source of truth from the API. */
  members: TeamMembership[];
  /** Convenience projection of `members` (kept in sync by the slice mapper). */
  memberIds: string[];
  /** User id of the admin who created the team. */
  createdBy: string;
  /** ISO timestamp the team was created (shown as "created … ago"). */
  createdAt: string;
  /** Optional accent (hex) for the team's monogram tile; derived when unset. */
  color?: string;
}

/** An AI-generated action item with a due date (AUT-1 & AUT-3). */
export interface ActionItem {
  id: string;
  title: string;
  due: string; // human label, e.g. "Today", "Tomorrow", "Fri"
  source: 'Twin' | 'Check-in' | 'Jira' | 'Email';
  done: boolean;
}

/** A routed teammate surfaced by the knowledge graph, with the evidence for the link (KG-4). */
export interface Collaborator {
  member: TeamMember;
  reason: string;
}

/** A single turn in the daily check-in chat with the twin (FR-1.1, FR-2.1). */
export type ChatAuthor = 'twin' | 'member';

export interface ChatMessage {
  id: string;
  author: ChatAuthor;
  text: string;
}
