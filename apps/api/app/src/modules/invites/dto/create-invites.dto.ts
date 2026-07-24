import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayNotEmpty,
  IsArray,
  IsEmail,
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';
import type { OrgRole } from '../../orgs/orgs.types.js';

/**
 * Upper bound on one invite batch.
 *
 * Every address in the batch costs a token generation and a synchronous
 * provider round trip, so an unbounded array turns one HTTP request into an
 * arbitrarily long one — and, with a mail provider that rate-limits, into a
 * half-sent batch. 100 comfortably covers "paste the team from a spreadsheet"
 * while keeping the worst case a request an operator can reason about.
 */
export const MAX_INVITES_PER_REQUEST = 100;

/** Body for POST /api/orgs/current/invites (owner/admin). */
export class CreateInvitesDto {
  @ApiProperty({
    example: ['jane@acme.com', 'raj@acme.com'],
    description:
      'Addresses to invite. Anyone who is already an active member is skipped ' +
      'rather than failing the request.',
  })
  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(MAX_INVITES_PER_REQUEST)
  @IsEmail({}, { each: true })
  // Normalise here rather than in the service so the @IsEmail check and the
  // stored value see the same string — an address that only validates before
  // trimming is an address we would store in a shape we can never match again.
  @Transform(({ value }) =>
    Array.isArray(value)
      ? value.map((v: unknown) => (typeof v === 'string' ? v.trim().toLowerCase() : v))
      : value,
  )
  emails!: string[];

  @ApiPropertyOptional({
    enum: ['owner', 'admin', 'member'],
    default: 'member',
    description:
      'Role the invitees receive in this org. Only an owner may invite another owner.',
  })
  @IsOptional()
  @IsIn(['owner', 'admin', 'member'])
  role?: OrgRole;

  @ApiPropertyOptional({
    description:
      'Team the invitee should land in once they accept. Carried on the invite; ' +
      'team assignment itself is owned by the teams module.',
  })
  @IsOptional()
  // Deliberately not @IsUUID(), for the same reason SwitchOrgDto is not: the id
  // format belongs to the teams module, and a validator that disagrees with it
  // would reject legitimate ids at the door.
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  teamId?: string;
}
