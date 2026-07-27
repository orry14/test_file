import React, { useEffect, useState } from 'react';
import { X, Copy, Check, Sparkles } from 'lucide-react';
import { useTwinIntro } from '@hooks/apiHooks';
import type { BelayAlert } from '@appTypes/models';

interface IntroModalProps {
  alert: BelayAlert;
  onClose: () => void;
}

export const IntroModal: React.FC<IntroModalProps> = ({ alert, onClose }) => {
  const intro = useTwinIntro();
  const [copied, setCopied] = useState(false);
  const { dev, anchor } = alert;

  useEffect(() => {
    intro.mutate({
      stuckName: dev.name,
      helperName: anchor?.helper.name ?? 'a teammate',
      reason: anchor?.reason ?? alert.blocker?.text ?? 'the same issue',
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const copy = () => {
    if (!intro.data) return;
    navigator.clipboard.writeText(intro.data.text).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  };

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center p-4" style={{ background: 'rgba(0,0,0,0.55)' }} onClick={onClose}>
      <div
        className="glass-dropdown rounded-2xl w-[min(520px,100%)] p-6 animate-kb-pop-in"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between mb-4">
          <div className="flex items-center gap-2 text-primary-light">
            <Sparkles size={18} />
            <span className="n-h3 text-text-primary">Twin-drafted intro</span>
          </div>
          <button
            onClick={onClose}
            aria-label="Close"
            className="w-8 h-8 rounded-lg border border-white/10 text-text-muted flex items-center justify-center hover:text-text-primary"
          >
            <X size={16} />
          </button>
        </div>

        <p className="n-label-regular text-text-muted mb-3">
          {dev.name.split(' ')[0]} → {anchor?.helper.name.split(' ')[0] ?? 'teammate'} · the twin only sees shared summaries
        </p>

        <div className="rounded-xl bg-white/5 border border-white/10 p-4 min-h-[96px] n-p2 text-text-primary leading-relaxed">
          {intro.isPending ? (
            <span className="text-text-secondary">Drafting the intro…</span>
          ) : (
            intro.data?.text
          )}
        </div>

        {intro.data?.source === 'fallback' && (
          <p className="n-label-regular text-accent-amber mt-2">
            Template fallback — set ANTHROPIC_API_KEY in the dev server for a model-drafted intro.
          </p>
        )}

        <div className="flex items-center justify-end gap-2.5 mt-4">
          <button className="n-btn n-btn-secondary n-btn-text" onClick={onClose}>
            Close
          </button>
          <button className="n-btn n-btn-primary n-btn-text gap-2" onClick={copy} disabled={!intro.data}>
            {copied ? <Check size={15} /> : <Copy size={15} />}
            {copied ? 'Copied' : 'Copy message'}
          </button>
        </div>
      </div>
    </div>
  );
};

export default IntroModal;
