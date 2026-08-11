import React, { useEffect, useMemo, useRef, useState } from 'react';

/**
 * A report the server is still generating reads as an empty one, so the card
 * asks again a few times before believing it.
 */
// Backed off, not a flat interval: a nearly-ready report should appear in a
// couple of seconds and only a genuinely slow one should wait.
const REPORT_BACKOFF_MS = [2000, 3000, 5000, 8000, 12000, 15000, 20000, 25000];
import { AlertTriangle, CheckCircle2, CircleDashed, Loader2 } from 'lucide-react';
import { ApiError, ropeteamApi, type ApiWorkItem, type ApiWorkReport } from '@services/api';
import { ShotStrip, type StripShot } from './ShotStrip';
import { DaySpine } from './DaySpine';
import { fmtTokens } from '@data/format';

type ReportState = 'loading' | 'generating' | 'done' | 'empty' | 'error';

interface WorkReportCardProps {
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

const STATUS_META: Record<
  ApiWorkItem['status'],
  { label: string; className: string; Icon: typeof CheckCircle2 }
> = {
  shipped: {
    label: 'shipped',
    className: 'text-success border-success/35 bg-success/10',
    Icon: CheckCircle2,
  },
  in_progress: {
    label: 'in progress',
    className: 'text-accent-amber border-accent-amber/35 bg-accent-amber/10',
    Icon: CircleDashed,
  },
  blocked: {
    label: 'blocked',
    className: 'text-error border-error/35 bg-error/10',
    Icon: AlertTriangle,
  },
};

/** Five dots, filled to the score — an ordinal scale that never reads as a percentage. */
const DotScale: React.FC<{ value: number; tone?: 'default' | 'warn' | 'bad' }> = ({
  value,
  tone = 'default',
}) => {
  const fill =
    tone === 'bad' ? 'bg-error' : tone === 'warn' ? 'bg-accent-amber' : 'bg-text-secondary';
  return (
    <span className="inline-flex gap-[3px]" aria-label={`${value} of 5`}>
      {[1, 2, 3, 4, 5].map((n) => (
        <span
          key={n}
          className={`h-1.5 w-1.5 rounded-full ${n <= value ? fill : 'bg-white/15'}`}
        />
      ))}
    </span>
  );
};


const fmtAge = (iso: string): string => {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return '';
  const hours = Math.max(0, Math.round((Date.now() - t) / 3600000));
  if (hours < 1) return 'just now';
  if (hours < 48) return `${hours}h`;
  return `${Math.round(hours / 24)}d`;
};

/** The viewer's own calendar date — what a click on "Today" is asking about. */
const localDate = (d = new Date()): string => {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

/** One date back, in pure date arithmetic — no timezone may touch this. */
const dayBefore = (dateStr: string): string => {
  const [y, m, d] = dateStr.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d) - 86400000);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${t.getUTCFullYear()}-${p(t.getUTCMonth() + 1)}-${p(t.getUTCDate())}`;
};

/**
 * "Thu 7 Aug" from a YYYY-MM-DD business date. Formatted as UTC on purpose:
 * the string already IS the member's calendar date, and letting the viewer's
 * zone reinterpret it would shift exactly the day this label exists to name.
 */
const fmtBusinessDate = (dateStr?: string): string => {
  const [y, m, d] = (dateStr ?? '').split('-').map(Number);
  if (!y || !m || !d) return '';
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString(undefined, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  });
};

/**
 * One work item: what was done, the receipts, and the rubric beside it.
 *
 * The rationale sits next to the scores by design — a bare "2/5" on someone's
 * work is an accusation, the same number with its reasoning is coaching context.
 */
const ItemRow: React.FC<{
  item: ApiWorkItem;
  memberId: string;
  canAdjust: boolean;
  onOpenSessions?: (ids: string[]) => void;
  shots?: Map<string, StripShot>;
}> = ({ item, memberId, canAdjust, onOpenSessions, shots }) => {
  const status = STATUS_META[item.status];
  // Build screenshots captured during the sessions this item cites — joined at
  // render, so the report stays text and retraction removes the image with
  // its session.
  const itemShots = (shots ? item.evidence.sessionIds.map((id) => shots.get(id)) : [])
    .filter((sh): sh is StripShot => Boolean(sh))
    .sort((a, b) => (b.ts || '').localeCompare(a.ts || ''))
    .slice(0, 2);
  const churning = item.rubric.execution <= 2;
  const [impact, setImpact] = useState(item.rubric.impact);
  const [saved, setSaved] = useState(false);

  /**
   * The model is a good first pass at "how important is this"; the manager is the
   * authority. Corrections persist and feed later scoring, so the rubric learns
   * this org's idea of important rather than a generic one.
   */
  const setImpactScore = (next: number): void => {
    setImpact(next as ApiWorkItem['rubric']['impact']);
    setSaved(false);
    ropeteamApi
      .adjustItem({ memberId, itemTitle: item.title, impact: next })
      .then(() => setSaved(true))
      .catch(() => setImpact(item.rubric.impact));
  };
  return (
    <div className="grid gap-4 border-t border-white/[0.06] py-4 md:grid-cols-[minmax(0,1fr)_260px]">
      <div>
        <div className="flex flex-wrap items-center gap-2">
          {/* The project lives in the group header above, like the app —
              repeating it on every row said nothing the header doesn't. */}
          <span
            className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 n-label-medium ${status.className}`}
          >
            <status.Icon size={11} /> {status.label}
            {item.blocker ? ` · ${fmtAge(item.blocker.since)}` : ''}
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
          {item.evidence.sessionIds.length > 0 && (
            <>
              {item.evidence.sessionIds.length} session
              {item.evidence.sessionIds.length === 1 ? '' : 's'}
              {' · '}
            </>
          )}
          {item.evidence.files > 0 && `${item.evidence.files} files · `}
          {/* Tokens, not dollars. Money moved to its own tab — it crowded out
              the work, and it was the model's invented figure until the server
              started summing it from the cited sessions. */}
          {fmtTokens(item.evidence.tokens ?? 0)} tok
          {onOpenSessions && item.evidence.sessionIds.length > 0 && (
            <>
              {' · '}
              <button
                type="button"
                onClick={() => onOpenSessions(item.evidence.sessionIds)}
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
                    onClick={() => setImpactScore(n)}
                    aria-label={`Set impact to ${n}`}
                    title={`Set impact to ${n}`}
                    className={`h-2.5 w-2.5 rounded-full transition-colors ${
                      n <= impact ? 'bg-text-secondary' : 'bg-white/15 hover:bg-white/30'
                    }`}
                  />
                ))}
              </span>
              {saved && <span className="text-success">saved</span>}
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
        {item.rubric.rationale && (
          <p className="text-text-muted">{item.rubric.rationale}</p>
        )}
      </div>
    </div>
  );
};

/**
 * A member's structured work report — the headline a manager reads first, then
 * the items with their scores and receipts.
 *
 * Never generates: reports are produced on the member's own machine and pushed
 * here, so an absent report means their app hasn't run yet, and saying so is
 * more honest than showing an empty shell.
 */
export const WorkReportCard: React.FC<WorkReportCardProps> = ({
  memberId,
  from,
  windowLabel,
  canAdjust = false,
  onOpenSessions,
  shots,
}) => {
  const [state, setState] = useState<ReportState>('loading');
  const [report, setReport] = useState<ApiWorkReport | null>(null);
  const [errorText, setErrorText] = useState('');
  // Flipped back one day from whatever "Today" resolved to. Offered only on
  // the Today window — the other windows change too slowly to want it.
  const [shownDate, setShownDate] = useState<string | null>(null);
  // A late response from a superseded run must not overwrite the current one.
  const runRef = useRef(0);

  useEffect(() => {
    setShownDate(null);
  }, [memberId, windowLabel]);

  useEffect(() => {
    if (!memberId) return undefined;
    const run = ++runRef.current;
    setState('loading');
    setReport(null);

    // What this run asks about. For Today that is the VIEWER's calendar date
    // (the server maps it to the member's matching day); a flip asks for an
    // explicit earlier date instead.
    const askDate = shownDate ?? (windowLabel === 'Today' ? localDate() : undefined);

    // A miss is not necessarily "there is nothing": the server starts a
    // generation on the way out and expects the next poll to collect it. There
    // was no next poll, so switching member or window landed on a bucket that
    // WAS being built and looked permanently empty. Ask again, then stop.
    let timer: number | null = null;
    const attempt = (tries: number): void => {
    ropeteamApi
      .report({
        memberId,
        ...(from ? { from } : {}),
        window: windowLabel,
        ...(askDate ? { date: askDate } : {}),
      })
      .then((res) => {
        if (runRef.current !== run) return;
        if (!res || (!res.headline && (res.items?.length ?? 0) === 0)) {
          if (tries < REPORT_BACKOFF_MS.length) {
            // Say WHY it is blank: "loading" reads as "there is nothing", and a
            // manager concludes the member did no work — the exact wrong
            // conclusion while it is being written.
            setState('generating');
            timer = window.setTimeout(() => attempt(tries + 1), REPORT_BACKOFF_MS[tries]);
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
        const httpStatus = e instanceof ApiError ? e.status : 0;
        if (httpStatus === 403) {
          setState('error');
          setErrorText('You don’t have access to this member’s report.');
          return;
        }
        setState('empty');
      });
    };
    attempt(0);

    return () => {
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [memberId, from, windowLabel, shownDate]);

  const grouped = useMemo(() => {
    const by = new Map<string, ApiWorkItem[]>();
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
    const churn = items.filter((i) => i.rubric.execution <= 2);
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
              onClick={() =>
                setShownDate(dayBefore(report?.windowDate ?? shownDate ?? localDate()))
              }
              className="n-label-medium text-text-muted transition-colors hover:text-text-primary"
            >
              ‹ back
            </button>
          )}
          {/* The chip names the DAY, not just the word: "Today" in two cities
              is two different dates, and an unlabeled card reads as a bug.
              A flipped-back view is a specific date, never "Today" — and it
              says so from the click, not only once the report has loaded. */}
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
          <Loader2 size={14} className="animate-spin text-primary-light" />{' '}
          {state === 'generating'
            ? 'Writing this report — it takes a minute'
            : 'Loading the report…'}
        </p>
      )}

      {state === 'error' && <p className="n-p3 text-text-secondary">{errorText}</p>}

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

          {/* The spine first — the report is read as a sequence. The grouped item
              list stays below it as the summary view, and is the ONLY thing a
              report stored before the spine existed can render. */}
          {report?.days?.length ? (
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
              {/* One header per project with its rollup — the twin of the
                  app's group head, and the only place the week's effort is
                  totalled by project. */}
              <div className="flex flex-wrap items-baseline gap-2">
                <span className="inline-flex items-center rounded-full border border-white/10 bg-white/[0.04] px-2.5 py-0.5 n-label-medium text-text-secondary">
                  {project}
                </span>
                <span className="n-label-regular text-text-dim">
                  {items.length} item{items.length === 1 ? '' : 's'} ·{' '}
                  {fmtTokens(items.reduce((s, i) => s + (i.evidence.tokens ?? 0), 0))} tok
                </span>
              </div>
              {items.map((item) => (
                <ItemRow
                  key={item.id}
                  item={item}
                  memberId={memberId}
                  canAdjust={canAdjust}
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
