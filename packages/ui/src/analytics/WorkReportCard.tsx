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
  shipped: { label: 'shipped', cls: 'is-shipped', Icon: IconCheckCircle },
  in_progress: { label: 'in progress', cls: 'is-progress', Icon: IconCircleDashed },
  blocked: { label: 'blocked', cls: 'is-blocked', Icon: IconAlertTriangle },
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
  return (
    <span
      className={`rt-ana-dots${tone === 'warn' ? ' is-warn' : tone === 'bad' ? ' is-bad' : ''}`}
      aria-label={`${n} of 5`}
    >
      {[1, 2, 3, 4, 5].map((i) => (
        <span key={i} className={`rt-ana-dotm${i <= n ? ' on' : ''}`} />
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
    <div className="rt-ana-item">
      <div className="rt-ana-item-main">
        <div className="rt-ana-chips">
          {/* The project lives in the group header above — repeating it on
              every row said nothing the header doesn't. */}
          <span className={`rt-ana-status-chip rt-ana-lab-md ${status.cls}`}>
            <status.Icon size={11} /> {status.label}
            {item.blocker?.since ? ` · ${fmtAge(item.blocker.since)}` : ''}
          </span>
        </div>
        <h4 className="rt-ana-item-title rt-ana-p3m rt-ana-tp">{item.title}</h4>
        {item.bullets.length > 0 && (
          <ul className="rt-ana-bullets rt-ana-p3 rt-ana-ts">
            {item.bullets.map((b, i) => (
              <li key={i}>{b}</li>
            ))}
          </ul>
        )}
        {item.blocker && (
          <p className="rt-ana-blocker rt-ana-lab-rg rt-ana-ts">
            <span className="rt-ana-blocker-tag">Blocked:</span> {item.blocker.text}
            {item.blocker.suggestedAction ? ` — ${item.blocker.suggestedAction}` : ''}
          </p>
        )}
        <ShotStrip shots={itemShots} />
        <p className="rt-ana-receipts rt-ana-lab-rg rt-ana-td">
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
                className="rt-ana-link"
              >
                view sessions →
              </button>
            </>
          )}
        </p>
      </div>

      <div className="rt-ana-rubric rt-ana-lab-rg rt-ana-td">
        <div className="rt-ana-rubric-row">
          <span>Complexity</span>
          <DotScale value={item.rubric.complexity} />
        </div>
        <div className="rt-ana-rubric-row">
          <span>Impact</span>
          {canAdjust ? (
            <span className="rt-ana-impact">
              <span className="rt-ana-dots" role="group" aria-label="Set impact">
                {[1, 2, 3, 4, 5].map((n) => (
                  <button
                    key={n}
                    type="button"
                    disabled={saveState === 'saving'}
                    onClick={() => pickImpact(n)}
                    aria-label={`Set impact to ${n}`}
                    title={`Set impact to ${n}`}
                    className={`rt-ana-dotbtn${n <= impact ? ' on' : ''}`}
                  />
                ))}
              </span>
              {saveState === 'saved' && <span className="rt-ana-saved">saved</span>}
              {saveState === 'failed' && <span className="rt-ana-savefail">not saved</span>}
            </span>
          ) : (
            <DotScale value={impact} />
          )}
        </div>
        <div className="rt-ana-rubric-row">
          <span>Execution</span>
          <DotScale value={item.rubric.execution} tone={churning ? 'warn' : 'default'} />
        </div>
        <p className={`rt-ana-exec ${churning ? 'is-warn' : 'rt-ana-tm'}`}>
          {item.rubric.executionLabel}
        </p>
        {item.rubric.rationale && <p className="rt-ana-tm">{item.rubric.rationale}</p>}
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
    <section className="rt-ana-card rt-ana-glass rt-ana-report">
      <div className="rt-ana-card-head">
        <p className="rt-ana-eyebrow">Work report</p>
        <span className="rt-ana-wr-ctl">
          {windowLabel === 'Today' && (
            <button
              type="button"
              title="The day before"
              onClick={() => setShownDate(dayBefore(report?.windowDate ?? shownDate ?? localDate()))}
              className="rt-ana-linkbtn rt-ana-lab-md"
            >
              ‹ back
            </button>
          )}
          {/* The chip names the DAY, not just the word: "Today" in two cities
              is two different dates, and an unlabeled card reads as a bug. */}
          <span className="rt-ana-lab-md rt-ana-tm">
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
              className="rt-ana-linkbtn rt-ana-lab-md"
            >
              today ›
            </button>
          )}
        </span>
      </div>

      {(state === 'loading' || state === 'generating') && (
        <p className="rt-ana-statusline rt-ana-p3 rt-ana-ts" role="status">
          <IconSpinner size={14} className="rt-ana-primary" />{' '}
          {state === 'generating'
            ? 'Writing this report — it takes a minute'
            : 'Loading the report…'}
        </p>
      )}

      {state === 'error' && (
        <p className="rt-ana-p3 rt-ana-ts">
          {errorText}{' '}
          <button
            type="button"
            className="rt-ana-link rt-ana-lab-md"
            onClick={() => setNonce((n) => n + 1)}
          >
            Try again
          </button>
        </p>
      )}

      {state === 'empty' && (
        <p className="rt-ana-p3 rt-ana-ts">
          No report for this timeframe yet — one appears once there’s work in this window.
        </p>
      )}

      {state === 'done' && report && (
        <>
          {report.latest && (
            <p className="rt-ana-p3 rt-ana-tm">
              Today’s report isn’t written yet — this is their most recent day.
            </p>
          )}
          {report.headline && <p className="rt-ana-p2 rt-ana-pre rt-ana-tp">{report.headline}</p>}

          <div className="rt-ana-wr-tiles">
            <div className="rt-ana-wr-tile">
              <p className="rt-ana-h4 rt-ana-tp">
                {tiles.shipped.length}
                <span className="rt-ana-p3 rt-ana-tm"> / {tiles.total} items</span>
              </p>
              <p className="rt-ana-wr-tile-k rt-ana-lab-rg rt-ana-td">shipped</p>
            </div>
            <div className="rt-ana-wr-tile">
              <p className={`rt-ana-h4 ${tiles.blocked.length ? 'is-bad' : 'rt-ana-tp'}`}>
                {tiles.blocked.length}
              </p>
              <p className="rt-ana-wr-tile-k rt-ana-lab-rg rt-ana-td">
                {tiles.blocked.length ? 'needs you' : 'blockers'}
              </p>
            </div>
            <div className="rt-ana-wr-tile">
              <p className="rt-ana-h4 rt-ana-tp">{fmtTokens(tiles.tokens)}</p>
              <p className="rt-ana-wr-tile-k rt-ana-lab-rg rt-ana-td">tokens on this work</p>
            </div>
            <div className="rt-ana-wr-tile">
              <p className={`rt-ana-h4 ${tiles.churn.length ? 'is-warn' : 'rt-ana-tp'}`}>
                {tiles.churn.length}
              </p>
              <p className="rt-ana-wr-tile-k rt-ana-lab-rg rt-ana-td">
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
              <div className="rt-ana-spine-div">
                <h3 className="rt-ana-lab-md rt-ana-up rt-ana-tm">What it added up to</h3>
              </div>
            </>
          ) : null}

          {grouped.map(([project, items]) => (
            <div key={project}>
              {/* One header per project with its rollup — the only place the
                  window's effort is totalled by project. */}
              <div className="rt-ana-group-head">
                <span className="rt-ana-group-chip">{project}</span>
                <span className="rt-ana-lab-rg rt-ana-td">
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

          <p className="rt-ana-lab-rg rt-ana-td">
            As of {fmtAge(report.createdAt)} ago · scores describe the work, never the person
          </p>
        </>
      )}
    </section>
  );
};

export default WorkReportCard;
