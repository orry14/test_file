import { IsIn, IsOptional, IsString, MinLength } from 'class-validator';
import { TASK_SOURCES, TASK_STATUSES, type TaskSource, type TaskStatus } from '../tasks.types.js';

/** Query params for GET /api/tasks. Composes with the caller's role scope. */
export class ListTasksDto {
  @IsOptional()
  @IsString()
  @MinLength(1)
  ownerId?: string;

  @IsOptional()
  @IsString()
  @MinLength(1)
  teamId?: string;

  @IsOptional()
  @IsIn(TASK_STATUSES)
  status?: TaskStatus;

  @IsOptional()
  @IsIn(TASK_SOURCES)
  source?: TaskSource;
}
