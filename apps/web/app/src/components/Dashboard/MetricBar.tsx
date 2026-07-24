import React from 'react';

interface MetricBarProps {
  label: string;
  value: number; // 0-100
  color: string;
}

/** One labeled horizontal meter — used for the Team Pulse panel's sub-metrics. */
export const MetricBar: React.FC<MetricBarProps> = ({ label, value, color }) => {
  const pct = Math.max(0, Math.min(100, value));
  return (
    <div className="flex items-center gap-3">
      <span className="w-28 shrink-0 n-label-regular text-text-secondary">{label}</span>
      <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-white/10">
        <div
          className="h-full rounded-full transition-[width]"
          style={{ width: `${pct}%`, backgroundColor: color }}
        />
      </div>
      <span className="w-8 shrink-0 text-right n-label-medium text-text-primary">{Math.round(pct)}</span>
    </div>
  );
};

export default MetricBar;
