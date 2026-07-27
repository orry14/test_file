import React from 'react';

const SHIMMER: React.CSSProperties = {
  background:
    'linear-gradient(90deg, var(--color-border) 25%, var(--color-border-hover) 37%, var(--color-border) 63%)',
  backgroundSize: '400% 100%',
};

const Bar: React.FC<{ w: number | string; h: number; r?: number; className?: string }> = ({
  w,
  h,
  r = 8,
  className,
}) => (
  <div
    className={`animate-shimmer ${className ?? ''}`}
    style={{ ...SHIMMER, width: w, height: h, borderRadius: r }}
  />
);

/** Placeholder matching the DevCard layout, shown while the snapshot loads. */
export const DevCardSkeleton: React.FC = () => (
  <div className="n-card card-glow-soft" aria-hidden="true">
    <div className="flex items-center gap-3">
      <Bar w={40} h={40} r={9999} />
      <div className="flex flex-col gap-2">
        <Bar w={130} h={13} />
        <Bar w={72} h={10} />
      </div>
    </div>
    <Bar w="100%" h={58} r={12} className="!mt-4" />
    <div className="mt-4 flex justify-between">
      <Bar w={64} h={22} />
      <Bar w={110} h={14} />
    </div>
    <Bar w="100%" h={28} r={6} className="!mt-3" />
    <div className="mt-3 flex justify-between">
      <Bar w={80} h={20} r={9999} />
      <Bar w={90} h={12} />
    </div>
  </div>
);

export default DevCardSkeleton;
