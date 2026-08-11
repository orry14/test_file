import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, Matches, MaxLength, ValidateIf } from 'class-validator';

/**
 * The mark renders at 28–34px, so 128px square is already generous on a retina
 * display — roughly 10 KB. The user-avatar cap is 1.4 MB because a photo gets
 * looked at; a top-bar chip does not, and this doc is fetched by every client.
 */
export const LOGO_MAX_LENGTH = 96_000;
export const LOGO_DATA_URL = /^data:image\/(png|jpe?g|webp);base64,[A-Za-z0-9+/]+=*$/;

export class UpdateBrandingDto {
  @ApiPropertyOptional({
    description: 'A downscaled square logo as a data URL, or null to clear it.',
    nullable: true,
  })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(LOGO_MAX_LENGTH)
  @Matches(LOGO_DATA_URL, { message: 'logoDataUrl must be a png, jpeg or webp data URL' })
  logoDataUrl?: string | null;
}
