/**
 * Notifications domain — the top-bar bell's feed. One document per
 * (recipient × event); `pk = recipientId`, so "my notifications" and the
 * unread badge are single-partition reads (the same partition strategy tasks
 * uses with `ownerId`).
 *
 * Kept as `as const` tuples so the values double as runtime arrays (for
 * class-validator @IsIn) and TypeScript literal-union types.
 */

/**
 * What a notification is about. v1 wires only the four task-driven kinds; the
 * rest are declared here (so the union and the UI icon map are complete) and
 * light up as their producer listeners land.
 */
export const NOTIFICATION_KINDS = [
  // ── v1: task-driven (emitted by TasksService) ──────────────────────────
  'task_assigned', // you were given / reassigned a task
  'task_blocked', // a task on a team you manage moved to `blocked`
  'task_submitted', // your assignee claimed delivery (awaiting your confirm)
  'task_done', // work you delivered was confirmed done
  // ── chat-driven ────────────────────────────────────────────────────────
  'session_reply', // someone replied in a thread about your session
  // ── collaboration ──────────────────────────────────────────────────────
  'project_access_invited', // you were invited to collaborate on a project
  'project_access_granted', // someone accepted your project invitation
  'project_access_requested', // someone asked for access to a project you work on
  // ── future producers (declared, not yet emitted) ───────────────────────
  'task_deadline',
  'mention',
  'twin_nudge',
  'checkin_recorded',
  'added_to_team',
  'integration_status',
  'member_joined',
  'join_request',
  'checkins_summary',
] as const;
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

/** Visual accent — mirrors the tones the bell already renders. */
export const NOTIFICATION_TONES = ['primary', 'warning', 'success', 'info'] as const;
export type NotificationTone = (typeof NOTIFICATION_TONES)[number];

/** What the notification points at — drives dedupe and the deep link. */
export const NOTIFICATION_ENTITY_TYPES = [
  'task',
  'team',
  'checkin',
  'chat',
  'user',
  'integration',
  'project',
] as const;
export type NotificationEntityType = (typeof NOTIFICATION_ENTITY_TYPES)[number];

/**
 * The canonical Notification shape — the in-memory record and the stored
 * document body (`pk`/`type` added at storage time; pk = recipientId).
 *
 * `title`/`body`/`tone` are computed at write time so the read path is dumb:
 * the bell renders these fields directly and never re-derives copy.
 */
export interface Notification {
  id: string;
  /** WHO sees it (user id) — the partition key. */
  recipientId: string;
  kind: NotificationKind;
  tone: NotificationTone;
  title: string;
  body: string;
  /** Deep link to the origin (e.g. `/tasks/:id`) — the bell navigates on click. */
  link?: string;
  /** Who triggered it (user id) — for attribution/avatars. */
  actorId?: string;
  entityType?: NotificationEntityType;
  /** The origin's id — combined with (recipientId, kind) for dedupe. */
  entityId?: string;
  read: boolean;
  createdAt: string;
  /**
   * Per-doc TTL in seconds — notifications self-expire. Stored as the row's
   * `expires_at`: the `<table>_live` view hides the row once it passes and the
   * periodic reaper deletes it.
   */
  ttl?: number;
}

/** Notifications older than this auto-expire (per-doc TTL). */
export const NOTIFICATION_TTL_SECONDS = 90 * 24 * 60 * 60; // ~90 days
