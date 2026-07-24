import { IsString, MinLength } from 'class-validator';

/**
 * Body for POST /api/ropeteam/admin/revoke. Unlike `/sync` and `/keys/rotate`,
 * this is an ADMIN action taken from the dashboard — JWT-authenticated, not
 * device-signed (see SYNC-PROTOCOL.md §2 "Revocation").
 */
export class RevokeDeviceDto {
  @IsString()
  @MinLength(1)
  memberId!: string;

  @IsString()
  @MinLength(1)
  deviceId!: string;
}
