import React from 'react';
import clsx from 'clsx';
import type { ClimbStage } from '@appTypes/models';

const STAGES: ClimbStage[] = ['asking', 'delegating', 'orchestrating', 'verifying'];
const HEIGHTS: Record<ClimbStage, number> = { asking: 34, delegating: 58, orchestrating: 82, verifying: 108 };

interface ClimbCurveProps {
  current?: ClimbStage;
}

export const ClimbCurve: React.FC<ClimbCurveProps> = ({ current }) => (
  <div className="flex items-end gap-2.5 h-[120px]">
    {STAGES.map((st) => (
      <div key={st} className="flex-1 flex flex-col items-center justify-end gap-1.5">
        <div className={clsx('climb-bar', current === st && 'climb-bar--on')} style={{ height: HEIGHTS[st] }} />
        <div className={clsx('n-label-regular', current === st ? 'text-text-primary font-semibold' : 'text-text-muted')}>
          {st}
        </div>
      </div>
    ))}
  </div>
);

export default ClimbCurve;
