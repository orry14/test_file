import { IsString, MaxLength, MinLength } from 'class-validator';

/** Body for POST /api/chat/with/:userId. */
export class SendMessageDto {
  @IsString()
  @MinLength(1)
  @MaxLength(4000)
  text!: string;
}
