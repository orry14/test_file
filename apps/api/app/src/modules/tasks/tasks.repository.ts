import { Injectable } from '@nestjs/common';
import type { Task, TaskSource, TaskStatus } from './tasks.types.js';

export interface TaskQuery {
  ownerId?: string;
  teamId?: string;
  status?: TaskStatus;
  source?: TaskSource;
}

/**
 * Default in-memory implementation of the tasks repository contract.
 * Production overrides this with `PostgresTasksRepository` (see tasks.module.ts)
 * — same factory pattern as UsersRepository / TeamsRepository.
 *
 * Soft delete: `deletedAt` set → invisible to every query here; rows are kept.
 */
@Injectable()
export class TasksRepository {
  private readonly byId = new Map<string, Task>();

  async findById(id: string): Promise<Task | null> {
    const task = this.byId.get(id);
    return task && !task.deletedAt ? task : null;
  }

  async create(task: Task): Promise<Task> {
    this.byId.set(task.id, task);
    return task;
  }

  async update(id: string, patch: Partial<Task>): Promise<Task | null> {
    const existing = await this.findById(id);
    if (!existing) return null;
    const updated: Task = { ...existing, ...patch, id: existing.id };
    this.byId.set(id, updated);
    return updated;
  }

  /** Soft delete — flips `deletedAt`, keeps the row. */
  async softDelete(id: string, at: string): Promise<boolean> {
    const existing = await this.findById(id);
    if (!existing) return false;
    this.byId.set(id, { ...existing, deletedAt: at });
    return true;
  }

  /** Filtered listing, newest-updated first. Role scoping happens in the service. */
  async list(q: TaskQuery = {}): Promise<Task[]> {
    return [...this.byId.values()]
      .filter((t) => !t.deletedAt)
      .filter((t) => !q.ownerId || t.ownerId === q.ownerId)
      .filter((t) => !q.teamId || t.teamId === q.teamId)
      .filter((t) => !q.status || t.status === q.status)
      .filter((t) => !q.source || t.source === q.source)
      .sort((a, b) => b.lastUpdate.localeCompare(a.lastUpdate));
  }
}
