import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsIn, IsOptional } from 'class-validator';
import type { DigestCadence } from '../orgs.types.js';

/**
 * Body for PATCH /api/orgs/current/preferences — the caller's own member
 * preferences. Both fields are optional so each control saves on its own; any
 * member may set their own, it never touches what they can see.
 */
export class UpdatePreferencesDto {
  @ApiPropertyOptional({ enum: ['off', 'daily', 'weekly'], example: 'weekly' })
  @IsOptional()
  @IsIn(['off', 'daily', 'weekly'])
  digestCadence?: DigestCadence;

  @ApiPropertyOptional({ example: false })
  @IsOptional()
  @IsBoolean()
  stuckMatchOptOut?: boolean;
}
