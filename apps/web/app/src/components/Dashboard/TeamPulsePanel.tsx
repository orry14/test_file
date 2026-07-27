import React from 'react';
import { MetricBar } from './MetricBar';
import { ScoreSparkline } from './ScoreSparkline';

export interface PulseMetric {
  label: string;
  value: number; // 0-100
  color: string;
}

interface TeamPulsePanelProps {
  score: number; // 0-100
  scoreDelta: number; // vs N days ago
  metrics: PulseMetric[];
  trend: number[];
  trendDates: string[];
  dayRange: number;
}

const RADIUS = 52;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

/** Reads a theme CSS var at runtime — ScoreSparkline's `color` prop feeds
 *  `withAlpha()`, which parses the hex directly, so it needs a resolved value. */
const cssVar = (name: string, fallback: string): string =>
  (typeof document !== 'undefined'
    ? getComputedStyle(document.documentElement).getPropertyValue(name).trim()
    : '') || fallback;

const statusFor = (score: number): { label: string; color: string; bg: string; border: string } => {
  if (score >= 80) return { label: 'On track', color: 'var(--color-success)', bg: 'var(--color-success-bg)', border: 'var(--color-success-border)' };
  if (score >= 60) return { label: 'Holding steady', color: 'var(--accent, #4E6BFF)', bg: 'color-mix(in oklab, var(--accent, #4E6BFF) 12%, transparent)', border: 'color-mix(in oklab, var(--accent, #4E6BFF) 30%, transparent)' };
  if (score >= 40) return { label: 'Needs a look', color: 'var(--color-accent-amber)', bg: 'var(--color-accent-amber-bg)', border: 'var(--color-accent-amber-border)' };
  return { label: 'At risk', color: 'var(--color-error)', bg: 'var(--color-error-bg)', border: 'var(--color-error-border)' };
};

/** Hero "vitals" panel — composite score ring, sub-metric bars, and a trend sparkline. */
export const TeamPulsePanel: React.FC<TeamPulsePanelProps> = ({
  score,
  scoreDelta,
  metrics,
  trend,
  trendDates,
  dayRange,
}) => {
  const status = statusFor(score);
  const offset = CIRCUMFERENCE * (1 - Math.max(0, Math.min(100, score)) / 100);
  const deltaSign = scoreDelta > 0 ? '+' : '';

  return (
    <div className="flex h-full flex-col gap-6 rounded-2xl border border-white/10 bg-white/5 p-5 md:p-6">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="eyebrow">Team pulse</p>
          <h2 className="h-title text-text-primary">Team pulse.</h2>
        </div>
        <span
          className="inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1.5 n-label-medium"
          style={{ backgroundColor: status.bg, borderColor: status.border, color: status.color }}
        >
          <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: status.color }} aria-hidden />
          {status.label}
        </span>
      </div>

      <div className="flex flex-col items-center gap-6 sm:flex-row">
        {/* Score ring */}
        <div className="relative h-32 w-32 shrink-0 rounded-full mentor-connecting-glow">
          <svg viewBox="0 0 120 120" className="h-full w-full -rotate-90">
            <defs>
              <linearGradient id="pulseRingGradient" x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stopColor="var(--accent, #4E6BFF)" />
                <stop offset="100%" stopColor="#7B8BE8" />
              </linearGradient>
            </defs>
            <circle cx="60" cy="60" r={RADIUS} fill="none" stroke="var(--color-progress-track)" strokeWidth="10" />
            <circle
              cx="60"
              cy="60"
              r={RADIUS}
              fill="none"
              stroke="url(#pulseRingGradient)"
              strokeWidth="10"
              strokeLinecap="round"
              strokeDasharray={CIRCUMFERENCE}
              strokeDashoffset={offset}
            />
          </svg>
          <div className="absolute inset-0 flex flex-col items-center justify-center">
            <span className="h-title text-text-primary">{score}</span>
            <span className="n-label-regular text-text-muted">/100</span>
            <span className={`n-label-regular ${scoreDelta >= 0 ? 'text-success' : 'text-error'}`}>
              {deltaSign}
              {scoreDelta} · {dayRange}d
            </span>
          </div>
        </div>

        {/* Sub-metrics */}
        <div className="flex w-full flex-1 flex-col gap-2.5">
          {metrics.map((m) => (
            <MetricBar key={m.label} label={m.label} value={m.value} color={m.color} />
          ))}
        </div>
      </div>

      {/* Trend */}
      <div className="mt-auto">
        <p className="mb-1 n-label-regular text-text-muted">{dayRange}-day trend</p>
        <ScoreSparkline values={trend} dates={trendDates} color={cssVar('--accent', '#4E6BFF')} height={50} />
      </div>
    </div>
  );
};

export default TeamPulsePanel;
