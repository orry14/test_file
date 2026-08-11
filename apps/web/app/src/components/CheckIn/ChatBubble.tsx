import React from 'react';
import clsx from 'clsx';
import type { ChatMessage } from '@appTypes/models';

interface ChatBubbleProps {
  message: ChatMessage;
  twinAvatar: string;
  twinName: string;
}

/** One chat turn. Twin bubbles are grounded (bg-white/5); member bubbles lift to white/10. */
export const ChatBubble: React.FC<ChatBubbleProps> = ({ message, twinAvatar, twinName }) => {
  const isTwin = message.author === 'twin';

  return (
    <div className={clsx('flex items-end gap-2.5', isTwin ? 'justify-start' : 'justify-end')}>
      {isTwin && (
        <img
          src={twinAvatar}
          alt={twinName}
          className="h-8 w-8 shrink-0 rounded-full object-cover ring-1 ring-primary-border"
        />
      )}
      <div
        className={clsx(
          'max-w-[78%] rounded-2xl px-4 py-3 n-p3 leading-relaxed',
          isTwin
            ? 'rounded-bl-sm border border-white/10 bg-white/5 text-text-primary'
            : 'rounded-br-sm bg-white/10 text-text-primary',
        )}
      >
        {message.text}
      </div>
    </div>
  );
};
