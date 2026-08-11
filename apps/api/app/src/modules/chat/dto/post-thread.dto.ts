import { IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

/** Body for POST /api/chat/thread/:threadKey — channel or session-thread post. */
export class PostThreadDto {
  @IsString()
  @MinLength(1)
  @MaxLength(4000)
  text!: string;

  /** The message this replies to, for Slack-style reply threads. */
  @IsOptional()
  @IsString()
  @MinLength(1)
  replyTo?: string;
}
