// Thin fetch wrapper around team-management-api. Resolves the base URL by
// hostname (see config.ts), attaches the stored JWT (the ORG token once inside
// an org, else the identity token — see authStorage), and unwraps the API's
// `{ success, data }` envelope — throwing the server's error message on failure.
import { config } from '../config';
import { clearStoredAuth, loadOrgToken, loadStoredToken } from './authStorage';
import type { AuthUser } from '@appTypes/models';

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
  update: (body: { name?: string; timezone?: string; autoJoinDomains?: string[] }) =>
    request<ApiOrg>('/api/orgs/current', { method: 'PATCH', body }),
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

export interface ApiCheckinTurn {
  role: 'user' | 'assistant';
  text: string;
}

export interface ApiCheckinCall {
  id: string;
  ts: string;
  summary: string;
  transcript: ApiCheckinTurn[];
}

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
// Mirrors ropeteam.types.ts on the backend. `signals` is client-computed by the
// Ropeteam desktop app and may be legitimately empty for anyone whose laptop
// hasn't started syncing judgment signals yet — never treat absence as "fine".

export type RopeDevStatus = 'active' | 'idle' | 'away';
export type RopeClimbStage = 'asking' | 'delegating' | 'orchestrating' | 'verifying';
export type RopeCheckinType = 'doing' | 'blocker' | 'win' | 'note';

/** Cost/tokens/requests split by project, per window — the same idea as
 *  `ApiRopeModelUsage` plus the token-type breakdown a project view wants. */
export interface ApiRopeProjectUsage {
  name: string;
  cost: number;
  tokens: number;
  requests: number;
  inputTokens?: number;
  outputTokens?: number;
  cacheWriteTokens?: number;
  cacheReadTokens?: number;
}

export interface ApiRopeUsageWindow {
  cost: number;
  tokens: number;
  requests: number;
  words: number;
  prompts: number;
  /** Token-type breakdown — present once the desktop app syncs it. */
  inputTokens?: number;
  outputTokens?: number;
  cacheWriteTokens?: number;
  cacheReadTokens?: number;
  /** Per-model/per-project rollup scoped to THIS window — present once the
   *  desktop app syncs the windowed form (older clients only ever sent the
   *  flat, unwindowed `ApiDevSnapshot.models`). */
  models?: ApiRopeModelUsage[];
  projects?: ApiRopeProjectUsage[];
}

export interface ApiRopeWindows {
  today: ApiRopeUsageWindow;
  yesterday: ApiRopeUsageWindow;
  week: ApiRopeUsageWindow;
  month: ApiRopeUsageWindow;
  /** Present once the desktop app syncs them. */
  quarter?: ApiRopeUsageWindow;
  year?: ApiRopeUsageWindow;
  all?: ApiRopeUsageWindow;
  /** Calendar-aligned twins of `week`/`month` — Monday 00:00 and the 1st,
   *  where `week`/`month` are rolling 7/30 days. Absent on older clients,
   *  so callers fall back to the rolling window rather than showing zero. */
  weekCalendar?: ApiRopeUsageWindow;
  monthCalendar?: ApiRopeUsageWindow;
}

export interface ApiRopeTrailPoint {
  t: string;
  tok: number;
  label?: string;
  /** Cost/words for this bucket — present once the desktop app syncs them. */
  cost?: number;
  words?: number;
}

export interface ApiRopeLiveSitting {
  project: string;
  sessionId: string;
  text: string;
  trail?: string[];
  startTs?: string;
  endTs?: string;
  tokens?: number;
  cost?: number;
}

export interface ApiRopeCheckin {
  ts: string;
  type: RopeCheckinType;
  text: string;
}

export interface ApiRopeSubTask {
  summary: string;
  costUsd: number;
  resolved?: boolean;
}

/** Build screenshot riding a shared session — a downscaled picture of the app
 *  that was BUILT (the desktop only captures a window matching the project). */
export interface ApiRopeSessionShot {
  ts: string;
  caption?: string;
  /** Inline bytes — only when the deploy has no object storage configured. */
  dataUrl?: string;
  /** Short-lived presigned GET. Present when shots live in R2; prefer it. */
  url?: string;
}

/** The member's newest build screenshot. The team read strips per-session
 *  shots to keep the payload sane and signs only this one. */
export interface ApiRopeLastShot extends ApiRopeSessionShot {
  sessionId?: string;
}

export interface ApiRopeSessionSummary {
  sessionId: string;
  title?: string;
  description?: string;
  project?: string;
  startedAt?: string;
  endedAt?: string;
  tokens?: { total: number };
  costUsd: number;
  private: boolean;
  subTasks?: ApiRopeSubTask[];
  shot?: ApiRopeSessionShot;
}

/** Cost/tokens split by Claude model — Tier-1 aggregate (names + numbers only). */
export interface ApiRopeModelUsage {
  name: string;
  cost: number;
  tokens: number;
  requests: number;
}

export interface ApiRopeJudgmentSignals {
  promptMix?: { framing: number; spec: number; verification: number; retry: number };
  leverageRatio?: number;
  /**
   * Fraction in 0–1, NOT a percentage — 0.88 means 88%. The desktop client
   * computes it this way and the API passes the number through untouched.
   * Read it through `closurePct()` rather than rendering it directly; every
   * view that interpolated it straight into a `%` printed "0.88%".
   */
  closureRate?: number;
  /** A count of anchors adopted (0, 1, 2…) — not a rate and not a percentage. */
  anchorAdoption?: number;
  climbStage?: RopeClimbStage;
  divergenceFlag?: boolean;
  anchorForBlocker?: { devId: string; reason: string };
}

/**
 * Story-generator health, reported by the member's own app on its heartbeat.
 * Stories are generated on the MEMBER's machine (their Claude) and pushed, so
 * this is how a manager can see why a member's stories aren't appearing without
 * touching their laptop. Absent on older desktop builds.
 */
export interface ApiRopeStoryGen {
  /** Whether a Claude binary was located on the member's machine. */
  binary: 'found' | 'missing';
  /** Epoch ms of the last proactive step (0 = never run). */
  lastAt: number;
  /** The window that step targeted. */
  lastWindow: string;
  /** Its outcome: 'ok' | a skip reason | 'err:<reason>'. */
  lastOutcome: string;
}

export interface ApiDevSnapshot {
  id: string;
  name: string;
  /** Sent on reads so a stale stored `name` (possibly a raw email) can be
   *  re-derived client-side. */
  email?: string;
  role: string;
  initials: string;
  /** Profile photo (base64 data URL), refreshed from the User record server-side.
   *  Absent = fall back to initials. */
  avatarDataUrl?: string;
  status: RopeDevStatus;
  lastActivity: string | null;
  windows: ApiRopeWindows;
  live: ApiRopeLiveSitting | null;
  trail: ApiRopeTrailPoint[];
  /** Daily-bucketed twin of `trail`, covering the member's full local history
   *  (not just the ~83 days the hourly trail's point cap reaches) — real data
   *  for Quarter/Year/All-Time charts instead of a silently-truncated hourly
   *  view. Present once the desktop app syncs it. */
  dailyTrail?: ApiRopeTrailPoint[];
  lastShot?: ApiRopeLastShot | null;
  sessions: ApiRopeSessionSummary[];
  checkins: ApiRopeCheckin[];
  signals: ApiRopeJudgmentSignals;
  /** Cost/tokens by Claude model — present once the desktop app syncs it. */
  models?: ApiRopeModelUsage[];
  privateSessionCount?: number;
  privateTotalCostUsd?: number;
  /** Recorded daily check-in calls (Edo/Sami), verbatim transcript + recap. */
  checkinCalls?: ApiCheckinCall[];
  /** Story-generator health from the member's app — present once a heartbeat
   *  from a build that reports it arrives. */
  storyGen?: ApiRopeStoryGen;
}

/**
 * A generated Individual Progress Story — the manager-facing narrative for one
 * member over one time window (see ProgressStory in the API's ropeteam.types).
 */
/** 1-5, low to high. Ordinal — never averaged into one figure. */
export type ApiRubricScore = 1 | 2 | 3 | 4 | 5;

export type ApiWorkItemStatus = 'shipped' | 'in_progress' | 'blocked';

export interface ApiWorkItem {
  id: string;
  title: string;
  project: string;
  status: ApiWorkItemStatus;
  bullets: string[];
  rubric: {
    complexity: ApiRubricScore;
    impact: ApiRubricScore;
    execution: ApiRubricScore;
    executionLabel: string;
    /** Why these scores — always shown beside them, never a bare number. */
    rationale: string;
  };
  /** The receipts a manager clicks through to. */
  evidence: {
    sessionIds: string[];
    blockIds?: string[];
    costUsd: number;
    tokens?: number;
    files: number;
    commands: number;
  };
  blocker?: { text: string; since: string; suggestedAction?: string };
}

/** One member's structured report for a window — the story's successor. */
export type ApiDayBand = 'morning' | 'midday' | 'afternoon';
export type ApiBlockOutcome = 'landed' | 'progressed' | 'stuck' | 'switched';

/** One stretch of work on the day spine. */
export interface ApiWorkBlock {
  id: string;
  sessionIds: string[];
  project: string;
  band: ApiDayBand;
  spanning: boolean;
  /** For a spanning block, the local date the session began — "continued since
   *  7 Apr" and "continued since yesterday" are very different facts. */
  since?: string;
  effort: { tokens: number };
  headline: string;
  detail?: string;
  bullets: string[];
  outcome: ApiBlockOutcome;
  outcomeReason: string;
  itemIds: string[];
}

export interface ApiWorkDay {
  date: string;
  effort: { tokens: number; words?: number };
  summary?: string;
  blocks: ApiWorkBlock[];
}

export interface ApiWorkReport {
  id: string;
  memberId: string;
  windowFrom: string;
  windowTo: string;
  windowLabel?: string;
  /**
   * Read-time decorations: the zone whose clock defined this window, the
   * business date it covers (YYYY-MM-DD), and whether this is the most recent
   * FINISHED period standing in for one whose report isn't written yet.
   */
  windowTz?: string;
  windowDate?: string;
  latest?: boolean;
  headline: string;
  items: ApiWorkItem[];
  /** The day spine. Absent on reports stored before it existed. */
  days?: ApiWorkDay[];
  model: string;
  source: 'device' | 'server';
  createdAt: string;
}

export interface ApiTeamNeed {
  kind: 'blocker' | 'collision' | 'churn';
  severity: 'high' | 'medium';
  ageHours: number;
  text: string;
  action: string;
  memberIds: string[];
}

export interface ApiTeamDigestItem extends ApiWorkItem {
  memberId: string;
  memberName: string;
}

/** A pattern the SERVER found in the reports — arithmetic, not a model judgement. */
export interface ApiTeamInsight {
  kind:
    | 'aging-blocker'
    | 'repeat-blocker'
    | 'quiet-risk'
    | 'coverage-gap'
    | 'systemic-churn'
    | 'fragmentation'
    | 'concentration'
    | 'ramping'
    | 'model-fit'
    | 'knowledge-spread'
    | 'unacknowledged-win';
  /** Stable across regenerations — what "handled" is recorded against. */
  key: string;
  severity: 'high' | 'medium';
  title: string;
  detail: string;
  action: string;
  memberIds: string[];
  ageHours?: number;
}

export interface ApiOneOnOnePrep {
  id: string;
  memberId: string;
  windowFrom: string;
  windowLabel?: string;
  opener: string;
  wins: string[];
  blockers: string[];
  questions: string[];
  createdAt: string;
}

/** The org-wide digest: every member's items re-scored by one grader. */
export interface ApiTeamDigest {
  id: string;
  orgId: string;
  windowFrom: string;
  windowTo: string;
  windowLabel?: string;
  headline: string;
  needs: ApiTeamNeed[];
  items: ApiTeamDigestItem[];
  spendByImpact: { high: number; medium: number; low: number; churn: number };
  projects: {
    name: string;
    costUsd: number;
    memberIds: string[];
    shipped: number;
    trend: 'converging' | 'steady' | 'churning';
  }[];
  coveredMemberIds: string[];
  model: string;
  source: 'device' | 'server';
  createdAt: string;
  /** Computed at read time — always current, never stale with the digest. */
  insights: ApiTeamInsight[];
  deltas: {
    shipped: number;
    spend: number;
    blocked: number;
    churnSpend: number;
    hasPrevious: boolean;
    shippedPrev?: number;
    spendPrev?: number;
    blockedPrev?: number;
    churnSpendPrev?: number;
  };
  /** How long blockers take to clear — the figure that measures the manager. */
  clearTime: { cleared: number; medianHours?: number; priorMedianHours?: number };
  /** What shipped work of each difficulty has historically cost. */
  scoping: { complexity: number; shipped: number; medianCostUsd: number }[];
  /** Nothing needs the manager — the most useful thing this page can say. */
  allClear: boolean;
}

export interface ApiProgressStory {
  id: string;
  memberId: string;
  /** The account whose request produced it (a manager, or the member's device). */
  generatedByUserId: string;
  /** Inclusive window start (ISO) the evidence was filtered to. */
  windowFrom: string;
  /** Window end (ISO) — the generation time when open-ended. */
  windowTo: string;
  /** Human label for the window (e.g. "This Week"). */
  windowLabel?: string;
  /** The narrative: a headline line, a blank line, then the body. */
  narrative: string;
  /** Model that produced it, for auditability. */
  model: string;
  /** Counts of the evidence that fed the prompt — never the evidence itself. */
  evidence?: { sessions: number; checkins: number; checkinCalls: number };
  createdAt: string;
}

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

export interface ApiRopeAnchor {
  sessionId: string;
  devId: string;
  title: string;
  project: string;
  costUsd: number;
  structure: string;
  adoptedBy: string[];
}

export interface ApiRopeRollup {
  memberCount: number;
  activeNow: number;
  idle: number;
  away: number;
  today: { cost: number; tokens: number; requests: number; prompts: number };
  week: { cost: number; tokens: number };
}

export interface ApiTeamSnapshot {
  protocol: string;
  generatedAt: string;
  rollup: ApiRopeRollup;
  team: Record<string, ApiDevSnapshot>;
  anchors: ApiRopeAnchor[];
}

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

/** The today/yesterday windows are computed on the MEMBER's machine at their
 *  last sync and frozen until they sync again. If the day rolled over since,
 *  their synced "today" is actually an older day's numbers — shift them so a
 *  card never shows three-day-old work under TODAY. Mirrors the desktop's
 *  `toDevCardShape` (app/src/lib/devshape.js) exactly, so the two walls agree. */
const EMPTY_WIN = { cost: 0, tokens: 0, requests: 0, words: 0, prompts: 0 };
const withFreshWindows = (dev: ApiDevSnapshot): ApiDevSnapshot => {
  const last = dev.lastActivity ? new Date(dev.lastActivity) : null;
  if (!last || !dev.windows) return dev;
  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);
  if (last >= startOfToday) return dev;
  const startOfYesterday = new Date(startOfToday);
  startOfYesterday.setDate(startOfYesterday.getDate() - 1);
  return {
    ...dev,
    windows: {
      ...dev.windows,
      today: { ...EMPTY_WIN },
      yesterday: last >= startOfYesterday ? dev.windows.today : { ...EMPTY_WIN },
    },
  };
};

const atTheBoundary = (dev: ApiDevSnapshot): ApiDevSnapshot => withFreshWindows(withDisplayName(dev));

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
  member: (userId: string) =>
    request<ApiDevSnapshot>(`/api/ropeteam/members/${userId}`).then(atTheBoundary),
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

// Signup only collects email (no name field), so most accounts have none —
// derive something nicer than the raw address for greetings/avatars. Uses ALL
// name segments ("rajeesh.kr" → "Rajeesh Kr"), dropping the "-int" employment
// tag, so initials chips get a proper two letters (RK, not just R). Exported
// so authStorage can re-derive names for sessions persisted before this existed.
export const nameFromEmail = (email: string): string => {
  const local = (email.split('@')[0] ?? email).replace(/-int$/, '');
  return local
    .split(/[._+-]+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
};

/** The one display-name rule: a real stored name wins verbatim; a missing or
 *  email-shaped one is derived from the email (or from the name itself). */
export const displayNameOf = (name?: string | null, email?: string | null): string => {
  const trimmed = name?.trim() ?? '';
  if (trimmed && !trimmed.includes('@')) return trimmed;
  const source = email?.trim() || (trimmed.includes('@') ? trimmed : '');
  return source ? nameFromEmail(source) : trimmed;
};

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
