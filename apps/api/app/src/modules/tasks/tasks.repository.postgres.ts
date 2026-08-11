import { Injectable } from '@nestjs/common';
import { DOC_TYPE } from '../storage/doc-types.js';
import { PostgresBaseRepository } from '../postgres/postgres-base.repository.js';
import { TasksRepository, type TaskQuery } from './tasks.repository.js';
import type { Task } from './tasks.types.js';

/**
 * Postgres-backed tasks repository.
 *
 *   id   = taskId (uuid)
 *   pk   = ownerId
 *   type = 'task'
 *
 * Soft delete: live queries always filter `(doc->>'deletedAt') IS NULL`. The
 * `->>` operator yields SQL NULL for both an absent key and a JSON null, so one
 * predicate covers a task that was never deleted and one whose `deletedAt` was
 * explicitly cleared.
 */
@Injectable()
export class PostgresTasksRepository extends TasksRepository {
  constructor(private readonly base: PostgresBaseRepository) {
    super();
  }

  override async findById(id: string): Promise<Task | null> {
    const rows = await this.base.queryDocs<Task>(
      `type = $1 AND id = $2 AND (doc->>'deletedAt') IS NULL`,
      [DOC_TYPE.TASK, id],
      { limit: 1 },
    );
    return rows[0] ?? null;
  }

  override async create(task: Task): Promise<Task> {
    return this.base.upsert(DOC_TYPE.TASK, task.ownerId, task);
  }

  override async update(id: string, patch: Partial<Task>): Promise<Task | null> {
    const existing = await this.findById(id);
    if (!existing) return null;
    const merged: Task = { ...existing, ...patch, id: existing.id };
    if (patch.ownerId && patch.ownerId !== existing.ownerId) {
      // Reassignment moves the row to the new owner's partition: delete + insert.
      await this.base.pointDelete(DOC_TYPE.TASK, existing.id, existing.ownerId);
      return this.base.upsert(DOC_TYPE.TASK, merged.ownerId, merged);
    }
    return this.base.upsert(DOC_TYPE.TASK, merged.ownerId, merged);
  }

  override async softDelete(id: string, at: string): Promise<boolean> {
    const existing = await this.findById(id);
    if (!existing) return false;
    await this.base.upsert(DOC_TYPE.TASK, existing.ownerId, { ...existing, deletedAt: at });
    return true;
  }

  override async list(q: TaskQuery = {}): Promise<Task[]> {
    const clauses = ['type = $1', `(doc->>'deletedAt') IS NULL`];
    const params: unknown[] = [DOC_TYPE.TASK];
    if (q.ownerId) {
      params.push(q.ownerId);
      clauses.push(`doc->>'ownerId' = $${params.length}`);
    }
    if (q.teamId) {
      params.push(q.teamId);
      clauses.push(`doc->>'teamId' = $${params.length}`);
    }
    if (q.status) {
      params.push(q.status);
      clauses.push(`doc->>'status' = $${params.length}`);
    }
    if (q.source) {
      params.push(q.source);
      clauses.push(`doc->>'source' = $${params.length}`);
    }
    return this.base.queryDocs<Task>(clauses.join(' AND '), params, {
      orderBy: `doc->>'lastUpdate' DESC`,
    });
  }
}
