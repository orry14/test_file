import { Transform } from 'class-transformer';
import { IsInt, IsISO8601, IsOptional, IsBoolean, Max, Min } from 'class-validator';

/** Query params for GET /api/notifications. Recipient is always the caller. */
export class ListNotificationsDto {
  /** `?unreadOnly=true` restricts to unread rows (the dropdown's "new" view). */
  @IsOptional()
  @Transform(({ value }) => value === true || value === 'true')
  @IsBoolean()
  unreadOnly?: boolean;

  /** Keyset cursor — return notifications strictly older than this ISO time. */
  @IsOptional()
  @IsISO8601()
  before?: string;

  @IsOptional()
  @Transform(({ value }) => (value === undefined ? undefined : Number(value)))
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}
