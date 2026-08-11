import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { WorkItem, WorkReport } from '@ropeteam/contracts';
import { fmtTokens } from '@ropeteam/core';
import type { AnalyticsDataSource } from './data-source.js';
import { dayBefore, fmtAge, fmtBusinessDate, localDate } from './format.js';
import { DaySpine } from './DaySpine.js';
import { ShotStrip, type StripShot } from './ShotStrip.js';
import { IconAlertTriangle, IconCheckCircle, IconCircleDashed, IconSpinner } from './icons.js';

/**
 * A member's structured work report — the headline a manager reads first, then
 * the day spine and the items with their scores and receipts.
 *
 * Never generates: reports are produced on the member's own machine and pushed;
 * an absent report means their app hasn't run yet, and saying so is more honest
 * than an empty shell. A miss is polled a few times first — the server starts a
 * generation on the way out and expects the next ask to collect it.
 */

// Backed off, not a flat interval: a nearly-ready report should appear in a
// couple of seconds and only a genuinely slow one should wait.
const REPORT_BACKOFF_MS = [2000, 3000, 5000, 8000, 12000, 15000, 20000, 25000];

type ReportState = 'loading' | 'generating' | 'done' | 'empty' | 'error';

const STATUS_META: Record<
  WorkItem['status'],
  { label: string; cls: string; Icon: React.FC<{ size?: number }> }
> = {
  shipped: { label: 'shipped', cls: 'text-success border-success/35 bg-success/10', Icon: IconCheckCircle },
  in_progress: {
    label: 'in progress',
    cls: 'text-accent-amber border-accent-amber/35 bg-accent-amber/10',
    Icon: IconCircleDashed,
  },
  blocked: { label: 'blocked', cls: 'text-error border-error/35 bg-error/10', Icon: IconAlertTriangle },
};

// Scores arrive from a grader; clamp rather than trust, so a bad value paints
// a scale instead of an empty or overflowing one.
const score = (n: unknown): number => Math.max(0, Math.min(5, Math.round(Number(n) || 0)));

/** Five dots, filled to the score — ordinal, never a percentage. */
const DotScale: React.FC<{ value: number; tone?: 'default' | 'warn' | 'bad' }> = ({
  value,
  tone = 'default',
}) => {
  const n = score(value);
  const fill =
    tone === 'bad' ? 'bg-error' : tone === 'warn' ? 'bg-accent-amber' : 'bg-text-secondary';
  return (
    <span className="inline-flex gap-[3px]" aria-label={`${n} of 5`}>
      {[1, 2, 3, 4, 5].map((i) => (
        <span key={i} className={`h-1.5 w-1.5 rounded-full ${i <= n ? fill : 'bg-white/15'}`} />
      ))}
    </span>
  );
};

/**
 * One work item: what was done, the receipts, and the rubric beside it. The
 * rationale sits next to the scores by design — a bare "2/5" on someone's work
 * is an accusation, the same number with its reasoning is coaching context.
 */
const ItemRow: React.FC<{
  item: WorkItem;
  memberId: string;
  windowFrom?: string;
  canAdjust: boolean;
  dataSource: AnalyticsDataSource;
  onOpenSessions?: (ids: string[]) => void;
  shots?: Map<string, StripShot>;
}> = ({ item, memberId, windowFrom, canAdjust, dataSource, onOpenSessions, shots }) => {
  const status = STATUS_META[item.status] ?? STATUS_META.in_progress;
  const sessionIds = item.evidence?.sessionIds ?? [];
  // Build screenshots captured during the sessions this item cites — joined at
  // render, so the report stays text and retraction removes the image with its
  // session.
  const itemShots = (shots ? sessionIds.map((id) => shots.get(id)) : [])
    .filter((sh): sh is StripShot => Boolean(sh))
    .sort((a, b) => (b.ts || '').localeCompare(a.ts || ''))
    .slice(0, 2);
  const churning = score(item.rubric?.execution) > 0 && score(item.rubric?.execution) <= 2;
  const [impact, setImpact] = useState(score(item.rubric?.impact));
  const [saveState, setSaveState] = useState<'' | 'saving' | 'saved' | 'failed'>('');

  // Keep in step when a new report arrives for the same item.
  useEffect(() => {
    setImpact(score(item.rubric?.impact));
    setSaveState('');
  }, [item.rubric?.impact]);

  /**
   * The grader is a good first pass at "how important is this"; the manager is
   * the authority. Corrections persist and feed later scoring. A rejected write
   * puts the dots back rather than leaving a score nothing recorded.
   */
  const pickImpact = (next: number): void => {
    const previous = impact;
    setImpact(next);
    setSaveState('saving');
    dataSource
      .adjustItem({ memberId, itemTitle: item.title, windowFrom, impact: next })
      .then(() => setSaveState('saved'))
      .catch(() => {
        setImpact(previous);
        setSaveState('failed');
      });
  };

  return (
    <div className="grid gap-4 border-t border-white/[0.06] py-4 md:grid-cols-[minmax(0,1fr)_260px]">
      <div>
        <div className="flex flex-wrap items-center gap-2">
          {/* The project lives in the group header above — repeating it on
              every row said nothing the header doesn't. */}
          <span
            className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 n-label-medium ${status.cls}`}
          >
            <status.Icon size={11} /> {status.label}
            {item.blocker?.since ? ` · ${fmtAge(item.blocker.since)}` : ''}
          </span>
        </div>
        <h4 className="n-p3-medium mt-2 text-text-primary">{item.title}</h4>
        {item.bullets.length > 0 && (
          <ul className="mt-1.5 list-disc space-y-1 pl-4 n-p3 text-text-secondary">
            {item.bullets.map((b, i) => (
              <li key={i}>{b}</li>
            ))}
          </ul>
        )}
        {item.blocker && (
          <p className="mt-2 rounded-lg border border-error/25 bg-error/[0.07] px-3 py-2 n-label-regular text-text-secondary">
            <span className="text-error">Blocked:</span> {item.blocker.text}
            {item.blocker.suggestedAction ? ` — ${item.blocker.suggestedAction}` : ''}
          </p>
        )}
        <ShotStrip shots={itemShots} />
        <p className="mt-2 n-label-regular text-text-dim">
          {sessionIds.length > 0 && (
            <>
              {sessionIds.length} session{sessionIds.length === 1 ? '' : 's'}
              {' · '}
            </>
          )}
          {item.evidence.files > 0 && `${item.evidence.files} files · `}
          {/* Tokens, not dollars. Money lives in its own tab. */}
          {fmtTokens(item.evidence.tokens ?? 0)} tok
          {onOpenSessions && sessionIds.length > 0 && (
            <>
              {' · '}
              <button
                type="button"
                onClick={() => onOpenSessions(sessionIds)}
                className="text-primary-light transition-colors hover:text-text-primary"
              >
                view sessions →
              </button>
            </>
          )}
        </p>
      </div>

      <div className="flex flex-col gap-1.5 n-label-regular text-text-dim">
        <div className="grid grid-cols-[68px_auto] items-center gap-2">
          <span>Complexity</span>
          <DotScale value={item.rubric.complexity} />
        </div>
        <div className="grid grid-cols-[68px_auto] items-center gap-2">
          <span>Impact</span>
          {canAdjust ? (
            <span className="inline-flex items-center gap-1.5">
              <span className="inline-flex gap-[3px]" role="group" aria-label="Set impact">
                {[1, 2, 3, 4, 5].map((n) => (
                  <button
                    key={n}
                    type="button"
                    disabled={saveState === 'saving'}
                    onClick={() => pickImpact(n)}
                    aria-label={`Set impact to ${n}`}
                    title={`Set impact to ${n}`}
                    className={`h-2.5 w-2.5 rounded-full transition-colors ${
                      n <= impact ? 'bg-text-secondary' : 'bg-white/15 hover:bg-white/30'
                    }`}
                  />
                ))}
              </span>
              {saveState === 'saved' && <span className="text-success">saved</span>}
              {saveState === 'failed' && <span className="text-error">not saved</span>}
            </span>
          ) : (
            <DotScale value={impact} />
          )}
        </div>
        <div className="grid grid-cols-[68px_auto] items-center gap-2">
          <span>Execution</span>
          <DotScale value={item.rubric.execution} tone={churning ? 'warn' : 'default'} />
        </div>
        <p className={`mt-0.5 ${churning ? 'text-accent-amber' : 'text-text-muted'}`}>
          {item.rubric.executionLabel}
        </p>
        {item.rubric.rationale && <p className="text-text-muted">{item.rubric.rationale}</p>}
      </div>
    </div>
  );
};

export interface WorkReportCardProps {
  dataSource: AnalyticsDataSource;
  memberId: string;
  /** Window start, floored by the caller so the cache key is stable within a day. */
  from?: string;
  windowLabel: string;
  /** Whether the viewer may correct a score — managers and admins only. */
  canAdjust?: boolean;
  /** Opens the sessions behind an item — the receipts. */
  onOpenSessions?: (sessionIds: string[]) => void;
  /** Latest build screenshot per synced session — items join on their evidence. */
  shots?: Map<string, StripShot>;
}

export const WorkReportCard: React.FC<WorkReportCardProps> = ({
  dataSource,
  memberId,
  from,
  windowLabel,
  canAdjust = false,
  onOpenSessions,
  shots,
}) => {
  const [state, setState] = useState<ReportState>('loading');
  const [report, setReport] = useState<WorkReport | null>(null);
  const [errorText, setErrorText] = useState('');
  const [nonce, setNonce] = useState(0);
  // Flipped back one day from whatever "Today" resolved to. Offered only on
  // the Today window — the other windows change too slowly to want it.
  const [shownDate, setShownDate] = useState<string | null>(null);
  // A late response from a superseded run must not overwrite the current one.
  const runRef = useRef(0);

  useEffect(() => {
    setShownDate(null);
  }, [memberId, windowLabel]);

  useEffect(() => {
    if (!memberId) {
      setReport(null);
      setState('empty');
      return undefined;
    }
    const run = ++runRef.current;
    setState('loading');
    setReport(null);

    // What this run asks about. For Today that is the VIEWER's calendar date
    // (the server maps it to the member's matching day); a flip asks for an
    // explicit earlier date instead.
    const askDate = shownDate ?? (windowLabel === 'Today' ? localDate() : undefined);

    let timer: ReturnType<typeof setTimeout> | null = null;
    const attempt = (tries: number): void => {
      dataSource
        .getReport({
          memberId,
          ...(from ? { from } : {}),
          window: windowLabel,
          ...(askDate ? { date: askDate } : {}),
        })
        .then((res) => {
          if (runRef.current !== run) return;
          if (!res || (!res.headline && (res.items?.length ?? 0) === 0)) {
            if (tries < REPORT_BACKOFF_MS.length) {
              // Say WHY it is blank: "loading" reads as "there is nothing",
              // and a manager concludes the member did no work — the exact
              // wrong conclusion while it is being written.
              setState('generating');
              timer = setTimeout(() => attempt(tries + 1), REPORT_BACKOFF_MS[tries]);
            } else {
              setState('empty');
            }
            return;
          }
          setReport(res);
          setState('done');
        })
        .catch((e: unknown) => {
          if (runRef.current !== run) return;
          setErrorText(
            e instanceof Error && e.message ? e.message : 'Couldn’t load this report right now.',
          );
          setState('error');
        });
    };
    attempt(0);

    return () => {
      if (timer !== null) clearTimeout(timer);
    };
  }, [dataSource, memberId, from, windowLabel, shownDate, nonce]);

  const grouped = useMemo(() => {
    const by = new Map<string, WorkItem[]>();
    for (const i of report?.items ?? []) {
      by.set(i.project, [...(by.get(i.project) ?? []), i]);
    }
    // Busiest project first — that is where the week actually went.
    return [...by.entries()].sort((a, b) => b[1].length - a[1].length);
  }, [report]);

  const tiles = useMemo(() => {
    const items = report?.items ?? [];
    const shipped = items.filter((i) => i.status === 'shipped');
    const blocked = items.filter((i) => i.status === 'blocked');
    const tokens = items.reduce((s, i) => s + (i.evidence.tokens ?? 0), 0);
    const churn = items.filter((i) => {
      const e = score(i.rubric?.execution);
      return e > 0 && e <= 2;
    });
    return { shipped, blocked, tokens, churn, total: items.length };
  }, [report]);

  return (
    <section className="glass flex flex-col gap-4 rounded-2xl p-5 md:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="eyebrow">Work report</p>
        <span className="inline-flex items-center gap-2">
          {windowLabel === 'Today' && (
            <button
              type="button"
              title="The day before"
              onClick={() => setShownDate(dayBefore(report?.windowDate ?? shownDate ?? localDate()))}
              className="n-label-medium text-text-muted transition-colors hover:text-text-primary"
            >
              ‹ back
            </button>
          )}
          {/* The chip names the DAY, not just the word: "Today" in two cities
              is two different dates, and an unlabeled card reads as a bug. */}
          <span className="n-label-medium text-text-muted">
            {((): string => {
              const day = fmtBusinessDate(report?.windowDate ?? shownDate ?? undefined);
              if (report?.latest) return day ? `Latest · ${day}` : 'Latest';
              if (shownDate) return day || windowLabel;
              return day ? `${windowLabel} · ${day}` : windowLabel;
            })()}
          </span>
          {shownDate && (
            <button
              type="button"
              onClick={() => setShownDate(null)}
              className="n-label-medium text-text-muted transition-colors hover:text-text-primary"
            >
              today ›
            </button>
          )}
        </span>
      </div>

      {(state === 'loading' || state === 'generating') && (
        <p className="flex items-center gap-2 n-p3 text-text-secondary" role="status">
          <IconSpinner size={14} className="text-primary-light" />{' '}
          {state === 'generating'
            ? 'Writing this report — it takes a minute'
            : 'Loading the report…'}
        </p>
      )}

      {state === 'error' && (
        <p className="n-p3 text-text-secondary">
          {errorText}{' '}
          <button
            type="button"
            className="n-label-medium text-primary-light transition-colors hover:text-text-primary"
            onClick={() => setNonce((n) => n + 1)}
          >
            Try again
          </button>
        </p>
      )}

      {state === 'empty' && (
        <p className="n-p3 text-text-secondary">
          No report for this timeframe yet — one appears once there’s work in this window.
        </p>
      )}

      {state === 'done' && report && (
        <>
          {report.latest && (
            <p className="n-p3 text-text-muted">
              Today’s report isn’t written yet — this is their most recent day.
            </p>
          )}
          {report.headline && (
            <p className="n-p2 whitespace-pre-line text-text-primary">{report.headline}</p>
          )}

          <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4">
            <div className="rounded-xl border border-white/10 bg-white/[0.03] px-4 py-3">
              <p className="n-h4 text-text-primary">
                {tiles.shipped.length}
                <span className="n-p3 text-text-muted"> / {tiles.total} items</span>
              </p>
              <p className="n-label-regular mt-0.5 text-text-dim">shipped</p>
            </div>
            <div className="rounded-xl border border-white/10 bg-white/[0.03] px-4 py-3">
              <p className={`n-h4 ${tiles.blocked.length ? 'text-error' : 'text-text-primary'}`}>
                {tiles.blocked.length}
              </p>
              <p className="n-label-regular mt-0.5 text-text-dim">
                {tiles.blocked.length ? 'needs you' : 'blockers'}
              </p>
            </div>
            <div className="rounded-xl border border-white/10 bg-white/[0.03] px-4 py-3">
              <p className="n-h4 text-text-primary">{fmtTokens(tiles.tokens)}</p>
              <p className="n-label-regular mt-0.5 text-text-dim">tokens on this work</p>
            </div>
            <div className="rounded-xl border border-white/10 bg-white/[0.03] px-4 py-3">
              <p className={`n-h4 ${tiles.churn.length ? 'text-accent-amber' : 'text-text-primary'}`}>
                {tiles.churn.length}
              </p>
              <p className="n-label-regular mt-0.5 text-text-dim">
                {tiles.churn.length ? 'worth a look' : 'churning'}
              </p>
            </div>
          </div>

          {/* The spine first — the report is read as a sequence. The grouped
              item list stays below it as the summary view, and is the ONLY
              thing a report stored before the spine existed can render. */}
          {report.days?.length ? (
            <>
              <DaySpine days={report.days} />
              <div className="mt-2 border-t border-white/10 pt-4">
                <h3 className="n-label-medium uppercase tracking-wide text-text-muted">
                  What it added up to
                </h3>
              </div>
            </>
          ) : null}

          {grouped.map(([project, items]) => (
            <div key={project}>
              {/* One header per project with its rollup — the only place the
                  window's effort is totalled by project. */}
              <div className="flex flex-wrap items-baseline gap-2">
                <span className="inline-flex items-center rounded-full border border-white/10 bg-white/[0.04] px-2.5 py-0.5 n-label-medium text-text-secondary">
                  {project}
                </span>
                <span className="n-label-regular text-text-dim">
                  {items.length} item{items.length === 1 ? '' : 's'} ·{' '}
                  {fmtTokens(items.reduce((s, i) => s + (i.evidence.tokens ?? 0), 0))} tok
                </span>
              </div>
              {items.map((item, i) => (
                <ItemRow
                  key={item.id || project + i}
                  item={item}
                  memberId={memberId}
                  windowFrom={from}
                  canAdjust={canAdjust}
                  dataSource={dataSource}
                  onOpenSessions={onOpenSessions}
                  shots={shots}
                />
              ))}
            </div>
          ))}

          <p className="n-label-regular text-text-dim">
            As of {fmtAge(report.createdAt)} ago · scores describe the work, never the person
          </p>
        </>
      )}
    </section>
  );
};

export default WorkReportCard;
