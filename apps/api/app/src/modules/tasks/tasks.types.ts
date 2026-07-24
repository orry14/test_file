/**
 * Tasks domain — modelled on partnership-board's tasks module (same lifecycle
 * and assigner-confirmation rule), trimmed to Lead's needs and extended with
 * team scoping.
 *
 * Kept as `as const` tuples so we can use them both as runtime arrays (for
 * class-validator @IsIn) and as TypeScript literal-union types.
 */

/**
 * Task lifecycle. `submitted` is the assignee's *claim* of delivery — the work
 * is done from their side, but awaiting the assigner's confirmation. `done`
 * means the assigner accepted: an assignee can move a task up to `submitted`
 * but only the assigner (task creator) can flip it to `done`, so no one can
 * unilaterally close out their own assigned work. (A self-assigned task —
 * owner === creator — can go straight to `done`.)
 */
export const TASK_STATUSES = [
  'not_started',
  'in_progress',
  'blocked',
  'submitted',
  'done',
] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

export const TASK_PRIORITIES = ['P1', 'P2', 'P3', 'P4'] as const;
export type TaskPriority = (typeof TASK_PRIORITIES)[number];

/**
 * Where a task came from. `email` = Gmail extraction (AI inbox), `jira` =
 * ticket-derived, `checkin` = daily twin check-in, `chat` = manager chat/call
 * (the upcoming comms feature), `direct` = created by hand.
 */
export const TASK_SOURCES = ['email', 'jira', 'checkin', 'chat', 'direct'] as const;
export type TaskSource = (typeof TASK_SOURCES)[number];

/** History event kinds — one icon per kind in the UI. */
export const HISTORY_KINDS = [
  'created',
  'status',
  'priority',
  'assign',
  'deadline',
  'edit',
  'delete',
] as const;
export type HistoryKind = (typeof HISTORY_KINDS)[number];

export interface TaskHistoryEvent {
  kind: HistoryKind;
  /** User id of who did it. */
  by: string;
  /** ISO timestamp. */
  at: string;
  /** Human line, e.g. "in_progress → submitted". */
  note?: string;
}

/**
 * The canonical Task shape — the in-memory record and the Cosmos document
 * body (`pk`/`type` added at storage time; pk = ownerId, matching
 * partnership-board's partition strategy so "my tasks" is a single-partition
 * query).
 */
export interface Task {
  id: string;
  title: string;
  /** Free-form details/notes. */
  notes: string;
  source: TaskSource;
  /** Deep link back to the origin (mail thread, Jira issue, chat message). */
  sourceLink?: string;
  /** Assignee (user id). */
  ownerId: string;
  /** Assigner (user id) — drives the done-confirmation and delete rules. */
  createdById: string;
  /** Team this task belongs to — scopes dashboards and the team filter. */
  teamId?: string;
  priority: TaskPriority;
  /** ISO date the work is due. */
  deadline?: string;
  status: TaskStatus;
  /** Set when status flips to done; cleared if it's reopened. */
  completedAt?: string | null;
  /** AI extraction confidence 0..1 — only set when the task came from extraction. */
  confidence?: number | null;
  createdAt: string;
  /** ISO timestamp of the last mutation — list default sort. */
  lastUpdate: string;
  /** Soft delete — queries filter this out; kept for audit. */
  deletedAt?: string | null;
  /** Newest-first, capped — enough for the activity trail in the drawer. */
  history: TaskHistoryEvent[];
}

/** Cap embedded history so the doc can't grow unbounded. */
export const HISTORY_CAP = 50;
