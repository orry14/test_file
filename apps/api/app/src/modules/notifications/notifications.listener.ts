import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { TeamsService } from '../teams/teams.service.js';
import { UsersService } from '../users/users.service.js';
import { displayNameFrom } from '../ropeteam/display-name.js';
import { TASK_EVENTS, type TaskEventPayload } from '../tasks/tasks.events.js';
import { CHAT_EVENTS, type SessionReplyEvent } from '../chat/chat.events.js';
import { ROPETEAM_EVENTS, type ProjectAccessChangedEvent } from '../ropeteam/ropeteam.events.js';
import { NotificationsService } from './notifications.service.js';

/**
 * Turns task domain events into notifications. This is the ONLY place that
 * knows how a `task.*` event becomes a bell item — producers (TasksService)
 * stay ignorant of notifications entirely.
 *
 * Every handler is wrapped so a notification failure can never bubble back
 * into the originating request: the task mutation already committed and
 * returned before the event fired; the worst a failure here does is drop one
 * bell item (logged), never break the action that caused it.
 */
@Injectable()
export class NotificationsListener {
  private readonly logger = new Logger(NotificationsListener.name);

  constructor(
    private readonly notifications: NotificationsService,
    private readonly users: UsersService,
    private readonly teams: TeamsService,
  ) {}

  private async displayName(userId: string): Promise<string> {
    const user = await this.users.findByIdOrNull(userId);
    return displayNameFrom(user?.name, user?.email) || 'Someone';
  }

  private link(taskId: string): string {
    return `/tasks/${taskId}`;
  }

  private async guard(label: string, fn: () => Promise<void>): Promise<void> {
    try {
      await fn();
    } catch (err) {
      this.logger.warn(
        `Notification for ${label} failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  @OnEvent(CHAT_EVENTS.SESSION_REPLY)
  async onSessionReply(evt: SessionReplyEvent): Promise<void> {
    await this.guard('chat.session-reply', async () => {
      const actor = await this.displayName(evt.fromId);
      await this.notifications.create({
        recipientId: evt.ownerId,
        kind: 'session_reply',
        tone: 'info',
        title: 'Reply on your session',
        body: `${actor}: ${evt.preview}`,
        link: `/chat/${encodeURIComponent(evt.threadKey)}`,
        actorId: evt.fromId,
        entityType: 'chat',
        // One row per thread that resurfaces on new replies, never a pile.
        entityId: evt.threadKey,
      });
    });
  }

  @OnEvent(TASK_EVENTS.ASSIGNED)
  async onAssigned({ task, actorId }: TaskEventPayload): Promise<void> {
    if (task.ownerId === actorId) return; // self-assignment isn't news
    await this.guard('task.assigned', async () => {
      const actor = await this.displayName(actorId);
      await this.notifications.create({
        recipientId: task.ownerId,
        kind: 'task_assigned',
        tone: 'primary',
        title: 'New action item',
        body: `${actor} assigned you “${task.title}”.`,
        link: this.link(task.id),
        actorId,
        entityType: 'task',
        entityId: task.id,
      });
    });
  }

  @OnEvent(TASK_EVENTS.SUBMITTED)
  async onSubmitted({ task, actorId }: TaskEventPayload): Promise<void> {
    // The assignee claims delivery → tell the assigner it awaits their confirm.
    if (task.createdById === actorId) return;
    await this.guard('task.submitted', async () => {
      const actor = await this.displayName(actorId);
      await this.notifications.create({
        recipientId: task.createdById,
        kind: 'task_submitted',
        tone: 'primary',
        title: 'Ready for your review',
        body: `${actor} submitted “${task.title}” for confirmation.`,
        link: this.link(task.id),
        actorId,
        entityType: 'task',
        entityId: task.id,
      });
    });
  }

  @OnEvent(TASK_EVENTS.DONE)
  async onDone({ task, actorId }: TaskEventPayload): Promise<void> {
    // The assigner confirmed → tell the assignee their work was accepted.
    if (task.ownerId === actorId) return;
    await this.guard('task.done', async () => {
      const actor = await this.displayName(actorId);
      await this.notifications.create({
        recipientId: task.ownerId,
        kind: 'task_done',
        tone: 'success',
        title: 'Work confirmed done',
        body: `${actor} confirmed “${task.title}” as done.`,
        link: this.link(task.id),
        actorId,
        entityType: 'task',
        entityId: task.id,
      });
    });
  }

  @OnEvent(TASK_EVENTS.BLOCKED)
  async onBlocked({ task, actorId }: TaskEventPayload): Promise<void> {
    await this.guard('task.blocked', async () => {
      // Oversight audience: managers of the task's team + active admins, minus
      // the actor and the owner (who set/knows the block).
      const managerIds = task.teamId ? await this.teams.managerIdsOfTeam(task.teamId) : [];
      const adminIds = await this.users.listActiveAdminIds();
      const recipients = [...new Set([...managerIds, ...adminIds])].filter(
        (id) => id !== actorId && id !== task.ownerId,
      );
      if (recipients.length === 0) return;

      const owner = await this.displayName(task.ownerId);
      await this.notifications.createMany(recipients, {
        kind: 'task_blocked',
        tone: 'warning',
        title: `${owner} is blocked`,
        body: `“${task.title}” is flagged blocked.`,
        link: this.link(task.id),
        actorId,
        entityType: 'task',
        entityId: task.id,
      });
    });
  }

  @OnEvent(ROPETEAM_EVENTS.PROJECT_ACCESS_CHANGED)
  async onProjectAccessChanged(evt: ProjectAccessChangedEvent): Promise<void> {
    await this.guard('ropeteam.project-access-changed', async () => {
      const actor = await this.displayName(evt.actorId);
      const invited = evt.change === 'invited';
      // The five changes fall into three notifications. `requested` is the only
      // one that goes to the PROJECT rather than to one person, and it is the
      // only one that asks the reader to do something.
      const requested = evt.change === 'requested';
      const rejected = evt.change === 'rejected';
      await this.notifications.create({
        recipientId: evt.recipientId,
        kind: requested
          ? 'project_access_requested'
          : invited
            ? 'project_access_invited'
            : 'project_access_granted',
        tone: requested || invited ? 'primary' : rejected ? 'info' : 'success',
        title: requested
          ? `${actor} asked for access to ${evt.projectName}`
          : invited
            ? `${actor} invited you to ${evt.projectName}`
            : evt.change === 'approved'
              ? `${actor} approved your ${evt.projectName} request`
              : rejected
                ? `${actor} declined your ${evt.projectName} request`
                : `${actor} accepted your ${evt.projectName} invitation`,
        body: requested
          ? `Approve or decline their request to read ${evt.projectName}'s decisions and specs.`
          : invited
            ? `Accept to read ${evt.projectName}'s decisions and specs.`
            : rejected
              ? `You do not have access to ${evt.projectName}.`
              : `They can now read ${evt.projectName}'s decisions and specs.`,
        link: `/projects?project=${encodeURIComponent(evt.projectKey)}`,
        actorId: evt.actorId,
        entityType: 'project',
        // One row per (project, member) that resurfaces rather than piling up.
        entityId: evt.projectKey,
      });
    });
  }
}
