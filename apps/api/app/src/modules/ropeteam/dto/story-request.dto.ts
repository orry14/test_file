import { IsBoolean, IsISO8601, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

/**
 * Body for POST /api/ropeteam/story (web/JWT). The desktop calls
 * /story-for-device instead, carrying these same fields inside its signed
 * envelope's `body`.
 */
export class StoryRequestDto {
  /** The member the story is about. */
  @IsString()
  @MinLength(1)
  memberId!: string;

  /** Inclusive window start (ISO). Omitted = all time. */
  @IsOptional()
  @IsISO8601()
  from?: string;

  /** Window end (ISO). Omitted = now. */
  @IsOptional()
  @IsISO8601()
  to?: string;

  /** Human label for the timeframe (e.g. "This Week"), shown in the summary + cache key display. */
  @IsOptional()
  @IsString()
  @MaxLength(60)
  window?: string;

  /** Force a fresh generation instead of returning the cached story for this window. */
  @IsOptional()
  @IsBoolean()
  refresh?: boolean;
}
