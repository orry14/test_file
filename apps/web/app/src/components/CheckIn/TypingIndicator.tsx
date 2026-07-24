import React from 'react';

interface TypingIndicatorProps {
  twinAvatar: string;
  twinName: string;
}

/** Three-dot "twin is typing" bubble shown while the twin composes a reply. */
export const TypingIndicator: React.FC<TypingIndicatorProps> = ({ twinAvatar, twinName }) => (
  <div className="flex items-end gap-2.5">
    <img
      src={twinAvatar}
      alt={twinName}
      className="h-8 w-8 shrink-0 rounded-full object-cover ring-1 ring-primary-border"
    />
    <div className="rounded-2xl rounded-bl-sm border border-white/10 bg-white/5 px-4 py-3.5">
      <div className="flex items-center gap-1">
        {[0, 150, 300].map((delay) => (
          <span
            key={delay}
            className="h-1.5 w-1.5 animate-bounce rounded-full bg-text-muted"
            style={{ animationDelay: `${delay}ms` }}
          />
        ))}
      </div>
    </div>
  </div>
);
