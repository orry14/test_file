// Thin fetch wrapper around team-management-api. Resolves the base URL by
// hostname (see config.ts), attaches the stored JWT (the ORG token once inside
// an org, else the identity token — see authStorage), and unwraps the API's
// `{ success, data }` envelope — throwing the server's error message on failure.
import { config } from '../config';
import { displayNameOf, withFreshWindows } from '@ropeteam/core';
import { clearStoredAuth, loadOrgToken, loadStoredToken } from './authStorage';
import type { AuthUser } from '@appTypes/models';
import type {
  Anchor,
  BlockOutcome,
  Checkin,
  CheckinCall,
  CheckinTurn,
  CheckinType,
  ClimbStage,
  DayBand,
  DevSnapshot,
  DevStatus,
  JudgmentSignals,
  LastShot,
  LiveSitting,
  ModelUsage,
  OneOnOnePrep,
  ProgressStory,
  ProjectDoc,
  ProjectUsage,
  Rollup,
  RubricScore,
  SessionShot,
  SessionSummary,
  SubTask,
  TeamDigest,
  TeamDigestItem,
  TeamInsight,
  TeamInsights,
  TeamNeed,
  TeamSnapshot,
  TrailPoint,
  UsageWindow,
  Windows,
  WorkBlock,
  WorkDay,
  WorkItem,
  WorkItemStatus,
  WorkReport,
} from '@ropeteam/contracts';

/** The user shape returned by the API (see users.types.ts on the backend). */
export interface ApiUser {
  id: string;
  email: string;
  role: 'admin' | 'member';
  status: 'pending' | 'active' | 'invited' | 'deactivated';
  createdAt: string;
  lastLoginAt?: string;
  name?: string;
  avatarDataUrl?: string;
  /** Unset/null → the onboarding wizard should show on next sign-in. */
  onboardingCompletedAt?: string | null;
  tutorialCompletedAt?: string | null;
  /**
   * Who they report to. The org view is built from this and nothing else —
   * null/absent means "not known yet" and renders as Unassigned, never as a
   * guessed parent. Not inferred from `role` (admins aren't a rung) or from the
   * `-int` intern tag (an employment type, not a reporting line).
   */
  managerId?: string | null;
  hideFromPeers?: boolean;
}

/** Per-team role (platform `admin` is separate and outranks both). */
export type ApiTeamRole = 'manager' | 'member';

export interface ApiTeamMembership {
  userId: string;
  role: ApiTeamRole;
  addedAt: string;
}

/** The team shape returned by the API (see teams.types.ts on the backend). */
export interface ApiTeam {
  id: string;
  name: string;
  description?: string;
  color?: string;
  members: ApiTeamMembership[];
  createdBy: string;
  createdAt: string;
}

/** Per-org role — distinct from the legacy global `ApiUser.role`. */
export type ApiOrgRole = 'owner' | 'admin' | 'member';

/** One org the caller can enter — a row of the post-login org picker. */
export interface ApiOrgMembershipSummary {
  orgId: string;
  slug: string;
  name: string;
  role: ApiOrgRole;
}

export interface VerifyOtpResponse {
  /** An IDENTITY token — org selection/creation only, no product endpoints. */
  accessToken: string;
  tokenType: 'Bearer';
  user: ApiUser;
  /** Route on its length: 0 → create an org, 1 → switch in, >1 → picker. */
  memberships: ApiOrgMembershipSummary[];
}

export interface SwitchOrgResponse {
  /** An ORG token for `orgId` — THE token for every product call. */
  accessToken: string;
  tokenType: 'Bearer';
  orgId: string;
  role: ApiOrgRole;
}

export interface OtpRequestResponse {
  message: string;
  expiresInSeconds: number;
}

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  body?: unknown;
  /** Skip attaching the Authorization header (public auth endpoints). */
  noAuth?: boolean;
}

/** Error carrying the HTTP status so callers can branch (e.g. 401 → sign out). */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/**
 * A 401 under an ORG token means the token was revoked server-side (role
 * change / removal) — the session is dead now, not at TTL expiry. Clear it and
 * restart at the login screen. Login-flow 401s (bad OTP etc.) are `noAuth`
 * requests and never reach here.
 */
const handleUnauthorized = (status: number): void => {
  if (status !== 401 || !loadOrgToken()) return;
  clearStoredAuth();
  window.location.replace('/login');
};

async function request<T>(path: string, opts: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (!opts.noAuth) {
    const token = loadStoredToken();
    if (token) headers.Authorization = `Bearer ${token}`;
  }

  const res = await fetch(`${config.apiBaseUrl}${path}`, {
    method: opts.method ?? (opts.body ? 'POST' : 'GET'),
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });

  let payload: unknown = null;
  try {
    payload = await res.json();
  } catch {
    /* empty / non-JSON body */
  }

  const body = payload as { success?: boolean; data?: T; error?: string } | null;
  if (!res.ok || body?.success === false) {
    if (!opts.noAuth) handleUnauthorized(res.status);
    const message = body?.error || `Request failed (${res.status})`;
    throw new ApiError(message, res.status);
  }
  // Envelope: { success: true, data }. Fall back to the raw payload if a route
  // ever returns unwrapped.
  return (body?.data ?? (payload as T)) as T;
}

/** Public runtime metadata from GET /api/meta (see api meta.controller.ts). */
export interface ApiMeta {
  env: string;
  dataMode: 'real' | 'demo';
  dataContainer: string;
}

export const metaApi = {
  /** Runtime metadata — notably `dataMode` (real|demo). Public, no auth. */
  get: () => request<ApiMeta>('/api/meta', { method: 'GET', noAuth: true }),
};

export const authApi = {
  /** Sign up / start login — whitelisted domains only. Triggers an OTP email.
   *  `captchaToken` is a Cloudflare Turnstile token, sent only when the widget
   *  is enabled (VITE_TURNSTILE_SITE_KEY set); JSON.stringify drops it otherwise. */
  signup: (email: string, captchaToken?: string) =>
    request<OtpRequestResponse>('/api/auth/signup', { body: { email, captchaToken }, noAuth: true }),
  /** Resend an OTP for an existing email. */
  requestOtp: (email: string, captchaToken?: string) =>
    request<OtpRequestResponse>('/api/auth/request-otp', {
      body: { email, captchaToken },
      noAuth: true,
    }),
  /** Verify an OTP → IDENTITY token + the user + their org memberships. */
  verifyOtp: (email: string, otp: string) =>
    request<VerifyOtpResponse>('/api/auth/verify-otp', { body: { email, otp }, noAuth: true }),
  /** Enter an org (identity or org bearer) → the ORG token for it. */
  switchOrg: (orgId: string) =>
    request<SwitchOrgResponse>('/api/auth/switch-org', { body: { orgId } }),
};

/* ----------------------------------------------------------------- orgs ---- */

/** The tenant record (see orgs.types.ts on the backend). */
export interface ApiOrg {
  id: string;
  slug: string;
  name: string;
  autoJoinDomains: string[];
  timezone: string;
  plan: string;
  seatLimit: number;
  createdBy: string;
  createdAt: string;
  /** Tier 1½ — desktops may sync repo-relative file paths per session. */
  workDetail?: boolean;
  /** Tier 2 — desktops may sync conversations, secrets redacted. Implies workDetail. */
  transcriptSync?: boolean;
}

/** One person's membership of one org (see orgs.types.ts on the backend). */
export interface ApiOrgMembership {
  id: string;
  orgId: string;
  userId: string;
  email: string;
  role: ApiOrgRole;
  status: 'invited' | 'active' | 'deactivated';
  joinedAt: string;
  displayName?: string;
  avatarDataUrl?: string;
  managerId?: string | null;
  hideFromPeers?: boolean;
  onboardingCompletedAt?: string | null;
  digestCadence?: 'off' | 'daily' | 'weekly';
  stuckMatchOptOut?: boolean;
}

export interface CreateOrgResponse {
  org: ApiOrg;
  membership: ApiOrgMembership;
  /** An ORG token for the new org — the caller is already inside it. */
  accessToken: string;
  tokenType: 'Bearer';
}

export interface SlugAvailability {
  /** The normalised form the server actually checked — echo it in the form. */
  slug: string;
  available: boolean;
  reason?: 'invalid' | 'reserved' | 'taken';
  /** Human-readable explanation, present whenever `available` is false. */
  message?: string;
}

/** One row of the org switcher (GET /api/me/orgs). */
export interface ApiOrgSummary {
  orgId: string;
  slug: string;
  name: string;
  timezone: string;
  role: ApiOrgRole;
  joinedAt: string;
  /** The org's logo — the switcher wears it per row. Older APIs omit it. */
  logoDataUrl?: string | null;
}

/** Every org the caller can enter — memberships with org name/slug. */
const listMyOrgs = () => request<ApiOrgSummary[]>('/api/me/orgs');

export interface ApiOrgBranding {
  name: string;
  logoDataUrl: string | null;
}

export const orgsApi = {
  /** The org this token is scoped to, plus the caller's membership of it. */
  current: () => request<{ org: ApiOrg; membership: ApiOrgMembership }>('/api/orgs/current'),
  /**
   * Admin/owner only. The timezone is what work-report days and digest weeks
   * key to — where this org's "today" begins.
   */
  update: (body: {
    name?: string;
    timezone?: string;
    autoJoinDomains?: string[];
    workDetail?: boolean;
    transcriptSync?: boolean;
  }) => request<ApiOrg>('/api/orgs/current', { method: 'PATCH', body }),
  /** The caller's own per-member preferences — digest cadence and the stuck↔solved matcher. */
  preferences: (body: { digestCadence?: 'off' | 'daily' | 'weekly'; stuckMatchOptOut?: boolean }) =>
    request<ApiOrgMembership>('/api/orgs/current/preferences', { method: 'PATCH', body }),
  /**
   * Admin/owner only. Change a member's role in THIS org — the membership role
   * authorization actually reads, not the legacy global user role. Owner grants
   * and last-owner demotions are gated server-side.
   */
  setMemberRole: (userId: string, role: ApiOrgRole) =>
    request<ApiOrgMembership>(`/api/orgs/current/members/${encodeURIComponent(userId)}/role`, {
      method: 'PATCH',
      body: { role },
    }),
  /** The org's own logo. Separate from `current` so the hot org read stays small. */
  branding: () => request<ApiOrgBranding>('/api/orgs/current/branding'),
  /** Admin only. Pass null to clear. */
  setBranding: (logoDataUrl: string | null) =>
    request<ApiOrgBranding>('/api/orgs/current/branding', {
      method: 'PATCH',
      body: { logoDataUrl },
    }),
  /** Create an org (identity bearer). Returns an ORG token — no switch needed. */
  create: (body: { name: string; slug?: string; timezone?: string }) =>
    request<CreateOrgResponse>('/api/orgs', { body }),
  /** Live slug check for the create-org form (identity bearer). */
  slugAvailable: (slug: string) =>
    request<SlugAvailability>(`/api/orgs/slug-available?slug=${encodeURIComponent(slug)}`),
  myOrgs: listMyOrgs,
  /** Alias of {@link orgsApi.myOrgs} — OrgSwitcher imports this name. */
  mine: listMyOrgs,
};

/* -------------------------------------------------------------- invites ---- */

/** What an invite link shows before accepting. Bad/used/expired tokens 404. */
export interface ApiInvitePreview {
  orgName: string;
  inviterName: string;
  email: string;
  expiresAt: string;
}

/** Accept, phase one: an OTP was emailed to the invited address. */
export interface InviteOtpChallenge {
  requiresOtp: true;
  expiresInSeconds: number;
}

/** Accept, phase two: membership created — `accessToken` is an ORG token. */
export interface InviteAccepted {
  requiresOtp: false;
  accessToken: string;
  tokenType: 'Bearer';
  orgId: string;
  role: ApiOrgRole;
  /** Present when the inviter picked a team; route the newcomer there. */
  teamId?: string;
}

/** One row of the pending-invitations list (GET /api/orgs/current/invites). */
export interface ApiPendingInvite {
  id: string;
  email: string;
  role: ApiOrgRole;
  invitedBy: string;
  createdAt: string;
  expiresAt: string;
  teamId?: string;
}

/**
 * Outcome of an invite batch. `skipped` is not an error list — already-members
 * and already-invited addresses are expected, and the admin needs to see which
 * were which rather than have the whole request fail.
 */
export interface ApiCreateInvitesResult {
  invited: { id: string; email: string; role: ApiOrgRole; expiresAt: string }[];
  skipped: { email: string; reason: string }[];
  /** Created but the email bounced at send time — they exist, nobody was told. */
  failed: { email: string; reason: string }[];
}

export const invitesApi = {
  /** Invite addresses into the current org — each is emailed a single-use link. */
  create: (emails: string[], opts: { role?: ApiOrgRole; teamId?: string } = {}) =>
    request<ApiCreateInvitesResult>('/api/orgs/current/invites', {
      body: { emails, ...(opts.role ? { role: opts.role } : {}), ...(opts.teamId ? { teamId: opts.teamId } : {}) },
    }),
  /** Outstanding invitations for the current org (admin-only). */
  listPending: () => request<ApiPendingInvite[]>('/api/orgs/current/invites'),
  /** Revoke a pending invitation — its link stops working. */
  revoke: (id: string) =>
    request<void>(`/api/orgs/current/invites/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  /** Preview an invite (public). */
  preview: (token: string) =>
    request<ApiInvitePreview>(`/api/invites/${encodeURIComponent(token)}`, { noAuth: true }),
  /** Redeem an invite (public). No `otp` → OTP challenge; with it → ORG token. */
  accept: (token: string, otp?: string) =>
    request<InviteOtpChallenge | InviteAccepted>(
      `/api/invites/${encodeURIComponent(token)}/accept`,
      { body: otp ? { otp } : {}, noAuth: true },
    ),
};

export interface ApiSeatUsage {
  active: number;
  invited: number;
  pending: number;
  used: number;
  limit: number;
  free: number;
}

export interface ApiPlatformOrg {
  id: string;
  name: string;
  slug: string;
  seats: ApiSeatUsage;
}

/**
 * Platform-operator surface — seat limits across every org. Only addresses on
 * the API's `AUTH_PLATFORM_OPERATOR_EMAILS` can reach it; everyone else gets a
 * 404 from `listOrgs`/`setSeatLimit`, which is why `me()` exists to ask first.
 */
export const platformApi = {
  me: () => request<{ operator: boolean }>('/api/platform/me'),
  listOrgs: () => request<ApiPlatformOrg[]>('/api/platform/orgs'),
  setSeatLimit: (orgId: string, seatLimit: number) =>
    request<ApiPlatformOrg>(`/api/platform/orgs/${encodeURIComponent(orgId)}/seat-limit`, {
      method: 'PATCH',
      body: { seatLimit },
    }),
};

export const usersApi = {
  /** Current user — validates the token on app boot. */
  me: () => request<ApiUser>('/api/me'),
  /** Assignable roster (active + invited) — team pickers, any signed-in role. */
  list: () => request<ApiUser[]>('/api/users'),
  /** Full roster including deactivated — admin-only (roles management). */
  listAll: () => request<ApiUser[]>('/api/users/all'),
  /** Invite a teammate by email (admin-only). Returns the created `invited` user. */
  invite: (email: string, name?: string) =>
    request<ApiUser>('/api/users/invite', { body: { email, ...(name ? { name } : {}) } }),
  /**
   * Set who someone reports to (admin-only). `null` clears the line and returns
   * them to Unassigned. The API rejects self-management and reporting cycles.
   */
  setManager: (id: string, managerId: string | null) =>
    request<ApiUser>(`/api/users/${id}/manager`, { method: 'PATCH', body: { managerId } }),
  /**
   * Change someone's PLATFORM role (admin ⇄ member) — admin-only, never your
   * own. DB-authoritative; the bootstrap allowlist only elevates.
   */
  setRole: (id: string, role: 'admin' | 'member') =>
    request<ApiUser>(`/api/users/${id}/role`, { method: 'PATCH', body: { role } }),
  /** Hide someone's work from teammates — their manager and admins still see it. */
  setPeerVisibility: (id: string, hidden: boolean) =>
    request<ApiUser>(`/api/users/${id}/peer-visibility`, { method: 'PATCH', body: { hidden } }),
  /**
   * Remove a user from the roster — NOT destructive. Resets them to 'pending'
   * (drops off every roster page); their data is untouched, and logging back
   * in restores them automatically. Admin-only, never your own.
   */
  remove: (id: string) => request<ApiUser>(`/api/users/${id}/remove`, { method: 'POST' }),
  /** Mark onboarding done for the current user (idempotent). */
  completeOnboarding: () => request<ApiUser>('/api/me/onboarding/complete', { method: 'POST' }),

  /**
   * Bulk-import a roster from a filled-in CSV (admin-only) — the batch version
   * of {@link usersApi.invite}. Returns a per-row summary (created / skipped /
   * errors). Uploaded as multipart, mirroring twinApi.createFor.
   */
  importRoster: async (file: File): Promise<RosterImportResult> => {
    const token = loadStoredToken();
    const form = new FormData();
    form.append('file', file);
    const res = await fetch(`${config.apiBaseUrl}/api/users/import`, {
      method: 'POST',
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      body: form,
    });
    const body = (await res.json().catch(() => null)) as
      | { success?: boolean; data?: RosterImportResult; error?: string }
      | null;
    if (!res.ok || body?.success === false) {
      handleUnauthorized(res.status);
      throw new ApiError(body?.error || `Import failed (${res.status})`, res.status);
    }
    return body?.data as RosterImportResult;
  },

  /**
   * Download the roster CSV template (admin-only). The endpoint requires an
   * auth header, so we fetch it as a blob and trigger a browser download rather
   * than linking to it directly.
   */
  downloadImportTemplate: async (): Promise<void> => {
    const token = loadStoredToken();
    const res = await fetch(`${config.apiBaseUrl}/api/users/import/template`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (!res.ok) {
      handleUnauthorized(res.status);
      throw new ApiError(`Could not download template (${res.status})`, res.status);
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'roster-template.csv';
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  },
};

/** One row's outcome from a bulk roster import (see api users.service.ts). */
export interface RosterImportResult {
  totalRows: number;
  created: string[];
  skipped: { email: string; reason: string }[];
  errors: { row: number; email?: string; reason: string }[];
}

/* ---------------------------------------------------------------- tasks ---- */

export const TASK_STATUSES = ['not_started', 'in_progress', 'blocked', 'submitted', 'done'] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];
export const TASK_PRIORITIES = ['P1', 'P2', 'P3', 'P4'] as const;
export type TaskPriority = (typeof TASK_PRIORITIES)[number];
export const TASK_SOURCES = ['email', 'jira', 'checkin', 'chat', 'direct'] as const;
export type TaskSource = (typeof TASK_SOURCES)[number];

export interface ApiTaskHistoryEvent {
  kind: 'created' | 'status' | 'priority' | 'assign' | 'deadline' | 'edit' | 'delete';
  by: string;
  at: string;
  note?: string;
}

/** The task shape returned by the API (see tasks.types.ts on the backend). */
export interface ApiTask {
  id: string;
  title: string;
  notes: string;
  source: TaskSource;
  sourceLink?: string;
  ownerId: string;
  createdById: string;
  teamId?: string;
  priority: TaskPriority;
  deadline?: string;
  status: TaskStatus;
  completedAt?: string | null;
  confidence?: number | null;
  createdAt: string;
  lastUpdate: string;
  history: ApiTaskHistoryEvent[];
}

export interface TaskListQuery {
  ownerId?: string;
  teamId?: string;
  status?: TaskStatus;
  source?: TaskSource;
}

export const tasksApi = {
  /** Role-scoped listing — admins all, managers their teams’, members their own. */
  list: (q: TaskListQuery = {}) => {
    const params = new URLSearchParams(
      Object.entries(q).filter(([, v]) => v !== undefined) as [string, string][],
    ).toString();
    return request<ApiTask[]>(`/api/tasks${params ? `?${params}` : ''}`);
  },
  create: (body: {
    title: string;
    notes?: string;
    source?: TaskSource;
    sourceLink?: string;
    ownerId?: string;
    teamId?: string;
    priority?: TaskPriority;
    deadline?: string;
  }) => request<ApiTask>('/api/tasks', { body }),
  update: (
    id: string,
    body: Partial<{
      title: string;
      notes: string;
      ownerId: string;
      teamId: string;
      priority: TaskPriority;
      deadline: string | null;
      status: TaskStatus;
    }>,
  ) => request<ApiTask>(`/api/tasks/${id}`, { method: 'PATCH', body }),
  remove: (id: string) => request<void>(`/api/tasks/${id}`, { method: 'DELETE' }),
};

/* -------------------------------------------------------- notifications ---- */

/** Visual accent — mirrors the backend NotificationTone. */
export type ApiNotificationTone = 'primary' | 'warning' | 'success' | 'info';

/**
 * What the notification is about. v1 emits only the four task-driven kinds;
 * the rest are declared (so the UI icon map is exhaustive) and light up as
 * their backend producers land. Keep in sync with notifications.types.ts.
 */
export type ApiNotificationKind =
  | 'task_assigned'
  | 'task_blocked'
  | 'task_submitted'
  | 'task_done'
  | 'task_deadline'
  | 'session_reply'
  | 'mention'
  | 'twin_nudge'
  | 'checkin_recorded'
  | 'added_to_team'
  | 'integration_status'
  | 'member_joined'
  | 'join_request'
  | 'checkins_summary';

/** The notification shape returned by the API (see notifications.types.ts). */
export interface ApiNotification {
  id: string;
  recipientId: string;
  kind: ApiNotificationKind;
  tone: ApiNotificationTone;
  title: string;
  body: string;
  /** Deep link to the origin (e.g. `/tasks/:id`). */
  link?: string;
  actorId?: string;
  entityType?: 'task' | 'team' | 'checkin' | 'chat' | 'user' | 'integration';
  entityId?: string;
  read: boolean;
  createdAt: string;
}

export interface NotificationListQuery {
  unreadOnly?: boolean;
  before?: string;
  limit?: number;
}

export const notificationsApi = {
  /** My notifications, newest first (server scopes to the caller). */
  list: (q: NotificationListQuery = {}) => {
    const params = new URLSearchParams(
      Object.entries(q)
        .filter(([, v]) => v !== undefined)
        .map(([k, v]) => [k, String(v)]),
    ).toString();
    return request<ApiNotification[]>(`/api/notifications${params ? `?${params}` : ''}`);
  },
  /** Cheap badge poll — my unread count. */
  unreadCount: () => request<{ count: number }>('/api/notifications/unread-count'),
  markRead: (id: string) =>
    request<ApiNotification | null>(`/api/notifications/${id}/read`, { method: 'PATCH' }),
  markAllRead: () =>
    request<{ updated: number }>('/api/notifications/read-all', { method: 'POST' }),
};

/* ----------------------------------------------------------------- twin ---- */

export interface ApiTwin {
  id: string;
  ownerUserId: string;
  agentId?: string;
  status: 'none' | 'ready' | 'failed';
  createdAt: string;
  readyAt?: string;
  failureReason?: string;
}

export interface ApiTwinMessage {
  id: string;
  twinId: string;
  memberId: string;
  role: 'user' | 'twin';
  text: string;
  via: 'chat' | 'voice';
  kind: 'checkin' | 'free';
  createdAt: string;
}

export interface ApiCheckin {
  id: string;
  memberId: string;
  date: string;
  status: 'in_progress' | 'completed';
  summary?: string;
  blockers: { text: string; detectedAt: string }[];
  completedVia?: 'chat' | 'voice';
  startedAt: string;
  completedAt?: string;
}

/** One member's line in the admin check-in digest (GET /api/twin/checkins/digest). */
export interface ApiCheckinDigestEntry {
  memberId: string;
  name: string;
  checkedIn: boolean;
  status: 'blocked' | 'done' | 'in_progress' | 'not_checked_in';
  summary: string | null;
  blockers: { text: string; detectedAt: string }[];
}

/** The Edo digest for a day — coverage stats + escalations + every member's line. */
export interface ApiCheckinDigest {
  date: string;
  stats: { total: number; checkedIn: number; blocked: number; notCheckedIn: number };
  escalations: ApiCheckinDigestEntry[];
  entries: ApiCheckinDigestEntry[];
}

export interface ApiTaskSuggestion {
  id: string;
  memberId: string;
  contentHash: string;
  title: string;
  notes?: string;
  state: 'pending' | 'added' | 'dismissed';
  taskId?: string;
  createdAt: string;
  resolvedAt?: string;
}

/** A person's twin: callable (has avatar) vs chat-only. */
export interface ApiTwinStatus {
  userId: string;
  configured: boolean;
  hasAvatar: boolean;
  previewUrl?: string;
  agentId?: string;
  companionId?: string;
}

/** An Omniagent agent offered in the twin picker. */
export interface ApiAgentOption {
  id: string;
  name?: string;
  companionId?: string;
  previewUrl?: string;
}

export const twinApi = {
  /** Leader twin status — null until an admin provisions it. */
  get: () => request<ApiTwin | null>('/api/twin'),
  /** Agents to choose from when setting up a twin. */
  agents: () => request<ApiAgentOption[]>('/api/twin/agents'),
  /** A person's twin status (call/chat gating). */
  statusFor: (userId: string) => request<ApiTwinStatus>(`/api/twin/for/${userId}`),
  /** Assign an agent as a person's twin (self, or admin for anyone). */
  setFor: (userId: string, agentId: string) =>
    request<ApiTwinStatus>(`/api/twin/for/${userId}`, { body: { agentId } }),
  /** Clear a person's twin. */
  unsetFor: (userId: string) =>
    request<ApiTwinStatus>(`/api/twin/for/${userId}`, { method: 'DELETE' }),
  /**
   * Create a NEW twin from a photo (+ optional voice) and assign it. Multipart
   * upload — goes through a bespoke fetch (the JSON `request` helper can't send
   * FormData). Returns the resulting twin status.
   */
  createFor: async (userId: string, form: FormData): Promise<ApiTwinStatus> => {
    const token = loadStoredToken();
    const res = await fetch(`${config.apiBaseUrl}/api/twin/for/${userId}/create`, {
      method: 'POST',
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      body: form,
    });
    const body = (await res.json().catch(() => null)) as
      | { success?: boolean; data?: ApiTwinStatus; error?: string }
      | null;
    if (!res.ok || body?.success === false) {
      handleUnauthorized(res.status);
      throw new ApiError(body?.error || `Request failed (${res.status})`, res.status);
    }
    return (body?.data ?? body) as ApiTwinStatus;
  },
  /** Mint a call connection to a specific person's twin (503 if chat-only). */
  connectionTo: (userId: string) =>
    request<unknown>(`/api/twin/for/${userId}/connections`, { method: 'POST' }),
  /** Create the twin on the Omniagent platform (admin; needs the API key). */
  provision: () => request<ApiTwin>('/api/twin/provision', { method: 'POST' }),
  /** Mint a voice/video connection payload (503 until platform configured). */
  connection: () => request<unknown>('/api/twin/connections', { method: 'POST' }),
  messages: (after?: string) =>
    request<ApiTwinMessage[]>(
      `/api/twin/messages${after ? `?after=${encodeURIComponent(after)}` : ''}`,
    ),
  send: (text: string) =>
    request<{ message: ApiTwinMessage; reply: ApiTwinMessage | null }>('/api/twin/messages', {
      body: { text },
    }),
  /** Today's check-in (server decides what "today" is — team timezone). */
  checkinToday: () => request<ApiCheckin | null>('/api/twin/checkins/today'),
  startCheckin: () => request<ApiCheckin>('/api/twin/checkins/start', { method: 'POST' }),
  completeCheckin: (summary: string) =>
    request<ApiCheckin>('/api/twin/checkins/complete', { body: { summary } }),
  checkins: (q: { memberId?: string; date?: string } = {}) => {
    const params = new URLSearchParams(
      Object.entries(q).filter(([, v]) => v !== undefined) as [string, string][],
    ).toString();
    return request<ApiCheckin[]>(`/api/twin/checkins${params ? `?${params}` : ''}`);
  },
  /** Admin (Edo) check-in digest for a day — per-member status + escalations. */
  digest: (date?: string) =>
    request<ApiCheckinDigest>(
      `/api/twin/checkins/digest${date ? `?date=${encodeURIComponent(date)}` : ''}`,
    ),
  suggestions: () => request<ApiTaskSuggestion[]>('/api/twin/suggestions'),
  acceptSuggestion: (id: string) =>
    request<ApiTaskSuggestion>(`/api/twin/suggestions/${id}/accept`, { method: 'POST' }),
  dismissSuggestion: (id: string) =>
    request<ApiTaskSuggestion>(`/api/twin/suggestions/${id}/dismiss`, { method: 'POST' }),
};

/* ------------------------------------------------------------- ropeteam ---- */
// The Ropeteam desktop app syncs each member's work + recorded daily check-in
// calls to the backend `ropeteam` module. Here we only read what we render: a
// member's recorded check-in calls (transcript + Edo's recap). The snapshot
// carries much more (sessions, windows, signals) — typed loosely as we grow into it.

export type ApiCheckinTurn = CheckinTurn;

export type ApiCheckinCall = CheckinCall;

/* ----------------------------------------------------------------- chat ---- */

export interface ApiReaction {
  emoji: string;
  count: number;
  /** True when one of the reactions is the READER's — per person, never shared. */
  mine: boolean;
  /** Who reacted, for a hover label. Per message only — never summed per person. */
  userIds?: string[];
}

export interface ApiChatMessage {
  id: string;
  threadKey: string;
  fromId: string;
  /** The DM recipient. Absent on channel and session-thread messages. */
  toId?: string | null;
  text: string;
  createdAt: string;
  /** The message this replies to (Slack-style reply threads). */
  replyTo?: string | null;
  /** Read-side only: the author's name and photo on channel/session messages,
   *  for authors outside the reader's directory. */
  fromName?: string;
  fromAvatarUrl?: string;
  /** Read-side only, computed per reader — never stored on the message. */
  reactions?: ApiReaction[];
  replyCount?: number;
  lastReplyAt?: string | null;
  editedAt?: string | null;
  deletedAt?: string | null;
  threadKind?: 'dm' | 'channel' | 'session';
  readAt?: string | null;
  /** Set once the message has been promoted to a task. */
  taskId?: string | null;
}

export interface ApiChatThread {
  threadKey: string;
  peerId: string;
  lastMessage: ApiChatMessage;
  unread: number;
}

/** Which kind of thread a key names — mirrors the server's ThreadKind. */
export type ApiThreadKind = 'dm' | 'channel' | 'session';

/** One openable channel. */
export interface ApiChatChannelRow {
  threadKey: string;
  name: string;
  unread: boolean;
  preview: string;
  lastMessageAt: string | null;
}

/** One person I may DM. */
export interface ApiChatPersonRow {
  userId: string;
  name: string;
  threadKey: string;
  unread: boolean;
  preview: string;
  lastMessageAt: string | null;
  /** Their photo when they have one; UserAvatar falls back to initials. */
  avatarUrl?: string;
}

/** Everything the chat sidebar needs in one read. */
/** The reader. `people` excludes them by design, so their own avatar lives here. */
export interface ApiChatSelf {
  userId: string;
  name: string;
  avatarUrl?: string;
}

export interface ApiChatDirectory {
  channels: ApiChatChannelRow[];
  people: ApiChatPersonRow[];
  sessions: ApiThreadInboxRow[];
  me?: ApiChatSelf;
}

/** One row of the unified inbox: DMs, channels and shared session threads. */
export interface ApiThreadInboxRow {
  threadKey: string;
  threadKind: ApiThreadKind;
  lastMessageAt: string;
  lastMessageFrom: string;
  preview: string;
  unread: boolean;
  /** The other participant, on DM rows only. */
  peerId?: string;
}

export const chatApi = {
  /** Promote a message into a task (source `chat`). Idempotent. */
  toTask: (messageId: string, body: { ownerId?: string; title?: string; teamId?: string } = {}) =>
    request<{ message: ApiChatMessage; taskId: string }>(
      `/api/chat/messages/${messageId}/task`,
      { body },
    ),

  // ── threads: channels, DMs and shared sessions on one substrate ──────────

  /** Every thread I belong to, newest first. */
  inbox: () => request<ApiThreadInboxRow[]>('/api/chat/inbox'),

  /** Deep search over chat + stored conversations — door-checked per hit. */
  search: (q: string) =>
    request<{
      results: {
        kind: 'message' | 'session';
        rank?: number;
        threadKey?: string;
        messageId?: string;
        preview?: string;
        fromId?: string;
        createdAt?: string;
        memberId?: string;
        sessionId?: string;
        title?: string;
        project?: string;
        endedAt?: string;
      }[];
    }>('/api/search', { method: 'POST', body: { q } }),

  /**
   * Everything I can OPEN — channels from my teams, people I may DM, shared
   * sessions. Distinct from the inbox, which only knows threads that already
   * have messages; without this a new member sees an empty app.
   */
  directory: () => request<ApiChatDirectory>('/api/chat/directory'),

  /**
   * Messages in one thread by key. `after` is a composite `<createdAt>|<id>`
   * cursor — never a bare timestamp, so two messages sharing a millisecond can
   * neither be skipped nor delivered twice.
   */
  threadMessages: (threadKey: string, after?: string) =>
    request<ApiChatMessage[]>(
      `/api/chat/thread/${encodeURIComponent(threadKey)}${
        after ? `?after=${encodeURIComponent(after)}` : ''
      }`,
    ),

  postToThread: (threadKey: string, text: string, replyTo?: string) =>
    request<ApiChatMessage>(`/api/chat/thread/${encodeURIComponent(threadKey)}`, {
      body: replyTo ? { text, replyTo } : { text },
    }),

  threadReplies: (threadKey: string, parentId: string) =>
    request<ApiChatMessage[]>(
      `/api/chat/thread/${encodeURIComponent(threadKey)}/replies/${encodeURIComponent(parentId)}`,
    ),

  /** A channel's members — avatar, name and org-role badge, scoped server-side. */
  channelMembers: (threadKey: string) =>
    request<
      { userId: string; name: string; avatarUrl?: string; role?: 'owner' | 'admin' | 'member' }[]
    >(`/api/chat/thread/${encodeURIComponent(threadKey)}/members`),

  /** Toggle: the same call adds and removes, which is what a pill click means. */
  react: (threadKey: string, messageId: string, emoji: string) =>
    request<{ messageId: string; reactions: ApiReaction[] }>(
      `/api/chat/thread/${encodeURIComponent(threadKey)}/messages/${encodeURIComponent(
        messageId,
      )}/react`,
      { body: { emoji } },
    ),

  editMessage: (threadKey: string, id: string, text: string) =>
    request<ApiChatMessage>(
      `/api/chat/thread/${encodeURIComponent(threadKey)}/messages/${encodeURIComponent(id)}`,
      { method: 'PATCH', body: { text } },
    ),

  /** A tombstone, not a row removal — the thread cursor depends on the row. */
  deleteMessage: (threadKey: string, id: string) =>
    request<ApiChatMessage>(
      `/api/chat/thread/${encodeURIComponent(threadKey)}/messages/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
    ),

  markThreadRead: (threadKey: string) =>
    request<{ readCursor: string | null }>(
      `/api/chat/thread/${encodeURIComponent(threadKey)}/read`,
      { method: 'POST' },
    ),
};

/** Cursor for `threadMessages` — mirrors the server's `cursorOf`. */
export const chatCursorOf = (m: Pick<ApiChatMessage, 'createdAt' | 'id'>): string =>
  `${m.createdAt}|${m.id}`;

/** Per-user integration connection flags (see integrations-status.controller.ts). */
export interface ApiUserIntegrationStatus {
  userId: string;
  gmail: boolean;
  jira: boolean;
}

export const integrationsApi = {
  /** Connection flags for every roster user — admins and team managers only. */
  status: () => request<ApiUserIntegrationStatus[]>('/api/integrations/status'),
};

/** Per-member "today's work" counts (see activity.service.ts). */
export interface ApiMemberActivityToday {
  userId: string;
  tasks: number;
  jira: number;
  commits: number;
}

export const activityApi = {
  /** Today's activity board — admins and team managers only; server-cached ~5 min. */
  today: () => request<ApiMemberActivityToday[]>('/api/activity/today'),
};

/* -------------------------------------------------------------- ropeteam --- */
// The Api* names below are the web's historical spelling of the ropeteam wire
// contract; each is now an alias to the server-truth type in @ropeteam/contracts.
// `signals` is client-computed by the Ropeteam desktop app and may be
// legitimately empty for anyone whose laptop hasn't started syncing judgment
// signals yet — never treat absence as "fine".

export type RopeDevStatus = DevStatus;
export type RopeClimbStage = ClimbStage;
export type RopeCheckinType = CheckinType;

export type ApiRopeProjectUsage = ProjectUsage;
export type ApiRopeUsageWindow = UsageWindow;
export type ApiRopeWindows = Windows;
export type ApiRopeTrailPoint = TrailPoint;
export type ApiRopeLiveSitting = LiveSitting;
export type ApiRopeCheckin = Checkin;
export type ApiRopeSubTask = SubTask;
export type ApiRopeSessionShot = SessionShot;
export type ApiRopeLastShot = LastShot;
export type ApiRopeSessionSummary = SessionSummary;
export type ApiRopeModelUsage = ModelUsage;
export type ApiRopeJudgmentSignals = JudgmentSignals;
export type ApiRopeStoryGen = NonNullable<DevSnapshot['storyGen']>;
export type ApiDevSnapshot = DevSnapshot;

/** 1-5, low to high. Ordinal — never averaged into one figure. */
export type ApiRubricScore = RubricScore;
export type ApiWorkItemStatus = WorkItemStatus;
export type ApiWorkItem = WorkItem;

/** One member's structured report for a window — the story's successor. */
export type ApiDayBand = DayBand;
export type ApiBlockOutcome = BlockOutcome;
export type ApiWorkBlock = WorkBlock;
export type ApiWorkDay = WorkDay;
export type ApiWorkReport = WorkReport;

export type ApiTeamNeed = TeamNeed;
export type ApiTeamDigestItem = TeamDigestItem;

/** A pattern the SERVER found in the reports — arithmetic, not a model judgement. */
export type ApiTeamInsight = TeamInsight;

export type ApiOneOnOnePrep = OneOnOnePrep;

/** The org-wide digest, served merged with its read-time computed insights. */
export type ApiTeamDigest = TeamDigest & TeamInsights;

/**
 * A generated Individual Progress Story — the manager-facing narrative for one
 * member over one time window.
 */
export type ApiProgressStory = ProgressStory;

/** Body of POST /api/ropeteam/story (see StoryRequestDto on the backend). */
export interface ApiStoryRequest {
  memberId: string;
  /** Inclusive window start (ISO). Omitted = all time. */
  from?: string;
  /** Window end (ISO). Omitted = now. */
  to?: string;
  /** Human label for the timeframe, e.g. "This Week" (max 60 chars). */
  window?: string;
  /** Force a fresh generation instead of the cached story for this window. */
  refresh?: boolean;
}

export type ApiRopeAnchor = Anchor;
export type ApiRopeRollup = Rollup;
export type ApiTeamSnapshot = TeamSnapshot;

export type ApiRopeDeviceStatus = 'active' | 'revoked';

/** An Ed25519 device bound to a member — one row per enrolled Ropeteam install. */
export interface ApiRopeDevice {
  id: string;
  memberId: string;
  deviceId: string;
  status: ApiRopeDeviceStatus;
  enrolledAt: string;
  revokedAt?: string;
  displayName?: string;
  deviceInfo?: { hostname?: string; os?: string; appVersion?: string };
}

/** Snapshot names are computed server-side and can go stale (or be a raw
 *  email); re-derive them at the boundary so no page renders one verbatim. */
const withDisplayName = (dev: ApiDevSnapshot): ApiDevSnapshot => ({
  ...dev,
  name: displayNameOf(dev.name, dev.email),
});

/** The today/yesterday window shift (stale "today" rolled into yesterday) is
 *  @ropeteam/core's `withFreshWindows` — shared with the desktop's
 *  `toDevCardShape`, so the two walls agree by construction. */
const atTheBoundary = (dev: ApiDevSnapshot): ApiDevSnapshot => withFreshWindows(withDisplayName(dev));

export type ApiProjectAccessStatus =
  | 'pending'
  /** The member asked; an approver has yet to answer. Opens nothing. */
  | 'requested'
  | 'active'
  | 'revoked'
  | 'declined';

export interface ApiProjectAccess {
  id: string;
  projectKey: string;
  projectName?: string;
  memberId: string;
  status: ApiProjectAccessStatus;
  scopes: string[];
  invitedBy: string;
  invitedAt: string;
  respondedAt?: string;
  note?: string;
}


/** Graded attribution as the API returns it. Grades are closed unions. */
export interface ApiWorkAttribution {
  projectKey: string;
  projectName: string;
  workDetail: boolean;
  feature?: {
    matched: boolean;
    sessionsMatched: number;
    decisions: { title: string; date: string }[];
    members: {
      memberId: string;
      memberName: string;
      confidence: 'confirmed' | 'inferred';
      basis: { committedSessions: number; decisionCitations: number; matchedSessions: number };
      commits: number;
      files?: string[];
      moreFiles?: number;
      lastActiveAt: string;
      inProgress?: { files: number; added: number; removed: number; at: string };
      sessions: { sessionId: string; title?: string; at: string; committed: boolean }[];
    }[];
  };
  member?: {
    resolution: 'ok' | 'not-found' | 'ambiguous';
    candidates?: string[];
    memberName?: string;
    work?: {
      totals: { sessions: number; commits: number };
      firstActiveAt: string;
      lastActiveAt: string;
      sessions: { sessionId: string; title?: string; at: string; committed: boolean; commits: number; filesEdited?: number }[];
      inProgress?: { files: number; added: number; removed: number; at: string; sessionTitle?: string };
    } | null;
  };
}


/** Owner/admin view of a project's founder and discoverability. */
export interface ApiProjectAdminView {
  projectKey: string;
  projectName: string;
  discoverable: boolean;
  founder: { memberId: string; name: string } | null;
  members: { memberId: string; name: string; isFounder: boolean }[];
}

/** One project in a discovery listing — identity and size only, never context. */
export interface ApiProjectListing {
  key: string;
  name: string;
  memberCount: number;
  via: 'member' | 'collaborator' | 'staff' | 'discoverable';
  requestable: boolean;
  accessStatus?: ApiProjectAccessStatus;
  lastActiveAt?: string;
}

export interface ApiProjectCollaborator {
  memberId: string;
  name: string;
  email: string;
  status: ApiProjectAccessStatus;
  scopes: string[];
  invitedBy: string;
  invitedAt: string;
  respondedAt?: string;
}

export const ropeteamApi = {
  /** The manager Overview page's read — admins and team managers only. */
  snapshot: () =>
    request<ApiTeamSnapshot>('/api/ropeteam/snapshot').then((s) => {
      const team = Object.fromEntries(
        Object.entries(s.team ?? {}).map(([id, dev]) => [id, atTheBoundary(dev)]),
      );
      // The server sums "today" over the windows as synced; recompute it over
      // the shifted ones so the band never counts work the cards call stale.
      const today = Object.values(team).reduce(
        (acc, d) => ({
          cost: acc.cost + (d.windows?.today?.cost ?? 0),
          tokens: acc.tokens + (d.windows?.today?.tokens ?? 0),
          requests: acc.requests + (d.windows?.today?.requests ?? 0),
          prompts: acc.prompts + (d.windows?.today?.prompts ?? 0),
        }),
        { cost: 0, tokens: 0, requests: 0, prompts: 0 },
      );
      return { ...s, team, rollup: { ...s.rollup, today: { ...s.rollup.today, ...today } } };
    }),
  /**
   * Delete a member's synced activity by project and/or date. Admin-only,
   * enforced server-side. A project purge also keeps that project out of future
   * syncs — sessions merge by id, so a plain delete would come back.
   */
  purge: (body: {
    memberId: string;
    project?: string;
    before?: string;
    excludeFuture?: boolean;
  }) =>
    request<{
      ok: true;
      removed: { sessions: number; checkins: number; calls: number; trail: number };
      excludedProjects: string[];
      windowsStale: boolean;
    }>('/api/ropeteam/admin/purge', { method: 'POST', body }),
  /** One member's snapshot — admin/manager, or the member themself. */
  /** A project room's Work tab — every visible member's cards, never money. */
  projectWork: (projectKey: string) =>
    request<{ items: { ownerId: string; ownerName: string; session: SessionSummary }[] }>(
      '/api/ropeteam/project-work',
      { method: 'POST', body: { projectKey } },
    ),
  /** A project room's Docs tab — the living PRD and decision log. */
  projectDocs: (projectKey: string) =>
    request<{ prd: ProjectDoc | null; decisions: ProjectDoc | null }>(
      '/api/ropeteam/project-docs',
      { method: 'POST', body: { projectKey } },
    ),
  /** Ask for a doc regeneration — `kicked: false` means only a member's own
   *  device can produce one (no server key configured). */
  refreshProjectDoc: (projectKey: string, kind: 'prd' | 'decisions') =>
    request<{ kicked: boolean }>('/api/ropeteam/project-doc-refresh', {
      method: 'POST',
      body: { projectKey, kind },
    }),
  /** Mark a doc revision reviewed (or back to draft). */
  reviewProjectDoc: (projectKey: string, kind: 'prd' | 'decisions', reviewed: boolean) =>
    request<ProjectDoc>('/api/ropeteam/project-doc-review', {
      method: 'POST',
      body: { projectKey, kind, reviewed },
    }),
  /** One session's stored conversation — null when nothing is stored. */
  transcript: (memberId: string, sessionId: string) =>
    request<{ sessionId: string; turns: { uuid: string; ts: string; role: 'user' | 'assistant'; text: string }[]; omittedTurns: number }>(
      '/api/ropeteam/transcript',
      { method: 'POST', body: { memberId, sessionId } },
    ).catch(() => null),
  /** Who viewed MY conversations — self only. */
  transcriptViews: () =>
    request<{
      views: {
        viewerId: string;
        viewerName: string;
        sessionId: string;
        at: string;
        kind?: 'view' | 'prep';
      }[];
    }>('/api/ropeteam/transcript-views', { method: 'POST', body: {} }),
  member: (userId: string) =>
    request<ApiDevSnapshot>(`/api/ropeteam/members/${userId}`).then(atTheBoundary),
  /**
   * The caller's own project→org routing for the org they are signed into, plus
   * the projects the server has seen so the page can list them. `map` is keyed
   * by lowercased project name; `multiOrg` decides which labels the page offers.
   */
  // ── project collaboration access ────────────────────────────────────────
  /** Collaborators on a project, plus the caller's own pending/active grants. */
  projectAccess: (projectKey?: string) =>
    request<{
      projectKey?: string;
      projectName?: string;
      collaborators: ApiProjectCollaborator[];
      mine: ApiProjectAccess[];
    }>(`/api/ropeteam/project-access${projectKey ? `?projectKey=${encodeURIComponent(projectKey)}` : ''}`),
  /** Invite someone to collaborate. Project members and org staff only. */
  inviteCollaborator: (projectKey: string, memberId: string, note?: string) =>
    request<ApiProjectAccess>('/api/ropeteam/project-access/invite', {
      body: { projectKey, memberId, ...(note ? { note } : {}) },
    }),
  /** Accept or decline an invitation addressed to you. */
  respondCollaborator: (projectKey: string, accept: boolean) =>
    request<ApiProjectAccess>('/api/ropeteam/project-access/respond', {
      body: { projectKey, accept },
    }),
  /** The change picture: recent commits + in-flight counts. Metadata only. */
  projectChanges: (projectKey: string) =>
    request<{
      projectKey: string;
      projectName: string;
      workDetail: boolean;
      commits: {
        sha: string;
        at: string;
        branch?: string;
        memberId: string;
        memberName: string;
        sessionTitle?: string;
      }[];
      inProgress: {
        memberId: string;
        memberName: string;
        sessionTitle?: string;
        files: number;
        added: number;
        removed: number;
        at: string;
      }[];
    }>(`/api/ropeteam/project-changes?projectKey=${encodeURIComponent(projectKey)}`),
  /** Who worked on a feature / what one member did — graded server-side. */
  workAttribution: (projectKey: string, q: { feature?: string; member?: string }) =>
    request<ApiWorkAttribution>(
      `/api/ropeteam/work-attribution?projectKey=${encodeURIComponent(projectKey)}` +
        (q.feature ? `&feature=${encodeURIComponent(q.feature)}` : '') +
        (q.member ? `&member=${encodeURIComponent(q.member)}` : ''),
    ),
  /** Owner/admin: inspect a project's founder, discoverability and members. */
  projectAdmin: (projectKey: string) =>
    request<ApiProjectAdminView>(
      `/api/ropeteam/project-admin?projectKey=${encodeURIComponent(projectKey)}`,
    ),
  /** Owner/admin: designate the project's founder. */
  setProjectFounder: (projectKey: string, memberId: string, expectedCurrentFounder: string | null) =>
    request<ApiProjectAdminView>('/api/ropeteam/project-admin/founder', {
      body: { projectKey, memberId, expectedCurrentFounder },
    }),
  /** Owner/admin: enable or disable a project's discoverability. */
  setProjectDiscoverable: (projectKey: string, discoverable: boolean) =>
    request<ApiProjectAdminView>('/api/ropeteam/project-admin/discoverable', {
      body: { projectKey, discoverable },
    }),
  /** Ask a discoverable project for access. The requester is the caller. */
  requestProjectAccess: (projectKey: string, note?: string) =>
    request<ApiProjectAccess>('/api/ropeteam/project-access/request', {
      body: { projectKey, ...(note ? { note } : {}) },
    }),
  /** Approve or decline someone's access request. Project members and org staff. */
  decideProjectAccess: (projectKey: string, memberId: string, approve: boolean) =>
    request<ApiProjectAccess>('/api/ropeteam/project-access/decide', {
      body: { projectKey, memberId, approve },
    }),
  /** Projects the caller can read, plus discoverable ones they may request. */
  visibleProjects: () =>
    request<{
      mine: ApiProjectListing[];
      discoverable: ApiProjectListing[];
    }>('/api/ropeteam/projects-visible'),
  /** Revoke a collaborator's access — or your own, to leave a project. */
  revokeCollaborator: (projectKey: string, memberId: string) =>
    request<ApiProjectAccess>('/api/ropeteam/project-access/revoke', {
      body: { projectKey, memberId },
    }),
  myProjectSync: () =>
    request<{
      orgId: string;
      orgName: string;
      multiOrg: boolean;
      map: Record<string, 'sync' | 'off'>;
      projects: {
        name: string;
        sessions: number;
        lastTs: string | null;
        /** The canonical registry key — what a project room/doc link must use. */
        canonicalKey?: string;
      }[];
    }>('/api/ropeteam/my/project-sync'),
  /** Set one row of my routing; returns the authoritative map to reflect back. */
  setProjectSync: (project: string, rule: 'sync' | 'off' | 'follow') =>
    request<{ map: Record<string, 'sync' | 'off'> }>('/api/ropeteam/my/project-sync', {
      method: 'PATCH',
      body: { project, rule },
    }),
  /** Mint a one-time enrollment token to paste into the Ropeteam desktop app. Self-service by
   * default; an admin may pass `userId` to mint one on behalf of someone who never logs
   * into this site themselves — that's the enrollment page's whole reason to exist. The
   * backend also emails it to the target automatically (best-effort — `emailedTo` is set on
   * success, `emailError` on failure; the token comes back either way so it can be copied). */
  issueEnrollToken: (userId?: string) =>
    request<{ token: string; expiresAt: string; emailedTo?: string; emailError?: string }>(
      '/api/ropeteam/enroll-tokens',
      { body: userId ? { userId } : {} },
    ),
  /**
   * The Individual Progress Story for a member over a window — admin/manager, or
   * the member themself. Returns the story the member's own app generated and
   * pushed (the server only generates while a shared AI key is configured), so
   * expect 422 "no story generated yet" as a normal, non-error outcome.
   */
  story: (body: ApiStoryRequest) =>
    request<ApiProgressStory>('/api/ropeteam/story', { body }),
  /**
   * One member's structured work report. Null until their machine has produced
   * one — the server never generates a member report itself.
   */
  report: (body: { memberId: string; from?: string; to?: string; window?: string; date?: string }) =>
    request<ApiWorkReport | null>('/api/ropeteam/report', { body }),
  /**
   * The team digest. Admin or team manager only. Returns the cached digest
   * immediately; a stale one is refreshed in the background (by the server when
   * a key is set, by a manager's own app otherwise), so poll rather than wait.
   */
  teamDigest: (body: { from?: string; to?: string; window?: string } = {}) =>
    request<ApiTeamDigest | null>('/api/ropeteam/team-digest', { body }),
  /** Correct an item's impact, acknowledge a win, or mark a need handled. */
  adjustItem: (body: {
    memberId?: string;
    itemTitle?: string;
    /** Addresses an insight rather than a work item. */
    insightKey?: string;
    impact?: number;
    acknowledge?: boolean;
    handled?: boolean;
    note?: string;
  }) => request<{ itemKey: string }>('/api/ropeteam/adjust-item', { body }),
  /** The digest as forwardable markdown — no model call, no new spend. */
  onePager: (body: { from?: string; to?: string; window?: string } = {}) =>
    request<{ markdown: string } | null>('/api/ropeteam/one-pager', { body }),
  /** A 1:1 prep card built from the member's own words. */
  oneOnOne: (body: { memberId: string; from?: string; to?: string; window?: string }) =>
    request<ApiOneOnOnePrep | null>('/api/ropeteam/one-on-one', { body }),
  /** Every enrolled device, every member (admin-only) — who's connected, who isn't. */
  listDevices: () => request<ApiRopeDevice[]>('/api/ropeteam/devices'),
  /** Revoke a device immediately — e.g. a lost laptop (admin-only). */
  revokeDevice: (memberId: string, deviceId: string) =>
    request<{ ok: true }>('/api/ropeteam/admin/revoke', { body: { memberId, deviceId } }),
};

export const teamsApi = {
  /** Teams visible to the caller — all teams for admins, own teams otherwise. */
  list: () => request<ApiTeam[]>('/api/teams'),
  get: (id: string) => request<ApiTeam>(`/api/teams/${id}`),
  /** Create a team (admin-only). Members can be seeded in the same call. */
  create: (body: { name: string; description?: string; color?: string; memberIds?: string[] }) =>
    request<ApiTeam>('/api/teams', { body }),
  /** Rename / edit description or colour (admin or team manager). */
  update: (id: string, body: { name?: string; description?: string; color?: string }) =>
    request<ApiTeam>(`/api/teams/${id}`, { method: 'PATCH', body }),
  /** Delete a team (admin-only). */
  remove: (id: string) => request<void>(`/api/teams/${id}`, { method: 'DELETE' }),
  /** Assign users (admin or team manager). Re-adding an existing member is a no-op. */
  addMembers: (id: string, userIds: string[], role?: ApiTeamRole) =>
    request<ApiTeam>(`/api/teams/${id}/members`, { body: { userIds, ...(role ? { role } : {}) } }),
  /**
   * Invite by email into the team (admin or team manager). An active member of
   * this org is added directly; anyone else — new address, roster row that
   * never signed in, member of another org — gets a real org invitation
   * carrying the team and joins it on acceptance.
   */
  invite: (id: string, email: string) =>
    request<
      | { status: 'added'; team: ApiTeam; user: ApiUser }
      | { status: 'invited'; email: string; expiresAt: string }
      | { status: 'pending'; email: string; reason: string }
    >(`/api/teams/${id}/invite`, { body: { email } }),
  removeMember: (id: string, userId: string) =>
    request<ApiTeam>(`/api/teams/${id}/members/${userId}`, { method: 'DELETE' }),
  /** Change a member's per-team role (admin or team manager). */
  setMemberRole: (id: string, userId: string, role: ApiTeamRole) =>
    request<ApiTeam>(`/api/teams/${id}/members/${userId}`, { method: 'PATCH', body: { role } }),
};

// The display-name rule lives in @ropeteam/core (shared with the desktop app);
// re-exported here because authStorage and the team pages import it from this
// module.
export { displayNameOf, nameFromEmail } from '@ropeteam/core';

/** Map the API's user shape onto the UI's {@link AuthUser}. */
export const toAuthUser = (u: ApiUser): AuthUser => ({
  id: u.id,
  name: displayNameOf(u.name, u.email),
  email: u.email,
  role: u.role,
  avatarUrl: u.avatarDataUrl ?? '',
  // null (not undefined) when pending, so the onboarding gate can tell
  // "hasn't onboarded" apart from "old stored session without the field".
  onboardingCompletedAt: u.onboardingCompletedAt ?? null,
});
