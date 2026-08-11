import React from 'react';

/** Two-letter initials: "Hanif Mohammed" → HM, "Shyma" → SH. */
export const initialsOf = (name: string): string => {
  const words = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return '?';
  const letters = words.length >= 2 ? words[0][0] + words[1][0] : words[0].slice(0, 2);
  return letters.toUpperCase();
};

interface ChatAvatarProps {
  name: string;
  avatarUrl?: string;
  size?: number;
  className?: string;
}

/** Photo when there is one, otherwise a two-letter initials chip. */
export const ChatAvatar: React.FC<ChatAvatarProps> = ({ name, avatarUrl, size = 28, className }) => {
  const dim: React.CSSProperties = { width: size, height: size };
  const cls = className ? `rt-chat-avatar ${className}` : 'rt-chat-avatar';
  if (avatarUrl) return <img src={avatarUrl} alt={name} className={cls} style={dim} />;
  return (
    <span
      className={`${cls} rt-chat-avatar-chip`}
      style={{ ...dim, fontSize: Math.max(9, Math.round(size * 0.34)) }}
      title={name}
      aria-hidden
    >
      {initialsOf(name)}
    </span>
  );
};
