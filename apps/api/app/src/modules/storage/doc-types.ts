/**
 * Discriminator values for the single-table document model. Every row we write
 * carries a `type` column equal to one of these constants.
 *
 * These strings are PERSISTED. They are the discriminator every stored row is
 * already tagged with, so changing a value orphans every document written under
 * the old one — it does not migrate them, it hides them. Add new members
 * freely; never edit or reuse an existing value.
 */
export const DOC_TYPE = {
  USER: 'user',
  OTP: 'otp',
  /** A Google account connected by a user for Gmail access. */
  GMAIL_ACCOUNT: 'gmail_account',
  /** Short-lived opaque state token bridging /gmail/connect → /gmail/oauth/callback. */
  GMAIL_OAUTH_STATE: 'gmail_oauth_state',
  /** An Atlassian account connected by a user for Jira access. */
  JIRA_ACCOUNT: 'jira_account',
  /** Short-lived opaque state token bridging /jira/connect → /jira/oauth/callback. */
  JIRA_OAUTH_STATE: 'jira_oauth_state',
  /** A team — name/description plus its member roster with per-team roles. */
  TEAM: 'team',
  /** A work task — extracted from email/Jira/check-ins or created directly. */
  TASK: 'task',
  /** One message in any thread — DM, channel, or a shared session's thread. */
  CHAT_MESSAGE: 'chat_message',
  CHAT_REACTION: 'chat_reaction',
  CHAT_ANNOUNCE: 'chat_announce',
  /** A thread's header: kind plus a denormalized pointer at its newest message. */
  CHAT_THREAD: 'chat_thread',
  /** One user's membership of one thread — carries their read cursor. */
  CHAT_THREAD_MEMBER: 'chat_thread_member',
  /** The digital twin — Omniagent agent id + avatar refs + status. */
  TWIN: 'twin',
  /** One turn of a member↔twin conversation (chat or mirrored voice). */
  TWIN_MESSAGE: 'twin_message',
  /** One member's daily check-in — status, AI summary, blockers. */
  CHECKIN: 'checkin',
  /** A twin-suggested action item — pending → added/dismissed (dismissal memory). */
  TASK_SUGGESTION: 'task_suggestion',
  /** A Bitbucket account connected by a user for repository access. */
  BITBUCKET_ACCOUNT: 'bitbucket_account',
  /** Short-lived opaque state token bridging /bitbucket/connect → /bitbucket/oauth/callback. */
  BITBUCKET_OAUTH_STATE: 'bitbucket_oauth_state',
  /** An enrolled Ropeteam desktop-app device — an Ed25519 public key bound to a member. */
  ROPE_DEVICE: 'rope_device',
  /** A one-time enrollment token a member redeems to bind a new device. */
  ROPE_ENROLL_TOKEN: 'rope_enroll_token',
  /** Per-device monotonic sequence counter — the anti-replay high-water mark. */
  ROPE_SEQ: 'rope_seq',
  /** One accepted sync envelope, kept for audit/digest sourcing. TTL ~90 days. */
  ROPE_EVENT: 'rope_event',
  /** The current materialized per-member snapshot (DevSnapshot) — updated on every accepted sync. */
  ROPE_SNAPSHOT: 'rope_snapshot',
  /** A member's provisioned Napster resources — omniagent id + knowledge-base id. */
  ROPE_NAPSTER_PROFILE: 'rope_napster_profile',
  /** A generated Individual Progress Story — a manager-facing member summary for a time window. */
  ROPE_STORY: 'rope_story',
  /** A structured work report — one member's items for a window, each rubric-scored. */
  ROPE_REPORT: 'rope_report',
  /** The team digest — every member's items re-scored by one grader, plus what needs the manager. */
  ROPE_DIGEST: 'rope_digest',
  /** A manager's correction to a score, or their acknowledgement of a win. */
  ROPE_ADJUSTMENT: 'rope_adjustment',
  /** A 1:1 prep card — one member's wins, blockers and open questions. */
  ROPE_PREP: 'rope_prep',
  /** A canonical project — name, aliases absorbing observed drift, rolling member roster. */
  ROPE_PROJECT: 'rope_project',
  /** An AI-maintained living document for one project — PRD or decision log, revised in place. */
  ROPE_PROJECT_DOC: 'rope_project_doc',
  /** One project-scoped collaboration grant — (projectKey, member), invite → accept. */
  ROPE_PROJECT_ACCESS: 'rope_project_access',
  /** One encrypted chunk of a session's conversation turns (Tier 2). */
  ROPE_TRANSCRIPT: 'rope_transcript',
  /** Per-session transcript bookkeeping — turn uuids seen, chunk count, omissions. */
  ROPE_TRANSCRIPT_INDEX: 'rope_transcript_index',
  /** One transcript read — who opened whose conversation, when. Member-visible. */
  ROPE_TRANSCRIPT_ACCESS: 'rope_transcript_access',
  /** One in-app notification for a single recipient — powers the top-bar bell. */
  NOTIFICATION: 'notification',
  /** A tenant — the organization record itself (name, slug, plan, auto-join domains). */
  ORG: 'org',
  ORG_BRANDING: 'org_branding',
  /** One person's membership of one org — their per-org role, profile and status. */
  ORG_MEMBER: 'org_member',
  /** A pending invitation to join an org, redeemed by token. */
  INVITE: 'invite',
  /** An address the mail provider reported undeliverable — bounced, complained, or suppressed. */
  MAIL_SUPPRESSION: 'mail_suppression',
} as const;

export type DocType = (typeof DOC_TYPE)[keyof typeof DOC_TYPE];

/**
 * The document types that are NOT tenant-scoped — the ones stored under the
 * GLOBAL_ORG partition instead of an org's own.
 *
 * This set is the tenancy boundary. PostgresBaseRepository consults it to decide
 * which `org_id` every read and write is aimed at, so membership here is the
 * difference between "shared by every tenant" and "invisible outside one
 * tenant". Getting it wrong is the whole ballgame: a tenant-scoped type listed
 * here leaks across orgs, and a global type left out becomes unreadable in the
 * pre-auth paths that need it.
 *
 * Adding a new DocType therefore means deciding, explicitly, which side of this
 * line it falls on. The default — and the correct answer for essentially all
 * product data — is tenant-scoped, i.e. NOT in this set.
 */
export const GLOBAL_DOC_TYPES: ReadonlySet<DocType> = new Set<DocType>([
  // Identity. One row per human, shared across every org they belong to: the
  // same email signing in must resolve to the same user whichever tenant they
  // then act in, and login happens before any org is known. Deliberately global
  // — all org-specific state (role, display name, manager, onboarding) lives on
  // ORG_MEMBER, so nothing here needs to differ per tenant.
  DOC_TYPE.USER,
  // The tenant record itself. It cannot live inside its own scope: it is what
  // *defines* the scope, and it must be readable before one exists (slug
  // availability checks and org creation both run with no org in context).
  DOC_TYPE.ORG,
  // Issued before we know which org — or even which user — the caller is acting
  // as. An OTP is looked up by email at the very start of sign-in, when there is
  // no tenant to scope it to.
  DOC_TYPE.OTP,
  // Same reasoning as OTP: these short-lived opaque state tokens bridge an
  // outbound OAuth redirect and its callback. The callback arrives as a bare
  // browser request carrying only the state value, with no session and no org.
  DOC_TYPE.GMAIL_OAUTH_STATE,
  DOC_TYPE.JIRA_OAUTH_STATE,
  DOC_TYPE.BITBUCKET_OAUTH_STATE,
  // Deliverability is a property of the address, not of any tenant: the same
  // mailbox bounces whichever org's OTP we send to it. Written by the Resend
  // webhook (an unauthenticated request with no org) and read at issueOtp time
  // (before sign-in, when there is equally no org to scope to).
  DOC_TYPE.MAIL_SUPPRESSION,
]);
