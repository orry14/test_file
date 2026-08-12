import { IsString, Matches, MaxLength, MinLength } from 'class-validator';

/** Body for POST /api/ropeteam/project-work — one project room's Work tab. */
export class ProjectWorkRequestDto {
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  @Matches(/^\S(?:[\s\S]*\S)?$/)
  projectKey!: string;
}
