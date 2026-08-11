import { IsBoolean, IsISO8601, IsOptional, IsString, MinLength } from 'class-validator';

/**
 * Body for POST /api/ropeteam/admin/purge — delete a member's synced activity by
 * project, by date, or both. Admin action from the dashboard, JWT-authenticated.
 * At least one of `project` / `before` must be present; the service refuses an
 * empty filter rather than wiping everything.
 */
export class PurgeDataDto {
  @IsString()
  @MinLength(1)
  memberId!: string;

  /** Project name to remove, matched case-insensitively. */
  @IsOptional()
  @IsString()
  @MinLength(1)
  project?: string;

  /** Remove activity older than this instant. */
  @IsOptional()
  @IsISO8601()
  before?: string;

  /**
   * Keep the project out of future syncs too (default). Set false for a one-off
   * delete that the member's next sync is allowed to restore.
   */
  @IsOptional()
  @IsBoolean()
  excludeFuture?: boolean;
}
