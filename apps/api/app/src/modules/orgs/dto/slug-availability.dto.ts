import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsString, MaxLength, MinLength } from 'class-validator';

/**
 * Query for GET /api/orgs/slug-available.
 *
 * Same reasoning as CreateOrgDto: the ceiling is 64 rather than the slug limit
 * of 40 so that an over-long candidate reaches the service and comes back as
 * `{ available: false, reason: 'invalid' }` with an explanation, instead of a
 * 400 the signup form has to guess the meaning of. This endpoint exists to
 * produce a *precise* answer; rejecting input at the pipe defeats it.
 */
export class SlugAvailabilityQueryDto {
  @ApiProperty({ example: 'acme', description: 'The candidate handle to check.' })
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  @Transform(({ value }) => (typeof value === 'string' ? value.trim().toLowerCase() : value))
  slug!: string;
}
