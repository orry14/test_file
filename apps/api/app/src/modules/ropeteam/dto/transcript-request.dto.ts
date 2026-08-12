import { IsString, Matches, MaxLength, MinLength } from 'class-validator';

/** Body for POST /api/ropeteam/transcript — read one session's conversation. */
export class TranscriptRequestDto {
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  memberId!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(120)
  @Matches(/^[\w.-]+$/)
  sessionId!: string;
}
