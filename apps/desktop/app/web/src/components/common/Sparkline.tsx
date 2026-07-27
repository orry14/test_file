import React from 'react';
import { sparkPoints } from '@utils/format';
import type { TrailPoint } from '@appTypes/models';

interface SparklineProps {
  trail: TrailPoint[];
  tone?: 'pink' | 'danger' | 'muted';
}

export const Sparkline: React.FC<SparklineProps> = ({ trail, tone = 'pink' }) => {
  const stroke =
    tone === 'danger' ? 'var(--color-error)' : tone === 'muted' ? 'var(--color-text-muted)' : 'var(--color-primary)';
  return (
    <svg className="w-full h-8 block" viewBox="0 0 100 32" preserveAspectRatio="none" aria-hidden="true">
      <polyline points={sparkPoints(trail)} fill="none" stroke={stroke} strokeWidth="1.5" />
    </svg>
  );
};

export default Sparkline;
