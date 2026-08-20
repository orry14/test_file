import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsBoolean, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

const trimmed = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

export class InviteCollaboratorDto {
  @ApiProperty({ example: 'ropeteam-api', description: 'Project name or canonical key' })
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  @Transform(trimmed)
  projectKey!: string;

  @ApiProperty({
    description: 'The member to invite. Identity of the INVITER comes from the token.',
  })
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  @Transform(trimmed)
  memberId!: string;

  @ApiPropertyOptional({ description: 'Optional note shown to the invitee' })
  @IsOptional()
  @IsString()
  @MaxLength(280)
  @Transform(trimmed)
  note?: string;
}

export class RespondCollaboratorDto {
  @ApiProperty({ example: 'ropeteam-api' })
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  @Transform(trimmed)
  projectKey!: string;

  @ApiProperty({ description: 'true accepts, false declines' })
  @IsBoolean()
  accept!: boolean;
}

export class RevokeCollaboratorDto {
  @ApiProperty({ example: 'ropeteam-api' })
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  @Transform(trimmed)
  projectKey!: string;

  @ApiProperty({ description: 'Whose access to revoke. Pass your own id to leave a project.' })
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  @Transform(trimmed)
  memberId!: string;
}

/**
 * A member asking a project for access. There is deliberately NO memberId
 * here: the requester is whoever the token or device envelope proves, so a
 * request can never be filed in someone else's name.
 */
export class RequestAccessDto {
  @ApiProperty({ example: 'ropeteam-api', description: 'Project name or canonical key' })
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  @Transform(trimmed)
  projectKey!: string;

  @ApiPropertyOptional({ description: 'Optional note shown to the approvers' })
  @IsOptional()
  @IsString()
  @MaxLength(280)
  @Transform(trimmed)
  note?: string;
}

/** An approver answering a request. `memberId` is the REQUESTER, never the actor. */
export class DecideAccessDto {
  @ApiProperty({ example: 'ropeteam-api' })
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  @Transform(trimmed)
  projectKey!: string;

  @ApiProperty({ description: 'Whose request is being decided.' })
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  @Transform(trimmed)
  memberId!: string;

  @ApiProperty({ description: 'true approves, false declines' })
  @IsBoolean()
  approve!: boolean;
}

/**
 * Owner/admin: designate a project's founder (native-access member). The
 * target `memberId` is an explicit staff choice from the roster — never taken
 * from session metadata. `expectedCurrentFounder` is the confirmation token:
 * what the admin believes the current founder is, enforced server-side.
 */
export class SetFounderDto {
  @ApiProperty({ example: 'ropeteam-api' })
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  @Transform(trimmed)
  projectKey!: string;

  @ApiProperty({ description: 'The roster member to make founder.' })
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  @Transform(trimmed)
  memberId!: string;

  @ApiPropertyOptional({
    description:
      'The founder the admin believes is current (or null). If it no longer matches, the change is refused.',
    nullable: true,
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  @Transform(trimmed)
  expectedCurrentFounder?: string | null;
}

/** Owner/admin: enable or disable a project's discoverability. */
export class SetDiscoverableDto {
  @ApiProperty({ example: 'ropeteam-api' })
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  @Transform(trimmed)
  projectKey!: string;

  @ApiProperty({ description: 'true makes the project requestable by non-members; false hides it.' })
  @IsBoolean()
  discoverable!: boolean;
}
