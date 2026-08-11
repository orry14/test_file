import React from 'react';
import { ChevronRight, type LucideIcon } from 'lucide-react';
import { ScoreSparkline } from './ScoreSparkline';

interface StatVitalCardProps {
  icon: LucideIcon;
  label: string;
  value: string | number;
  deltaLabel?: string; // e.g. "+2" or "-3", already signed
  deltaTone?: 'success' | 'error' | 'neutral';
  caption: string;
  accent: string; // base hex
  accentBg: string;
  accentBorder: string;
  sparkline: number[];
  onClick?: () => void;
}

const DELTA_CLASS: Record<'success' | 'error' | 'neutral', string> = {
  success: 'text-success',
  error: 'text-error',
  neutral: 'text-text-muted',
};

/** One "vitals" card — icon badge, mini sparkline, big number + delta, label, caption, drill-in. */
export const StatVitalCard: React.FC<StatVitalCardProps> = ({
  icon: Icon,
  label,
  value,
  deltaLabel,
  deltaTone = 'neutral',
  caption,
  accent,
  accentBg,
  accentBorder,
  sparkline,
  onClick,
}) => {
  // A card with no onClick is a plain summary tile — it shouldn't look or act
  // clickable (no hover-lift, no chevron, no button semantics/focus stop).
  const interactive = Boolean(onClick);
  const Tag = interactive ? 'button' : 'div';

  return (
    <Tag
      type={interactive ? 'button' : undefined}
      onClick={onClick}
      className={`group relative flex flex-col gap-2.5 overflow-hidden rounded-2xl border border-white/10 bg-white/5 p-4 text-left transition-all focus:outline-none ${
        interactive ? 'hover:-translate-y-0.5 hover:border-white/20 hover:bg-white/[0.08] focus-visible:border-primary-border' : ''
      }`}
    >
      <div className="flex items-start justify-between gap-2">
        <div
          className="grid h-8 w-8 shrink-0 place-items-center rounded-md border"
          style={{ backgroundColor: accentBg, borderColor: accentBorder, color: accent }}
        >
          <Icon size={16} />
        </div>
        <div className="h-10 w-20 shrink-0">
          <ScoreSparkline values={sparkline} color={accent} height={40} />
        </div>
      </div>

      <div>
        <div className="flex items-baseline gap-2">
          <span className="h-title text-text-primary">{value}</span>
          {deltaLabel && <span className={`n-label-medium ${DELTA_CLASS[deltaTone]}`}>{deltaLabel}</span>}
        </div>
        <p className="n-label-medium uppercase tracking-wide text-text-secondary">{label}</p>
      </div>

      <div className="mt-auto flex items-center justify-between gap-2">
        <p className="truncate n-label-regular text-text-muted">{caption}</p>
        {interactive && (
          <ChevronRight
            size={14}
            className="shrink-0 text-text-muted transition-transform group-hover:translate-x-0.5"
          />
        )}
      </div>
    </Tag>
  );
};

export default StatVitalCard;
