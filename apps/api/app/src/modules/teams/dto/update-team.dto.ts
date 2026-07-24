import { IsHexColor, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

/** Body for PATCH /api/teams/:id (admin or team manager). */
export class UpdateTeamDto {
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(60)
  name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  description?: string;

  @IsOptional()
  @IsHexColor()
  color?: string;
}
