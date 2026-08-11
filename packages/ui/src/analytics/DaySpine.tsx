import React from 'react';
import type { BlockOutcome, WorkDay } from '@ropeteam/contracts';
import { IconCheckCircle, IconCircleDashed, IconGitBranch, IconPauseCircle } from './icons.js';

/**
 * The work report as a timeline — a rail down the left with a dot per stretch
 * of work, read top to bottom in the order it happened.
 *
 * Note what is NOT on this surface — money. Cost lives in its own tab, beside
 * the work it bought. The body speaks in tokens and words because that is what
 * measures effort.
 */

const BAND_LABEL: Record<string, string> = {
  morning: 'Morning',
  midday: 'Midday',
  afternoon: 'Afternoon',
};

const OUTCOME: Record<
  BlockOutcome,
  { Icon: React.FC<{ size?: number }>; tone: string; label: string }
> = {
  landed: { Icon: IconCheckCircle, tone: 'text-success', label: 'landed' },
  progressed: { Icon: IconCircleDashed, tone: 'text-text-secondary', label: 'progressed' },
  stuck: { Icon: IconPauseCircle, tone: 'text-error', label: 'stuck' },
  switched: { Icon: IconGitBranch, tone: 'text-text-muted', label: 'switched' },
};

const fmtTok = (n: number): string =>
  n >= 1_000_000
    ? `${(n / 1_000_000).toFixed(1)}M`
    : n >= 1_000
      ? `${Math.round(n / 1_000)}k`
      : `${n}`;

const dayLabel = (iso: string): string => {
  const d = new Date(`${iso}T12:00:00`);
  return Number.isNaN(d.getTime())
    ? iso
    : d.toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' });
};

export const DaySpine: React.FC<{ days: WorkDay[] }> = ({ days }) => {
  if (!days.length) return null;

  return (
    <div className="flex flex-col gap-8">
      {days.map((day) => (
        <section key={day.date} className="flex flex-col gap-3">
          <header className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <h3 className="n-h4 text-text-primary">{dayLabel(day.date)}</h3>
            <span className="n-label-regular tabular-nums text-text-dim">
              {/* Omit rather than print "0 tok": an uncovered day is
                  unmeasured, not idle. */}
              {day.effort.tokens ? `${fmtTok(day.effort.tokens)} tok` : ''}
              {day.effort.tokens && day.effort.words
                ? ` · ${day.effort.words.toLocaleString()} words typed`
                : ''}
            </span>
          </header>
          {day.summary && <p className="n-p3 text-text-secondary">{day.summary}</p>}

          {/* The rail: one dot per stretch of work, joined by a hairline. */}
          <ol className="relative flex flex-col gap-5 border-l border-white/10 pl-5">
            {day.blocks.map((b) => {
              const o = OUTCOME[b.outcome] ?? OUTCOME.progressed;
              const Icon = o.Icon;
              return (
                <li key={b.id} className="relative">
                  <span
                    className="absolute -left-[26px] top-1 grid h-3 w-3 place-items-center rounded-full border border-white/20 bg-card-elevated"
                    aria-hidden
                  >
                    <span className="h-1.5 w-1.5 rounded-full bg-primary" />
                  </span>

                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="n-label-medium uppercase tracking-wide text-text-muted">
                      {BAND_LABEL[b.band] ?? b.band}
                    </span>
                    <span className="rounded-full border border-white/10 bg-white/5 px-2 py-0.5 n-label-regular text-text-secondary">
                      {b.project}
                    </span>
                    {b.spanning && (
                      <span className="n-label-regular text-text-dim">
                        continued{b.since ? ` since ${dayLabel(b.since)}` : ''}
                      </span>
                    )}
                    <span className={`ml-auto inline-flex items-center gap-1 n-label-regular ${o.tone}`}>
                      <Icon size={13} /> {o.label}
                    </span>
                  </div>

                  {b.headline && <p className="mt-1 n-p3-medium text-text-primary">{b.headline}</p>}
                  {b.detail && <p className="mt-1 n-p3 text-text-secondary">{b.detail}</p>}
                  {b.bullets.length > 0 && (
                    <ul className="mt-1.5 flex flex-col gap-1">
                      {b.bullets.map((line, i) => (
                        <li key={i} className="flex gap-2 n-p3 text-text-secondary">
                          <span className="text-text-dim">·</span>
                          <span className="min-w-0">{line}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                  {b.outcomeReason && (
                    <p className="mt-1.5 n-label-regular text-text-muted">{b.outcomeReason}</p>
                  )}
                  {/* A continued block reports no figure — its session total
                      covers months, and printing it here reads as this day's
                      effort. Gated on `spanning`, NOT on the number being zero:
                      reports stored before the server stopped writing lifetime
                      totals still carry them. */}
                  {!b.spanning && b.effort.tokens > 0 && (
                    <p className="mt-1 n-label-regular tabular-nums text-text-dim">
                      {fmtTok(b.effort.tokens)} tok
                    </p>
                  )}
                </li>
              );
            })}
          </ol>
        </section>
      ))}
    </div>
  );
};

export default DaySpine;
