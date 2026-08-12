import {
  IsIn,
  IsISO8601,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  Min,
  MinLength,
} from 'class-validator';
import type { RopePayloadType } from '../ropeteam.types.js';

const PAYLOAD_TYPES: RopePayloadType[] = [
  'session_summaries',
  'session_transcripts',
  'checkins',
  'signals',
  'heartbeat',
  'checkin_calls',
  'progress_story',
  'profile',
  'query',
];

/**
 * Body for POST /api/ropeteam/sync — one signed envelope (see
 * SYNC-PROTOCOL.md §3). Validated as a closed shape (`forbidNonWhitelisted`,
 * set globally) so an unexpected field is a rejected request, not a silently
 * accepted one — the protocol's "over-collection drift" defense.
 */
export class SyncEnvelopeDto {
  /**
   * Wire-format version (see SYNC_PROTOCOL_VERSION). Optional and UNSIGNED, so
   * it is diagnostic only — DeviceSignatureGuard never lets it choose how a
   * signature is verified, it only uses it to explain a rejection. Declared
   * here because the global ValidationPipe runs `forbidNonWhitelisted`: an
   * undeclared field would 400 the request before the guard's message could be
   * read.
   */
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

  @IsIn(PAYLOAD_TYPES)
  payloadType!: RopePayloadType;

  @IsObject()
  body!: Record<string, unknown>;

  @IsString()
  @MinLength(1)
  contentHash!: string;
}
