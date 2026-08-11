import { IsISO8601, IsInt, IsObject, IsOptional, IsString, Min, MinLength } from 'class-validator';

/**
 * Body for POST /api/ropeteam/keys/rotate — signed by the CURRENT key (see
 * SYNC-PROTOCOL.md §2 "Rotation"). Same envelope + signature verification as
 * `/sync`; `body.newPublicKey` carries the replacement raw Ed25519 public key.
 */
export class RotateKeyDto {
  /** Same unsigned, diagnostic-only field as SyncEnvelopeDto.protocol. */
  @IsOptional()
  @IsInt()
  @Min(1)
  protocol?: number;

  @IsString()
  @MinLength(1)
  memberId!: string;

  @IsString()
  @MinLength(1)
  deviceId!: string;

  @IsInt()
  @Min(1)
  seq!: number;

  @IsISO8601()
  issuedAt!: string;

  @IsObject()
  body!: Record<string, unknown>;

  @IsString()
  @MinLength(1)
  contentHash!: string;
}
