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
  landed: { Icon: IconCheckCircle, tone: 'is-landed', label: 'landed' },
  progressed: { Icon: IconCircleDashed, tone: 'is-progressed', label: 'progressed' },
  stuck: { Icon: IconPauseCircle, tone: 'is-stuck', label: 'stuck' },
  switched: { Icon: IconGitBranch, tone: 'is-switched', label: 'switched' },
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
    <div className="rt-ana-ds">
      {days.map((day) => (
        <section key={day.date} className="rt-ana-ds-day">
          <header className="rt-ana-ds-head">
            <h3 className="rt-ana-h4 rt-ana-tp">{dayLabel(day.date)}</h3>
            <span className="rt-ana-lab-rg rt-ana-num rt-ana-td">
              {/* Omit rather than print "0 tok": an uncovered day is
                  unmeasured, not idle. */}
              {day.effort.tokens ? `${fmtTok(day.effort.tokens)} tok` : ''}
              {day.effort.tokens && day.effort.words
                ? ` · ${day.effort.words.toLocaleString()} words typed`
                : ''}
            </span>
          </header>
          {day.summary && <p className="rt-ana-p3 rt-ana-ts">{day.summary}</p>}

          {/* The rail: one dot per stretch of work, joined by a hairline. */}
          <ol className="rt-ana-ds-rail">
            {day.blocks.map((b) => {
              const o = OUTCOME[b.outcome] ?? OUTCOME.progressed;
              const Icon = o.Icon;
              return (
                <li key={b.id} className="rt-ana-ds-block">
                  <span className="rt-ana-ds-dot" aria-hidden>
                    <span className="rt-ana-ds-dot-core" />
                  </span>

                  <div className="rt-ana-ds-meta">
                    <span className="rt-ana-lab-md rt-ana-up rt-ana-tm">
                      {BAND_LABEL[b.band] ?? b.band}
                    </span>
                    <span className="rt-ana-ds-proj rt-ana-lab-rg rt-ana-ts">{b.project}</span>
                    {b.spanning && (
                      <span className="rt-ana-lab-rg rt-ana-td">
                        continued{b.since ? ` since ${dayLabel(b.since)}` : ''}
                      </span>
                    )}
                    <span className={`rt-ana-ds-outcome rt-ana-lab-rg ${o.tone}`}>
                      <Icon size={13} /> {o.label}
                    </span>
                  </div>

                  {b.headline && <p className="rt-ana-ds-headline rt-ana-p3m rt-ana-tp">{b.headline}</p>}
                  {b.detail && <p className="rt-ana-ds-detail rt-ana-p3 rt-ana-ts">{b.detail}</p>}
                  {b.bullets.length > 0 && (
                    <ul className="rt-ana-ds-bullets">
                      {b.bullets.map((line, i) => (
                        <li key={i} className="rt-ana-ds-bullet rt-ana-p3 rt-ana-ts">
                          <span className="rt-ana-td">·</span>
                          <span className="rt-ana-ds-bullet-text">{line}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                  {b.outcomeReason && (
                    <p className="rt-ana-ds-reason rt-ana-lab-rg rt-ana-tm">{b.outcomeReason}</p>
                  )}
                  {/* A continued block reports no figure — its session total
                      covers months, and printing it here reads as this day's
                      effort. Gated on `spanning`, NOT on the number being zero:
                      reports stored before the server stopped writing lifetime
                      totals still carry them. */}
                  {!b.spanning && b.effort.tokens > 0 && (
                    <p className="rt-ana-ds-tok rt-ana-lab-rg rt-ana-num rt-ana-td">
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
