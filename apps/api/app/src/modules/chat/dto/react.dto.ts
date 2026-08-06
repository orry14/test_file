import { ApiProperty } from '@nestjs/swagger';
import { IsString, MaxLength, MinLength } from 'class-validator';

export class ReactDto {
  /** One emoji. Bounded because it becomes part of the reaction's id. */
  @ApiProperty({ example: '👍' })
  @IsString()
  @MinLength(1)
  @MaxLength(24)
  emoji!: string;
}
