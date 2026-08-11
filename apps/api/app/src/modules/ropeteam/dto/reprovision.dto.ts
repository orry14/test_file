import { IsString, MinLength } from 'class-validator';

/**
 * Body for POST /api/ropeteam/admin/reprovision — an admin action (JWT, not
 * device-signed) that forgets a member's Napster profile so their next call
 * provisions a fresh agent. The escape hatch for agents created before the
 * shared tools existed (an agent pins the function ids it was created with).
 */
export class ReprovisionDto {
  @IsString()
  @MinLength(1)
  memberId!: string;
}
