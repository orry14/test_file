import React from 'react';
import clsx from 'clsx';

/**
 * Two-letter initials for the photo-less fallback. Two words → first letter of
 * each ("Hanif Mohammed" → HM); a single word → its first TWO letters
 * ("Shyma" → SH), so the chip never reads as a lonely letter.
 */
export const initialsOf = (name: string): string => {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return '?';
  const letters = words.length >= 2 ? words[0][0] + words[1][0] : words[0].slice(0, 2);
  return letters.toUpperCase();
};

interface UserAvatarProps {
  name: string;
  avatarUrl?: string;
  /** Pixel size (width = height). */
  size?: number;
  /** Optional colored status ring (e.g. STATUS_META color). */
  ringColor?: string;
  className?: string;
}

/**
 * The one avatar for the whole app: the photo when there is one, otherwise a
 * two-letter initials chip. Every roster surface should render THIS instead
 * of a raw <img> — real users mostly have no photo yet, and a bare <img>
 * with an empty src shows the browser's broken-image glyph.
 */
export const UserAvatar: React.FC<UserAvatarProps> = ({
  name,
  avatarUrl,
  size = 36,
  ringColor,
  className,
}) => {
  const dim: React.CSSProperties = {
    height: size,
    width: size,
    ...(ringColor ? { boxShadow: `0 0 0 2px ${ringColor}` } : {}),
  };
  if (avatarUrl) {
    return (
      <img
        src={avatarUrl}
        alt={name}
        className={clsx('shrink-0 rounded-full object-cover', className)}
        style={dim}
      />
    );
  }
  return (
    <span
      className={clsx(
        'grid shrink-0 select-none place-items-center rounded-full bg-primary-bg font-semibold text-primary-light',
        className,
      )}
      style={{ ...dim, fontSize: Math.max(9, Math.round(size * 0.34)) }}
      title={name}
      aria-hidden
    >
      {initialsOf(name)}
    </span>
  );
};
