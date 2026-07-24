import { IsIn, IsISO8601, IsInt, IsObject, IsString, Min, MinLength } from 'class-validator';
import type { RopePayloadType } from '../ropeteam.types.js';

const PAYLOAD_TYPES: RopePayloadType[] = [
  'session_summaries',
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
