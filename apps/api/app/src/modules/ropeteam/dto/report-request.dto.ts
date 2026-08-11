import {
  IsBoolean,
  IsISO8601,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

/**
 * Body for POST /api/ropeteam/report (web/JWT) — read one member's structured
 * work report for a window. Devices carry these same fields inside their signed
 * envelope's `body` instead.
 */
export class ReportRequestDto {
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

  /** Human label for the timeframe (e.g. "This Week"). */
  @IsOptional()
  @IsString()
  @MaxLength(60)
  window?: string;

  /**
   * The business date being asked about (YYYY-MM-DD) — the caller's own
   * calendar date. The server maps it to the member's matching day, so a
   * viewer whose clock still says Thursday reads the member's Thursday.
   */
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  date?: string;
}

/**
 * Body for POST /api/ropeteam/team-digest (web/JWT) — the manager-facing read.
 * No memberId: the digest spans everyone the caller is allowed to see.
 */
export class TeamDigestRequestDto {
  @IsOptional()
  @IsISO8601()
  from?: string;

  @IsOptional()
  @IsISO8601()
  to?: string;

  @IsOptional()
  @IsString()
  @MaxLength(60)
  window?: string;
}

/**
 * Body for POST /api/ropeteam/adjust-item — a manager correcting a score or
 * clearing something off their list. The item is addressed by (member, title)
 * rather than by id, so a correction survives the next regeneration.
 */
export class AdjustItemDto {
  @IsOptional()
  @IsString()
  @MinLength(1)
  memberId?: string;

  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(140)
  itemTitle?: string;

  /** Addresses an INSIGHT rather than a work item (they have no single owner). */
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  insightKey?: string;

  /** Which digest window the insight came from. */
  @IsOptional()
  @IsISO8601()
  windowFrom?: string;

  /** The manager's impact score, replacing the model's. */
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(5)
  impact?: number;

  /** Recognise a win so it stops being suggested. */
  @IsOptional()
  @IsBoolean()
  acknowledge?: boolean;

  /** Mark a need dealt with so it stops nagging. */
  @IsOptional()
  @IsBoolean()
  handled?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(400)
  note?: string;
}
