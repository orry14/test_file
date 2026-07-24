import { ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { v4 as uuidv4 } from 'uuid';
import type { OrgRole } from '../orgs/orgs.types.js';
import { callerIsOrgStaff } from '../teams/org-staff.js';
import { TeamsService } from '../teams/teams.service.js';
import { UsersService } from '../users/users.service.js';
import { TASK_EVENTS, type TaskEventPayload } from './tasks.events.js';
import { TasksRepository, type TaskQuery } from './tasks.repository.js';
import {
  HISTORY_CAP,
  type HistoryKind,
  type Task,
  type TaskPriority,
  type TaskSource,
  type TaskStatus,
} from './tasks.types.js';

export interface CreateTaskInput {
  title: string;
  notes?: string;
  source?: TaskSource;
  sourceLink?: string;
  ownerId?: string;
  teamId?: string;
  priority?: TaskPriority;
  deadline?: string;
  confidence?: number;
}

export interface UpdateTaskInput {
  title?: string;
  notes?: string;
  ownerId?: string;
  teamId?: string;
  priority?: TaskPriority;
  deadline?: string | null;
  status?: TaskStatus;
}

/**
 * Tasks with partnership-board's rules, adapted to Lead's admin/manager/member
 * model:
 *
 * - **Visibility**: org staff see everything; managers see their own tasks plus
 *   every task owned by members of teams they manage; members see tasks they
 *   own or created.
 * - **Assignment**: anyone can create a task for themselves; assigning to
 *   someone ELSE requires being org staff or a manager of one of the owner's
 *   teams.
 * - **Status**: the assignee can move a task up to `submitted` (their claim of
 *   delivery) but only the assigner — or org staff — flips it to `done`, so no
 *   one closes out their own assigned work. Self-assigned tasks go straight
 *   to `done`.
 * - **Delete**: soft delete, by the creator or org staff.
 *
 * "Org staff" means `owner`/`admin` on the caller's OrgMembership FOR THE ORG
 * THIS REQUEST IS IN, threaded down from the controller as `actorRole`. It used
 * to be the global `User.role`, which answers the wrong question the moment one
 * person is an admin in one tenant and a member in another.
 */
@Injectable()
export class TasksService {
  private readonly logger = new Logger(TasksService.name);

  constructor(
    private readonly repo: TasksRepository,
    private readonly users: UsersService,
    private readonly teams: TeamsService,
    private readonly events: EventEmitter2,
  ) {}

  /**
   * Announce a task change on the bus. Fire-and-forget: emit() runs listeners
   * without awaiting them, and the task mutation has already committed, so a
   * downstream failure (e.g. a notification write) never touches this request.
   */
  private emit(name: string, task: Task, actorId: string): void {
    this.events.emit(name, { task, actorId } satisfies TaskEventPayload);
  }

  // ── helpers ─────────────────────────────────────────────────────────────

  /**
   * Existence check only. It deliberately no longer returns the User row: the
   * only thing this method used to be read for was `actor.role`, and that field
   * is the legacy GLOBAL role, not the caller's role in this org.
   */
  private async assertKnownActor(actorId: string): Promise<void> {
    const actor = await this.users.findByIdOrNull(actorId);
    if (!actor) throw new ForbiddenException('Unknown acting user');
  }

  private async getOrThrow(id: string): Promise<Task> {
    const task = await this.repo.findById(id);
    if (!task) throw new NotFoundException(`Task ${id} not found`);
    return task;
  }

  /**
   * User ids the actor manages (members of teams where actor is a manager).
   *
   * Called only on the non-staff branches, so the actor's org role is
   * deliberately NOT forwarded to `listForActor` — a staff caller would get
   * every team back and "manages everyone" is already handled by the staff
   * branch that skipped this call.
   */
  private async managedUserIds(actorId: string): Promise<Set<string>> {
    const teams = await this.teams.listForActor(actorId);
    const managed = new Set<string>();
    for (const team of teams) {
      const isManager = team.members.some((m) => m.userId === actorId && m.role === 'manager');
      if (isManager) team.members.forEach((m) => managed.add(m.userId));
    }
    return managed;
  }

  private event(kind: HistoryKind, by: string, note?: string) {
    return { kind, by, at: new Date().toISOString(), ...(note ? { note } : {}) };
  }

  private pushHistory(task: Task, kind: HistoryKind, by: string, note?: string) {
    return [this.event(kind, by, note), ...task.history].slice(0, HISTORY_CAP);
  }

  // ── reads ───────────────────────────────────────────────────────────────

  /** Role-scoped listing (see class doc). Filters compose with the scope. */
  async listForActor(actorId: string, q: TaskQuery = {}, actorRole?: OrgRole): Promise<Task[]> {
    const rows = await this.repo.list(q);
    if (callerIsOrgStaff(actorRole)) return rows;
    await this.assertKnownActor(actorId);

    const managed = await this.managedUserIds(actorId);
    return rows.filter(
      (t) => t.ownerId === actorId || t.createdById === actorId || managed.has(t.ownerId),
    );
  }

  async getTask(actorId: string, id: string, actorRole?: OrgRole): Promise<Task> {
    const task = await this.getOrThrow(id);
    if (callerIsOrgStaff(actorRole)) return task;
    await this.assertKnownActor(actorId);
    if (task.ownerId === actorId || task.createdById === actorId) return task;
    const managed = await this.managedUserIds(actorId);
    if (managed.has(task.ownerId)) return task;
    throw new NotFoundException(`Task ${id} not found`);
  }

  // ── mutations ───────────────────────────────────────────────────────────

  async createTask(actorId: string, input: CreateTaskInput, actorRole?: OrgRole): Promise<Task> {
    await this.assertKnownActor(actorId);
    const ownerId = input.ownerId ?? actorId;

    if (ownerId !== actorId && !callerIsOrgStaff(actorRole)) {
      const managed = await this.managedUserIds(actorId);
      if (!managed.has(ownerId)) {
        throw new ForbiddenException(
          'Only an admin or a manager of the assignee’s team can assign tasks to others',
        );
      }
    }
    const owner = await this.users.findByIdOrNull(ownerId);
    if (!owner) throw new NotFoundException(`Assignee ${ownerId} not found`);

    const now = new Date().toISOString();
    const task = await this.repo.create({
      id: uuidv4(),
      title: input.title.trim(),
      notes: input.notes?.trim() ?? '',
      source: input.source ?? 'direct',
      ...(input.sourceLink ? { sourceLink: input.sourceLink } : {}),
      ownerId,
      createdById: actorId,
      ...(input.teamId ? { teamId: input.teamId } : {}),
      priority: input.priority ?? 'P3',
      ...(input.deadline ? { deadline: input.deadline } : {}),
      status: 'not_started',
      completedAt: null,
      ...(input.confidence !== undefined ? { confidence: input.confidence } : {}),
      createdAt: now,
      lastUpdate: now,
      history: [this.event('created', actorId)],
    });
    this.logger.log(`Task "${task.title}" created by ${actorId} for ${ownerId}`);
    if (task.ownerId !== actorId) this.emit(TASK_EVENTS.ASSIGNED, task, actorId);
    return task;
  }

  async updateTask(
    actorId: string,
    id: string,
    dto: UpdateTaskInput,
    actorRole?: OrgRole,
  ): Promise<Task> {
    const task = await this.getTask(actorId, id, actorRole); // also enforces visibility

    const isOwner = task.ownerId === actorId;
    const isCreator = task.createdById === actorId;
    const isAdmin = callerIsOrgStaff(actorRole);
    if (!isOwner && !isCreator && !isAdmin) {
      const managed = await this.managedUserIds(actorId);
      if (!managed.has(task.ownerId)) {
        throw new ForbiddenException(
          'Only the assignee, assigner, or a manager can edit this task',
        );
      }
    }

    const patch: Partial<Task> = {};
    let history = task.history;
    const record = (kind: HistoryKind, note?: string) => {
      history = [this.event(kind, actorId, note), ...history].slice(0, HISTORY_CAP);
    };

    if (dto.title !== undefined && dto.title.trim() !== task.title) {
      patch.title = dto.title.trim();
      record('edit', 'title changed');
    }
    if (dto.notes !== undefined && dto.notes !== task.notes) {
      patch.notes = dto.notes;
      record('edit', 'notes changed');
    }
    if (dto.priority !== undefined && dto.priority !== task.priority) {
      patch.priority = dto.priority;
      record('priority', `${task.priority} → ${dto.priority}`);
    }
    if (dto.deadline !== undefined && dto.deadline !== task.deadline) {
      patch.deadline = dto.deadline ?? undefined;
      record('deadline', dto.deadline ? `due ${dto.deadline}` : 'deadline cleared');
    }
    if (dto.teamId !== undefined && dto.teamId !== task.teamId) {
      patch.teamId = dto.teamId;
      record('edit', 'team changed');
    }

    if (dto.ownerId !== undefined && dto.ownerId !== task.ownerId) {
      // Reassignment: same gate as assigning at creation.
      if (!isAdmin) {
        const managed = await this.managedUserIds(actorId);
        if (!(isCreator || managed.has(dto.ownerId))) {
          throw new ForbiddenException('Only the assigner, an admin, or a manager can reassign');
        }
      }
      const owner = await this.users.findByIdOrNull(dto.ownerId);
      if (!owner) throw new NotFoundException(`Assignee ${dto.ownerId} not found`);
      patch.ownerId = dto.ownerId;
      record('assign', `assigned to ${owner.name ?? owner.email}`);
    }

    if (dto.status !== undefined && dto.status !== task.status) {
      // The partnership-board rule: an assignee claims delivery via
      // `submitted`; only the assigner (or an admin) confirms `done` — unless
      // the task is self-assigned.
      const selfAssigned = task.ownerId === task.createdById;
      if (dto.status === 'done' && !isAdmin && !isCreator && !(selfAssigned && isOwner)) {
        throw new ForbiddenException(
          'Only the assigner can confirm delivery (mark a task done). Mark it "submitted" instead.',
        );
      }
      patch.status = dto.status;
      patch.completedAt = dto.status === 'done' ? new Date().toISOString() : null;
      record('status', `${task.status} → ${dto.status}`);
    }

    if (Object.keys(patch).length === 0) return task;
    patch.lastUpdate = new Date().toISOString();
    patch.history = history;

    const updated = await this.repo.update(id, patch);
    if (!updated) throw new NotFoundException(`Task ${id} not found`);

    // Emit AFTER the write commits so listeners never see a half-applied task.
    if (patch.ownerId && updated.ownerId !== actorId) {
      this.emit(TASK_EVENTS.ASSIGNED, updated, actorId);
    }
    if (dto.status !== undefined && dto.status !== task.status) {
      if (dto.status === 'blocked') this.emit(TASK_EVENTS.BLOCKED, updated, actorId);
      else if (dto.status === 'submitted') this.emit(TASK_EVENTS.SUBMITTED, updated, actorId);
      else if (dto.status === 'done') this.emit(TASK_EVENTS.DONE, updated, actorId);
    }
    return updated;
  }

  /** Soft delete — creator or org staff. */
  async deleteTask(actorId: string, id: string, actorRole?: OrgRole): Promise<void> {
    const task = await this.getTask(actorId, id, actorRole);
    if (task.createdById !== actorId && !callerIsOrgStaff(actorRole)) {
      throw new ForbiddenException('Only the assigner or an admin can delete a task');
    }
    await this.repo.softDelete(id, new Date().toISOString());
    this.logger.log(`Task ${id} soft-deleted by ${actorId}`);
  }
}
