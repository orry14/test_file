import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsOptional,
  IsString,
  MinLength,
} from 'class-validator';
import type { TeamRole } from '../teams.types.js';

/** Body for POST /api/teams/:id/members (admin or team manager). */
export class AssignMembersDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  // Plain strings, not @IsUUID — legacy rows can carry non-UUID ids; existence
  // is validated in the service (unknown ids 404 the batch).
  @IsString({ each: true })
  @MinLength(1, { each: true })
  userIds!: string[];

  /** Role granted to the newly added users. Defaults to 'member'. */
  @IsOptional()
  @IsIn(['manager', 'member'])
  role?: TeamRole;
}
