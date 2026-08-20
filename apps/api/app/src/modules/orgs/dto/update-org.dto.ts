import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';
import { MAX_AUTO_JOIN_DOMAINS } from '../orgs.service.js';

/**
 * Body for PATCH /api/orgs/current. Every field is optional — the caller sends
 * only what changed, and an absent field is left alone rather than cleared.
 *
 * `slug` is deliberately NOT patchable. It is the org's public handle: every
 * link, invite and (eventually) subdomain anyone has shared points at it, so
 * changing it silently breaks all of them. If we ever support renaming it has
 * to be its own endpoint with a redirect story, not a field in a bulk patch.
 *
 * Domain *contents* are validated in the service (shape, no '@', not a public
 * mail provider) — the checks here only bound the array so a hostile body
 * cannot make us walk a million strings.
 */
export class UpdateOrgDto {
  @ApiPropertyOptional({ example: 'Acme Corporation' })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  name?: string;

  @ApiPropertyOptional({ example: 'Asia/Kolkata', description: 'IANA time zone.' })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  timezone?: string;

  @ApiPropertyOptional({
    example: ['acme.com'],
    description:
      'Bare email domains whose verified users may join without an invite. ' +
      'Send `[]` to make the org invite-only. Public mail providers are rejected — ' +
      'auto-joining gmail.com would hand the org to anyone on the internet.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_AUTO_JOIN_DOMAINS)
  @IsString({ each: true })
  // 253 is the DNS limit on a fully-qualified name; anything longer is not a
  // domain anybody could receive mail at.
  @MaxLength(253, { each: true })
  autoJoinDomains?: string[];

  @ApiPropertyOptional({
    description:
      "Work-detail sharing (Tier 1½): members' desktops may sync repo-relative " +
      'file paths and per-session file sets. Turning it off also turns off transcriptSync.',
  })
  @IsOptional()
  @IsBoolean()
  workDetail?: boolean;

  @ApiPropertyOptional({
    description:
      "Transcript sync (Tier 2): members' desktops may sync conversations, secrets " +
      'redacted. Implies workDetail. On by default per device — members keep an off switch.',
  })
  @IsOptional()
  @IsBoolean()
  transcriptSync?: boolean;

  @ApiPropertyOptional({
    description:
      "Collab MCP: members' desktops may serve this org's project context (PRD and " +
      'decision log) to their own Claude over a local MCP server. Independent of the ' +
      'transcript knobs — it opens no conversations. Off by default.',
  })
  @IsOptional()
  @IsBoolean()
  collabMcp?: boolean;
}
