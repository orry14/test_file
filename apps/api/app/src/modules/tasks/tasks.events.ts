import type { Task } from './tasks.types.js';

/**
 * Domain events TasksService emits on the app-wide event bus. Tasks knows
 * nothing about who listens — the notifications listener (and any future
 * consumer: email digest, webhooks) subscribes to these. Names are dotted so
 * they read well in EventEmitter2 wildcards (`task.*`).
 */
export const TASK_EVENTS = {
  /** A task was assigned to someone other than the actor (create or reassign). */
  ASSIGNED: 'task.assigned',
  /** A task moved into the `blocked` state. */
  BLOCKED: 'task.blocked',
  /** The assignee claimed delivery — status moved to `submitted`. */
  SUBMITTED: 'task.submitted',
  /** Delivery was confirmed — status moved to `done`. */
  DONE: 'task.done',
} as const;

/** Payload shared by every task event: the task as it stands + who acted. */
export interface TaskEventPayload {
  /** The task in its post-mutation state. */
  task: Task;
  /** User id of whoever triggered the change. */
  actorId: string;
}
