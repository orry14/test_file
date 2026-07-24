import { IsObject, IsOptional, IsString, MinLength } from 'class-validator';

class DeviceInfoDto {
  @IsOptional()
  @IsString()
  hostname?: string;

  @IsOptional()
  @IsString()
  os?: string;

  @IsOptional()
  @IsString()
  appVersion?: string;
}

/** Body for POST /api/ropeteam/enroll — no signature yet, the token is the bootstrap credential. */
export class EnrollDto {
  @IsString()
  @MinLength(1)
  enrollToken!: string;

  /** Raw 32-byte Ed25519 public key, base64. */
  @IsString()
  @MinLength(1)
  publicKey!: string;

  @IsOptional()
  @IsString()
  displayName?: string;

  @IsOptional()
  @IsObject()
  deviceInfo?: DeviceInfoDto;
}
