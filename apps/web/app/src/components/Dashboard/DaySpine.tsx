import React from 'react';
import { CheckCircle2, CircleDashed, GitBranch, PauseCircle } from 'lucide-react';
import type { ApiBlockOutcome, ApiWorkDay } from '@services/api';

/**
 * The work report as a timeline — a rail down the left with a dot per stretch
 * of work, read top to bottom in the order it happened.
 *
 * This replaces reading the report as a ranked list of five merged items, which
 * could not answer "what did this person actually do this week" no matter how
 * long it was. Length here is a consequence of coverage, not a target: a member
 * who worked three days gets three days.
 *
 * Note what is NOT on this surface — money. Cost lives in its own tab, beside
 * the work it bought. The body speaks in tokens and words because that is what
 * measures effort, and a dollar figure next to a person's name is the one thing
 * this product will not print.
 */

const BAND_LABEL: Record<string, string> = {
  morning: 'Morning',
  midday: 'Midday',
  afternoon: 'Afternoon',
};

/**
 * Deliberately coarse. There is no evening or night band — after-hours presence
 * is a hard non-goal, and a clock time beside someone's name is how it would
 * arrive.
 */
const OUTCOME: Record<ApiBlockOutcome, { icon: typeof CheckCircle2; tone: string; label: string }> =
  {
    landed: { icon: CheckCircle2, tone: 'text-success', label: 'landed' },
    progressed: { icon: CircleDashed, tone: 'text-text-secondary', label: 'progressed' },
    stuck: { icon: PauseCircle, tone: 'text-error', label: 'stuck' },
    switched: { icon: GitBranch, tone: 'text-text-muted', label: 'switched' },
  };

const fmtTok = (n: number): string =>
  n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1_000 ? `${Math.round(n / 1_000)}k` : `${n}`;

const dayLabel = (iso: string): string => {
  const d = new Date(`${iso}T12:00:00`);
  return Number.isNaN(d.getTime())
    ? iso
    : d.toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' });
};

export const DaySpine: React.FC<{ days: ApiWorkDay[] }> = ({ days }) => {
  if (!days.length) return null;

  return (
    <div className="flex flex-col gap-8">
      {days.map((day) => (
        <section key={day.date} className="flex flex-col gap-3">
          <header className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            {/* n-h4, the section-heading class every Dashboard card uses —
                the previous class did not exist in the stylesheet, so day
                headings rendered as unweighted body text. */}
            <h3 className="n-h4 text-text-primary">{dayLabel(day.date)}</h3>
            <span className="n-label-regular tabular-nums text-text-dim">
              {/* Omit rather than print "0 tok": day effort comes only from the
                  member's own daily buckets, so an uncovered day is unmeasured,
                  not idle. */}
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
              const Icon = o.icon;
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

                  {b.headline && (
                    <p className="mt-1 n-p3-medium text-text-primary">{b.headline}</p>
                  )}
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
                      effort. Better silent than off by the session's length.
                      Gated on `spanning`, NOT on the number being zero: reports
                      generated before the server stopped writing lifetime
                      totals still carry them, and this is what makes those
                      already-stored reports read correctly without a rerun. */}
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
