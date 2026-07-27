import React from 'react';
import clsx from 'clsx';

export type PillTone = 'neutral' | 'pink' | 'success' | 'amber' | 'blue' | 'purple' | 'danger';

const TONE: Record<PillTone, string> = {
  neutral: 'bg-white/5 text-text-secondary border border-white/10',
  pink: 'text-primary-light border',
  success: 'text-success border',
  amber: 'text-accent-amber border',
  blue: 'text-tag-blue border',
  purple: 'text-tag-purple border',
  danger: 'text-error border',
};

const TONE_STYLE: Partial<Record<PillTone, React.CSSProperties>> = {
  pink: { background: 'var(--color-primary-bg)', borderColor: 'var(--color-primary-border)' },
  success: { background: 'var(--color-success-bg)', borderColor: 'var(--color-success-border)' },
  amber: { background: 'var(--color-accent-amber-bg)', borderColor: 'var(--color-accent-amber-border)' },
  blue: { background: 'var(--color-tag-blue-bg)', borderColor: 'var(--color-tag-blue-border)' },
  purple: { background: 'var(--color-tag-purple-bg)', borderColor: 'var(--color-tag-purple-border)' },
  danger: { background: 'var(--color-error-bg)', borderColor: 'var(--color-error-border)' },
};

interface PillProps {
  tone?: PillTone;
  children: React.ReactNode;
  className?: string;
}

export const Pill: React.FC<PillProps> = ({ tone = 'neutral', children, className }) => (
  <span
    className={clsx(
      'inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 n-label-medium',
      TONE[tone],
      className,
    )}
    style={TONE_STYLE[tone]}
  >
    {children}
  </span>
);

export default Pill;
