import {
  ArrayMaxSize,
  IsArray,
  IsHexColor,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';

/** Body for POST /api/teams (admin only). */
export class CreateTeamDto {
  @IsString()
  @MinLength(2)
  @MaxLength(60)
  name!: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  description?: string;

  /** Accent colour for the team tile, e.g. "#dd52cb". */
  @IsOptional()
  @IsHexColor()
  color?: string;

  /**
   * Optional initial members (assigned with role 'member'). Plain strings, not
   * @IsUUID — legacy rows can carry non-UUID ids, and existence is the real
   * gate (buildMemberships 404s on unknown ids).
   */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @IsString({ each: true })
  @MinLength(1, { each: true })
  memberIds?: string[];
}
