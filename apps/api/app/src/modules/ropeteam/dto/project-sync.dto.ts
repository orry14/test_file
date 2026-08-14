import { ApiProperty } from '@nestjs/swagger';
import { IsIn, IsString, MaxLength, MinLength } from 'class-validator';

/**
 * Body for PATCH /api/ropeteam/my/project-sync — one row of the caller's own
 * project→org routing, expressed from the org they are signed into. `'sync'`
 * routes the project here, `'off'` keeps it off entirely, `'follow'` clears the
 * rule so it follows the default. There is deliberately no orgId: the web can
 * only ever express THIS org, so a route to a different org can never be recorded.
 */
export class ProjectSyncDto {
  @ApiProperty({ example: 'ropeteam-api' })
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  project!: string;

  @ApiProperty({ enum: ['sync', 'off', 'follow'], example: 'sync' })
  @IsIn(['sync', 'off', 'follow'])
  rule!: 'sync' | 'off' | 'follow';
}
