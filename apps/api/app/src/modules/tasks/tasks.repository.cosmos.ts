import type { SqlParameter } from '@azure/cosmos';
import { Injectable } from '@nestjs/common';
import { CosmosBaseRepository } from '../cosmos/cosmos-base.repository.js';
import { DOC_TYPE } from '../cosmos/cosmos.types.js';
import { TasksRepository, type TaskQuery } from './tasks.repository.js';
import type { Task } from './tasks.types.js';

/**
 * Cosmos-backed tasks repository.
 *
 *   id   = taskId (uuid minted by TasksService.createTask)
 *   pk   = ownerId (partnership-board's partition strategy — "my tasks" is a
 *          single-partition query; cross-owner listings are cross-partition,
 *          fine at team scale)
 *   type = 'task'
 *
 * Soft delete: live queries always filter `IS_NULL(c.deletedAt) OR NOT
 * IS_DEFINED(c.deletedAt)`.
 */
@Injectable()
export class CosmosTasksRepository extends TasksRepository {
  constructor(private readonly base: CosmosBaseRepository) {
    super();
  }

  override async findById(id: string): Promise<Task | null> {
    // pk = ownerId, which the caller doesn't know — cross-partition point query.
    const rows = await this.base.query<Task>(
      DOC_TYPE.TASK,
      'SELECT * FROM c WHERE c.type = @docType AND c.id = @id AND ' +
        '(NOT IS_DEFINED(c.deletedAt) OR IS_NULL(c.deletedAt))',
      [{ name: '@id', value: id }],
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
      // Reassignment moves the doc to the new owner's partition: delete + insert.
      await this.base.pointDelete(existing.id, existing.ownerId);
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
    const clauses = ['c.type = @docType', '(NOT IS_DEFINED(c.deletedAt) OR IS_NULL(c.deletedAt))'];
    const params: SqlParameter[] = [];
    if (q.ownerId) {
      clauses.push('c.ownerId = @ownerId');
      params.push({ name: '@ownerId', value: q.ownerId });
    }
    if (q.teamId) {
      clauses.push('c.teamId = @teamId');
      params.push({ name: '@teamId', value: q.teamId });
    }
    if (q.status) {
      clauses.push('c.status = @status');
      params.push({ name: '@status', value: q.status });
    }
    if (q.source) {
      clauses.push('c.source = @source');
      params.push({ name: '@source', value: q.source });
    }
    return this.base.query<Task>(
      DOC_TYPE.TASK,
      `SELECT * FROM c WHERE ${clauses.join(' AND ')} ORDER BY c.lastUpdate DESC`,
      params,
    );
  }
}
