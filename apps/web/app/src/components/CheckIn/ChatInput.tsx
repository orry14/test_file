import React, { useState } from 'react';
import { ArrowUp } from 'lucide-react';

interface ChatInputProps {
  onSend: (text: string) => void;
  disabled?: boolean;
}

/** Bottom composer: text field + send. Enter sends; disabled while the twin is replying. */
export const ChatInput: React.FC<ChatInputProps> = ({ onSend, disabled }) => {
  const [text, setText] = useState('');

  const submit = () => {
    const trimmed = text.trim();
    if (!trimmed || disabled) return;
    onSend(trimmed);
    setText('');
  };

  return (
    <div className="flex items-center gap-2 rounded-2xl border border-white/10 bg-white/5 p-1.5 pl-4">
      <input
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            submit();
          }
        }}
        placeholder="Message your twin…"
        className="flex-1 bg-transparent n-p3 text-text-primary placeholder-text-dim focus:outline-none"
      />
      <button
        type="button"
        onClick={submit}
        disabled={disabled || !text.trim()}
        aria-label="Send"
        className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-white text-black transition-opacity disabled:opacity-30"
      >
        <ArrowUp size={18} strokeWidth={2.5} />
      </button>
    </div>
  );
};
