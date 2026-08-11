import React from 'react';

/** Two-letter initials: "Hanif Mohammed" → HM, "Shyma" → SH. */
const initialsOf = (name: string): string => {
  const words = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return '?';
  const letters = words.length >= 2 ? words[0][0] + words[1][0] : words[0].slice(0, 2);
  return letters.toUpperCase();
};

interface PersonAvatarProps {
  name: string;
  avatarUrl?: string;
  size?: number;
  /** Optional coloured ring (e.g. the team colour) so a row reads by team at a glance. */
  ringColor?: string;
}

/** Photo when there is one, otherwise a two-letter initials chip — a bare
 *  <img> with an empty src shows the browser's broken-image glyph. */
export const PersonAvatar: React.FC<PersonAvatarProps> = ({ name, avatarUrl, size = 36, ringColor }) => {
  const dim: React.CSSProperties = {
    width: size,
    height: size,
    ...(ringColor ? { boxShadow: `0 0 0 2px ${ringColor}` } : {}),
  };
  if (avatarUrl) {
    return <img src={avatarUrl} alt={name} className="shrink-0 rounded-full object-cover" style={dim} />;
  }
  return (
    <span
      className="grid shrink-0 select-none place-items-center rounded-full bg-primary-bg font-semibold text-primary-light"
      style={{ ...dim, fontSize: Math.max(9, Math.round(size * 0.34)) }}
      title={name}
      aria-hidden
    >
      {initialsOf(name)}
    </span>
  );
};
