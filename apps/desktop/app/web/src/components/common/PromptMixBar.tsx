import React from 'react';
import type { PromptMix } from '@appTypes/models';

const SEGMENTS: Array<{ key: keyof PromptMix; color: string; label: string }> = [
  { key: 'framing', color: 'var(--color-tag-blue)', label: 'framing' },
  { key: 'spec', color: 'var(--color-tag-purple)', label: 'spec' },
  { key: 'verification', color: 'var(--color-success)', label: 'verification' },
  { key: 'retry', color: 'var(--color-accent-amber)', label: 'retry' },
];

interface PromptMixBarProps {
  mix?: PromptMix;
}

export const PromptMixBar: React.FC<PromptMixBarProps> = ({ mix }) => (
  <div>
    <div className="flex h-4 rounded-md overflow-hidden border border-white/10">
      {SEGMENTS.map((s) => (
        <div
          key={s.key}
          className="mix-seg"
          style={{ width: `${Math.round((mix?.[s.key] ?? 0) * 100)}%`, background: s.color }}
        />
      ))}
    </div>
    <div className="flex flex-wrap gap-x-4 gap-y-1.5 mt-2.5">
      {SEGMENTS.map((s) => (
        <span key={s.key} className="n-label-regular text-text-secondary flex items-center gap-1.5">
          <i className="w-2.5 h-2.5 rounded-[3px] inline-block" style={{ background: s.color }} />
          {s.label} {Math.round((mix?.[s.key] ?? 0) * 100)}%
        </span>
      ))}
    </div>
  </div>
);

export default PromptMixBar;
