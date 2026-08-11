import { IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

/** Body for POST /api/chat/messages/:id/task. All optional — sensible defaults. */
export class ConvertMessageDto {
  /** Task owner — defaults to the message's sender. */
  @IsOptional()
  @IsString()
  @MinLength(1)
  ownerId?: string;

  /** Task title — defaults to the message text. */
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(160)
  title?: string;

  @IsOptional()
  @IsString()
  @MinLength(1)
  teamId?: string;
}
