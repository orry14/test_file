import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

/**
 * Body for POST /api/orgs — self-serve tenant creation.
 *
 * The validation here is deliberately SHALLOW: type, presence and a length
 * ceiling, nothing semantic. Slug rules (shape, reserved names, availability)
 * and time-zone validity are enforced in OrgsService, because it is the only
 * layer that can tell "that handle is reserved" apart from "that handle is
 * taken" apart from "that handle has a space in it" — three different things a
 * signup form has to say differently. A `@Matches(SLUG_RE)` here would collapse
 * all three into one generic 400 and take the precise message away.
 */
export class CreateOrgDto {
  @ApiProperty({ example: 'Acme Corp', description: 'Display name of the organization.' })
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  name!: string;

  @ApiPropertyOptional({
    example: 'acme',
    description:
      'Public handle. Omit it and one is derived from `name`, de-duplicated with ' +
      'a numeric suffix. Supplied explicitly, it is taken literally — a taken or ' +
      'reserved handle is an error rather than something we silently rename.',
  })
  @IsOptional()
  @IsString()
  @MinLength(1)
  // Above the 40-char slug limit on purpose: an over-long handle should come
  // back as "that handle is too long" from the service, not as a nameless
  // length violation from the pipe.
  @MaxLength(64)
  @Transform(({ value }) => (typeof value === 'string' ? value.trim().toLowerCase() : value))
  slug?: string;

  @ApiPropertyOptional({
    example: 'Asia/Kolkata',
    description: 'IANA time zone — the org\'s "day" for check-ins and digests. Defaults to UTC.',
  })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  timezone?: string;
}
