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
