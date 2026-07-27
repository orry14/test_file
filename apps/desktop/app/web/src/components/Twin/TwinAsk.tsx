import React, { useState } from 'react';
import { X, Sparkles, CornerDownLeft } from 'lucide-react';
import { useTwinAsk } from '@hooks/apiHooks';
import type { TeamSnapshot } from '@appTypes/models';

interface TwinAskProps {
  snapshot: TeamSnapshot;
  onClose: () => void;
}

const SUGGESTIONS = [
  'Who should I check in with today, and why?',
  'Whose work is worth sharing with the team this week?',
  "Is anyone's rope going slack — usage flatlining while others accelerate?",
];

export const TwinAsk: React.FC<TwinAskProps> = ({ snapshot, onClose }) => {
  const ask = useTwinAsk();
  const [q, setQ] = useState('');

  const submit = (question: string) => {
    const text = question.trim();
    if (!text) return;
    ask.mutate({ question: text, snapshot });
  };

  return (
    <div className="fixed inset-0 z-[55] flex justify-end" style={{ background: 'rgba(0,0,0,0.5)' }} onClick={onClose}>
      <div
        className="glass-dropdown w-[min(480px,100%)] h-full overflow-y-auto p-6 flex flex-col scrollbar-hide"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between mb-1">
          <div className="flex items-center gap-2 text-primary-light">
            <Sparkles size={18} />
            <h2 className="n-h2 text-text-primary">Ask the twin</h2>
          </div>
          <button
            onClick={onClose}
            aria-label="Close"
            className="w-9 h-9 rounded-lg border border-white/10 text-text-muted flex items-center justify-center hover:text-text-primary"
          >
            <X size={16} />
          </button>
        </div>
        <p className="n-label-regular text-text-muted mb-5">
          Reads shared summaries only · answers point you to a person, never a score
        </p>

        <div className="flex-1 space-y-3">
          {ask.data && (
            <div className="rounded-xl bg-white/5 border border-white/10 p-4 n-p2 text-text-primary leading-relaxed animate-fade-in-up">
              {ask.data.text}
              {ask.data.source === 'fallback' && (
                <p className="n-label-regular text-accent-amber mt-2">
                  Template fallback — set ANTHROPIC_API_KEY for a model answer.
                </p>
              )}
            </div>
          )}
          {ask.isPending && <div className="n-p2 text-text-secondary">Thinking…</div>}
          {!ask.data && !ask.isPending && (
            <div className="space-y-2">
              {SUGGESTIONS.map((s) => (
                <button
                  key={s}
                  className="n-card-hover w-full text-left n-p3 text-text-secondary"
                  onClick={() => {
                    setQ(s);
                    submit(s);
                  }}
                >
                  {s}
                </button>
              ))}
            </div>
          )}
        </div>

        <form
          className="mt-4 relative"
          onSubmit={(e) => {
            e.preventDefault();
            submit(q);
          }}
        >
          <input
            className="n-input w-full pr-12"
            placeholder="Ask about the team…"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          <button
            type="submit"
            aria-label="Send"
            className="absolute right-2 top-1/2 -translate-y-1/2 w-9 h-9 rounded-lg flex items-center justify-center text-primary-light hover:bg-white/5"
          >
            <CornerDownLeft size={16} />
          </button>
        </form>
      </div>
    </div>
  );
};

export default TwinAsk;
