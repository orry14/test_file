import {
  IsIn,
  IsISO8601,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import {
  TASK_PRIORITIES,
  TASK_SOURCES,
  type TaskPriority,
  type TaskSource,
} from '../tasks.types.js';

/** Body for POST /api/tasks. */
export class CreateTaskDto {
  @IsString()
  @MinLength(2)
  @MaxLength(160)
  title!: string;

  @IsOptional()
  @IsString()
  @MaxLength(4000)
  notes?: string;

  @IsOptional()
  @IsIn(TASK_SOURCES)
  source?: TaskSource;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  sourceLink?: string;

  /** Assignee — defaults to the caller. Assigning others needs admin/manager. */
  @IsOptional()
  @IsString()
  @MinLength(1)
  ownerId?: string;

  @IsOptional()
  @IsString()
  @MinLength(1)
  teamId?: string;

  @IsOptional()
  @IsIn(TASK_PRIORITIES)
  priority?: TaskPriority;

  @IsOptional()
  @IsISO8601()
  deadline?: string;

  /** AI extraction confidence 0..1 — only for extracted tasks. */
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(1)
  confidence?: number;
}
