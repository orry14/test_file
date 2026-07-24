import { IsOptional, IsString, MinLength } from 'class-validator';

/**
 * Body for POST /api/ropeteam/enroll-tokens. Self-service by default (the
 * caller mints a token for their own account to paste into the desktop app);
 * an admin may pass `userId` to mint one on someone else's behalf.
 */
export class IssueEnrollTokenDto {
  @IsOptional()
  @IsString()
  @MinLength(1)
  userId?: string;
}
