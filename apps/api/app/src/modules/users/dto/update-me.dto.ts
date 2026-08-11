import { IsOptional, IsString, Matches, MaxLength, MinLength, ValidateIf } from 'class-validator';

/**
 * A base64-encoded data URL for one of the avatar image types we accept.
 * The UI resizes to a 256px square (~10–40 KB) before sending, so the cap
 * below is generous headroom, not the expected size.
 */
export const AVATAR_DATA_URL = /^data:image\/(png|jpe?g|gif|webp);base64,[A-Za-z0-9+/]+=*$/;
/** ~1 MB of base64 — far above a 256px avatar, comfortably below body/doc limits. */
export const AVATAR_MAX_LENGTH = 1_400_000;
/** Display-name cap, shared with the device-signed profile sync path. */
export const NAME_MAX_LENGTH = 80;

/**
 * Body accepted by PATCH /api/me. Every field is optional — the user sends
 * only what they want to change. Empty body is allowed (no-op).
 *
 * Identity fields (`id`, `email`, `status`, `role`) are NEVER patchable from
 * here; they're owned by the auth flow and the system, not the user.
 */
export class UpdateMeDto {
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(NAME_MAX_LENGTH)
  name?: string;

  /**
   * Profile picture as a base64 data URL, or an empty string to clear an
   * existing one. The empty-string case skips the pattern check (via
   * {@link ValidateIf}) so users can remove their photo.
   */
  @IsOptional()
  @IsString()
  @MaxLength(AVATAR_MAX_LENGTH)
  @ValidateIf((o: UpdateMeDto) => o.avatarDataUrl !== '')
  @Matches(AVATAR_DATA_URL, {
    message: 'avatarDataUrl must be a base64 data URL for a png, jpeg, gif, or webp image',
  })
  avatarDataUrl?: string;
}
