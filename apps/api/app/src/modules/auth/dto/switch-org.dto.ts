import { IsString, MaxLength, MinLength } from 'class-validator';
import { Transform } from 'class-transformer';
import { ApiProperty } from '@nestjs/swagger';

export class SwitchOrgDto {
  @ApiProperty({
    example: '0a4e0d9c-9b3d-4a4a-9c1a-6b0f2f9c0b11',
    description: 'The org to switch into. You must hold an active membership of it.',
  })
  @IsString()
  // Deliberately not @IsUUID(): the id format is the orgs wave's business, and
  // a validator that disagrees with it would reject legitimate ids at the door.
  // A bad id is a 403 from the membership lookup, which is the same answer an
  // id belonging to somebody else's org gets — no oracle either way.
  @MinLength(1)
  @MaxLength(128)
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  orgId!: string;
}
