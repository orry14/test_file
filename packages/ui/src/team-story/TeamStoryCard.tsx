import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { TeamDigestItem, TeamInsight, TeamNeed } from '@ropeteam/contracts';
import { fmtTokens } from '@ropeteam/core';
import {
  AlertTriangleIcon,
  CheckCircleIcon,
  CheckIcon,
  ClipboardIcon,
  GraduationCapIcon,
  LoaderIcon,
  PartyPopperIcon,
  SproutIcon,
  UsersIcon,
} from './icons.js';
import type { TeamStoryDataSource, TeamStoryDigest } from './types.js';

/**
 * The team digest — the manager's read-this-first surface, shared by the web
 * dashboard and the desktop app. Every item on it was re-scored in one pass by
 * a single grader, because member reports come from different machines with no
 * shared calibration. The insights queue is deliberately first: a ranked list
 * of what to act on beats any chart, and the charts below only exist to
 * explain the list. Each app injects a TeamStoryDataSource (HTTP or IPC).
 */

type DigestState = 'loading' | 'done' | 'empty';
type CopyState = 'idle' | 'busy' | 'copied' | 'empty';

const COPY_LABEL: Record<CopyState, string> = {
  idle: 'Copy one-pager',
  busy: 'Copying…',
  copied: 'Copied',
  empty: 'Nothing to copy yet',
};

const fmtUsd = (n: number): string =>
  `$${n >= 1000 ? n.toLocaleString('en-US', { maximumFractionDigits: 0 }) : n.toFixed(2)}`;

const fmtTok = (n: number): string => `${fmtTokens(n)} tok`;

// Hours while the number still means something to a human, days after that —
// past two days nobody counts in hours.
const fmtAgeHours = (h: number): string => {
  if (h < 1) return 'just now';
  if (h < 48) return `${Math.round(h)}h`;
  return `${Math.round(h / 24)}d`;
};

const fmtSince = (iso: string): string => {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return '';
  const mins = Math.max(0, Math.round((Date.now() - t) / 60000));
  if (mins < 60) return `${mins}m ago`;
  if (mins < 60 * 36) return `${Math.round(mins / 60)}h ago`;
  return `${Math.round(mins / 1440)}d ago`;
};

const NEED_TONE: Record<TeamNeed['kind'], string> = {
  blocker: 'text-error bg-error/10',
  collision: 'text-accent-amber bg-accent-amber/10',
  churn: 'text-accent-amber bg-accent-amber/10',
};

// Unknown kinds fall back to the calm tone rather than vanishing — the server
// can add kinds before either client ships.
export const INSIGHT_TONE: Record<TeamInsight['kind'], string> = {
  'repeat-blocker': 'border-error/35 bg-error/[0.09]',
  'aging-blocker': 'border-error/30 bg-error/[0.07]',
  'quiet-risk': 'border-error/25 bg-error/[0.05]',
  'coverage-gap': 'border-accent-amber/30 bg-accent-amber/[0.07]',
  'systemic-churn': 'border-accent-amber/30 bg-accent-amber/[0.07]',
  collision: 'border-accent-amber/30 bg-accent-amber/[0.07]',
  fragmentation: 'border-accent-amber/25 bg-accent-amber/[0.05]',
  concentration: 'border-white/10 bg-white/[0.03]',
  ramping: 'border-white/10 bg-white/[0.03]',
  'model-fit': 'border-white/10 bg-white/[0.03]',
  'knowledge-spread': 'border-success/20 bg-success/[0.05]',
  'unacknowledged-win': 'border-success/25 bg-success/[0.06]',
};

/** Positive and contextual findings get their own mark — not every row is a problem. */
export const insightIcon = (kind: TeamInsight['kind'], severity: string): React.ReactNode => {
  if (kind === 'unacknowledged-win')
    return <PartyPopperIcon size={14} className="mt-0.5 shrink-0 text-success" />;
  if (kind === 'knowledge-spread')
    return <SproutIcon size={14} className="mt-0.5 shrink-0 text-success" />;
  if (kind === 'ramping')
    return <GraduationCapIcon size={14} className="mt-0.5 shrink-0 text-text-secondary" />;
  return (
    <AlertTriangleIcon
      size={14}
      className={`mt-0.5 shrink-0 ${severity === 'high' ? 'text-error' : 'text-accent-amber'}`}
    />
  );
};

/**
 * A number is only useful next to the last one. "3 shipped" decides nothing;
 * "3 shipped, down from 7" is a conversation. `invert` matters: for blocked
 * work and churn spend a DROP is the win, so the arrow still points down while
 * the colour goes green.
 */
const Delta: React.FC<{
  current: number;
  previous?: number;
  invert?: boolean;
  money?: boolean;
  showCost?: boolean;
}> = ({ current, previous, invert = false, money = false, showCost = false }) => {
  // The money callers are filtered out already; this keeps a future one honest.
  if (money && !showCost) return null;
  if (typeof previous !== 'number' || Number.isNaN(previous)) return null;
  const diff = current - previous;
  if (Math.abs(diff) < (money ? 1 : 0.5)) {
    return <span className="text-text-dim">unchanged</span>;
  }
  const better = invert ? diff < 0 : diff > 0;
  const shown = money ? `$${Math.abs(Math.round(diff))}` : Math.abs(Math.round(diff));
  return (
    <span className={better ? 'text-success' : 'text-error'}>
      {diff > 0 ? '▲' : '▼'} {shown} vs last
    </span>
  );
};

/**
 * Effort bucketed by what it produced. It never appears next to a person here —
 * only next to the impact tier of the work it bought, which is the only framing
 * that supports a decision rather than a comparison. `fmt` decides the unit:
 * dollars when the reader asked for them, tokens otherwise.
 */
const ImpactBar: React.FC<{
  buckets: { high: number; medium: number; low: number; churn: number };
  fmt: (n: number) => string;
}> = ({ buckets, fmt }) => {
  const total = buckets.high + buckets.medium + buckets.low + buckets.churn;
  if (total <= 0) return null;
  const segments = [
    { key: 'high', label: 'High impact', value: buckets.high, className: 'bg-primary' },
    { key: 'medium', label: 'Medium', value: buckets.medium, className: 'bg-primary/60' },
    { key: 'low', label: 'Low', value: buckets.low, className: 'bg-primary/30' },
    { key: 'churn', label: 'Churn', value: buckets.churn, className: 'bg-error/70' },
  ].filter((s) => s.value > 0);

  return (
    <div>
      <div className="flex h-3.5 gap-0.5 overflow-hidden rounded-md">
        {segments.map((s) => (
          <span
            key={s.key}
            className={`block h-full rounded-sm ${s.className}`}
            style={{ width: `${Math.max(0, (s.value / total) * 100)}%` }}
            title={`${s.label}: ${fmt(s.value)}`}
          />
        ))}
      </div>
      <div className="mt-2.5 flex flex-wrap gap-x-4 gap-y-1.5 n-label-regular text-text-secondary">
        {segments.map((s) => (
          <span key={s.key} className="inline-flex items-center gap-1.5">
            <span className={`inline-block h-2 w-2 rounded-[2px] ${s.className}`} />
            {s.label} <b className="text-text-primary">{fmt(s.value)}</b>
          </span>
        ))}
      </div>
    </div>
  );
};

// The digest carries no token rollup, only spendByImpact — so with money off
// the same four buckets are summed from the tokens each item already cites.
// Same classification the server uses for spend, different unit.
const effortByImpact = (items: TeamDigestItem[]) => {
  const out = { high: 0, medium: 0, low: 0, churn: 0 };
  for (const i of items) {
    const tok = i.evidence.tokens ?? 0;
    if (!tok) continue;
    if (i.rubric.execution <= 2) out.churn += tok;
    else if (i.rubric.impact >= 4) out.high += tok;
    else if (i.rubric.impact === 3) out.medium += tok;
    else out.low += tok;
  }
  return out;
};

export interface TeamStoryCardProps {
  dataSource: TeamStoryDataSource;
  windowLabel?: string;
  from?: string;
  showCost?: boolean;
  /** Open a project's living docs (PRD + decision log). Present = each project
   *  row gets a Docs affordance; the host owns the navigation. */
  onOpenProjectDocs?: (project: string) => void;
}

export const TeamStoryCard: React.FC<TeamStoryCardProps> = ({
  dataSource,
  windowLabel = 'This Week',
  from,
  showCost = false,
  onOpenProjectDocs,
}) => {
  const [state, setState] = useState<DigestState>('loading');
  const [digest, setDigest] = useState<TeamStoryDigest | null>(null);
  const [copyState, setCopyState] = useState<CopyState>('idle');
  // Insight keys cleared in this session, hidden ahead of the server's answer.
  const [dismissed, setDismissed] = useState<Set<string>>(new Set());
  // A late response from a superseded read (window changed mid-flight) is dropped.
  const runRef = useRef(0);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const run = ++runRef.current;
    setState('loading');
    setDismissed(new Set());
    dataSource
      .getDigest({ ...(from ? { from } : {}), window: windowLabel })
      // The source's contract is "resolves the payload or null" — a 403 for a
      // plain member and a transient failure both land here, and in either
      // case saying nothing beats implying the product is broken.
      .catch(() => null)
      .then((res) => {
        if (runRef.current !== run) return;
        // A digest with neither a headline nor items is the same as no digest.
        if (!res || (!res.headline && res.items.length === 0)) {
          setState('empty');
          return;
        }
        setDigest(res);
        setState('done');
      });
  }, [dataSource, from, windowLabel]);

  useEffect(
    () => () => {
      if (copyTimer.current) clearTimeout(copyTimer.current);
    },
    [],
  );

  /**
   * Clear a finding off the list. Without this the same insight nags every day
   * and the whole page gets tuned out — which costs far more than one row.
   * Optimistic, because the row should disappear on the click; the server's
   * "no" puts it back rather than leaving a lie on screen.
   */
  const markHandled = (insight: TeamInsight): void => {
    setDismissed((prev) => new Set(prev).add(insight.key));
    const rollBack = () =>
      setDismissed((prev) => {
        const next = new Set(prev);
        next.delete(insight.key);
        return next;
      });
    dataSource
      .adjustItem({
        insightKey: insight.key,
        // The digest's own window start is what "handled" is recorded against.
        windowFrom: digest?.windowFrom ?? from,
        ...(insight.kind === 'unacknowledged-win' ? { acknowledge: true } : { handled: true }),
      })
      .then((res) => {
        if (!res) rollBack();
      }, rollBack);
  };

  /** The manager reports upward too — this is that update, already written. */
  const copyOnePager = (): void => {
    if (copyTimer.current) clearTimeout(copyTimer.current);
    setCopyState('busy');
    const settle = (next: CopyState) => {
      setCopyState(next);
      copyTimer.current = setTimeout(() => setCopyState('idle'), 2500);
    };
    dataSource
      .onePager({ ...(from ? { from } : {}), window: windowLabel })
      .catch(() => null)
      .then((res) => {
        if (!res?.markdown) return settle('empty');
        if (!navigator.clipboard?.writeText) return setCopyState('idle');
        return navigator.clipboard.writeText(res.markdown).then(
          () => settle('copied'),
          // Clipboard refused: say nothing rather than raise an error for
          // something the manager can retry with one more click.
          () => setCopyState('idle'),
        );
      });
  };

  const visibleInsights = useMemo(
    () => (digest?.insights ?? []).filter((i) => i.key && !dismissed.has(i.key)),
    [digest, dismissed],
  );

  const stats = useMemo(() => {
    const items = digest?.items ?? [];
    return {
      shipped: items.filter((i) => i.status === 'shipped').length,
      blocked: items.filter((i) => i.status === 'blocked').length,
      total: items.length,
      churning: items.some((i) => i.rubric.execution <= 2),
    };
  }, [digest]);

  if (state === 'empty') return null;

  const spend = digest?.spendByImpact ?? { high: 0, medium: 0, low: 0, churn: 0 };
  const totalSpend = spend.high + spend.medium + spend.low + spend.churn;
  const effort = effortByImpact(digest?.items ?? []);
  const totalEffort = effort.high + effort.medium + effort.low + effort.churn;
  const hasSpend = totalSpend > 0 || stats.total > 0;
  const boughtTitle = showCost
    ? `What did ${fmtUsd(totalSpend)} buy?`
    : totalEffort > 0
      ? `What did ${fmtTok(totalEffort)} buy?`
      : 'What the work produced';
  // The scoping reference is a money reference and nothing else — a median of
  // medianCostUsd — so with cost off the panel goes rather than empties.
  const scoping = showCost ? (digest?.scoping ?? []) : [];
  const cleared = digest?.clearTime.cleared ?? 0;
  const hasUnblock = cleared > 0 && typeof digest?.clearTime.medianHours === 'number';
  const asOf = digest ? fmtSince(digest.createdAt) : '';

  return (
    <section className="glass flex flex-col gap-4 rounded-2xl p-5 md:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="eyebrow">Team story</p>
        <div className="flex items-center gap-3">
          {state === 'done' && (
            <button
              type="button"
              onClick={copyOnePager}
              disabled={copyState === 'busy'}
              title="Copy a forwardable summary of this window"
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/5 px-3 py-1.5 n-label-medium text-text-secondary transition-colors hover:bg-white/[0.09] hover:text-text-primary"
            >
              <ClipboardIcon size={12} /> {COPY_LABEL[copyState]}
            </button>
          )}
          <span className="n-label-medium text-text-muted">{windowLabel}</span>
        </div>
      </div>

      {state === 'loading' && (
        <p className="flex items-center gap-2 n-p3 text-text-secondary" role="status">
          <LoaderIcon size={14} className="animate-spin text-primary-light" /> Building the team
          story…
        </p>
      )}

      {state === 'done' && digest && (
        <>
          {digest.headline && (
            <p className="n-p2 whitespace-pre-line text-text-primary">{digest.headline}</p>
          )}

          {digest.allClear && visibleInsights.length === 0 && (
            <div className="flex items-center gap-2.5 rounded-xl border border-success/25 bg-success/[0.06] px-4 py-3">
              <CheckCircleIcon size={16} className="shrink-0 text-success" />
              <p className="n-p3 text-text-primary">
                Nothing needs you today — no aging blockers, nothing stalled, no churn worth a
                conversation.
              </p>
            </div>
          )}

          {visibleInsights.length > 0 && (
            <div>
              <p className="n-label-medium mb-2 text-text-secondary">
                {digest.allClear ? 'Worth a word' : 'Needs you now'}
              </p>
              <div className="flex flex-col gap-2">
                {visibleInsights.slice(0, 7).map((ins) => {
                  const tick =
                    ins.kind === 'unacknowledged-win' ? 'Mark as acknowledged' : 'Mark as handled';
                  return (
                    <div
                      key={ins.key}
                      className={`flex flex-wrap items-start gap-3 rounded-xl border px-3.5 py-3 ${INSIGHT_TONE[ins.kind] ?? 'border-white/10 bg-white/[0.03]'}`}
                    >
                      {insightIcon(ins.kind, ins.severity)}
                      <div className="min-w-0 flex-1">
                        <p className="n-p3 text-text-primary">{ins.title}</p>
                        {ins.detail && (
                          <p className="n-label-regular mt-1 text-text-secondary">{ins.detail}</p>
                        )}
                      </div>
                      {ins.action && (
                        <span className="shrink-0 n-label-medium text-primary-light">
                          {ins.action}
                        </span>
                      )}
                      <button
                        type="button"
                        onClick={() => markHandled(ins)}
                        title={tick}
                        aria-label={tick}
                        className="grid h-6 w-6 shrink-0 place-items-center rounded-full border border-white/10 bg-white/5 text-text-muted transition-colors hover:text-text-primary"
                      >
                        <CheckIcon size={12} />
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* With money off the two spend tiles go rather than converting: the
              digest holds no prior-window token figure, and a tile whose whole
              job is "versus last week" has nothing to say without one. */}
          {digest.deltas.hasPrevious && (
            <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4">
              {[
                { k: 'shipped', label: 'shipped', cur: digest.deltas.shipped, prev: digest.deltas.shippedPrev },
                { k: 'spend', label: 'spent', cur: digest.deltas.spend, prev: digest.deltas.spendPrev, money: true },
                { k: 'blocked', label: 'blocked', cur: digest.deltas.blocked, prev: digest.deltas.blockedPrev, invert: true },
                { k: 'churn', label: 'on churn', cur: digest.deltas.churnSpend, prev: digest.deltas.churnSpendPrev, money: true, invert: true },
              ].filter((d) => showCost || !d.money).map((d) => (
                <div key={d.k} className="rounded-xl border border-white/10 bg-white/[0.03] px-4 py-3">
                  <p className="n-h4 text-text-primary">{d.money ? fmtUsd(d.cur) : d.cur}</p>
                  <p className="n-label-regular mt-0.5 text-text-dim">{d.label}</p>
                  <p className="n-label-regular mt-1">
                    <Delta
                      current={d.cur}
                      previous={d.prev}
                      invert={d.invert}
                      money={d.money}
                      showCost={showCost}
                    />
                  </p>
                </div>
              ))}
            </div>
          )}

          {digest.needs.length > 0 && (
            <div>
              <p className="n-label-medium mb-2 text-text-secondary">From the digest</p>
              <div className="flex flex-col gap-2">
                {/* Chip column + a full-width text column, the action on its own
                    line beneath the text — a long action used to sit shrink-0 in
                    a flex row, crushing the text and floating in the gap. */}
                {digest.needs.slice(0, 5).map((need, i) => (
                  <div
                    key={`${need.kind}-${i}`}
                    className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5 rounded-xl border border-white/10 bg-white/[0.03] px-3.5 py-3"
                  >
                    <span
                      className={`h-fit shrink-0 rounded-md px-2 py-1 font-mono text-[11px] ${NEED_TONE[need.kind] ?? 'text-accent-amber bg-accent-amber/10'}`}
                    >
                      {fmtAgeHours(need.ageHours)}
                    </span>
                    <span className="n-p3 text-text-primary">{need.text}</span>
                    {need.action && (
                      <p className="col-start-2 n-label-medium text-primary-light">
                        → {need.action}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {(hasSpend || digest.projects.length > 0) && (
            <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
              {hasSpend && (
                <div className="flex flex-col gap-3">
                  <p className="n-label-medium text-text-secondary">{boughtTitle}</p>
                  <ImpactBar
                    buckets={showCost ? spend : effort}
                    fmt={showCost ? fmtUsd : fmtTok}
                  />
                  <p className="n-label-regular text-text-dim">
                    {stats.shipped} of {stats.total} items shipped
                    {stats.blocked > 0 && ` · ${stats.blocked} blocked`}
                  </p>
                </div>
              )}

              {digest.projects.length > 0 && (
                <div className="flex flex-col gap-2">
                  <p className="n-label-medium text-text-secondary">Projects across the team</p>
                  {digest.projects.slice(0, 5).map((p) => (
                    <div key={p.name} className="flex items-center gap-3 n-label-regular">
                      <span className="w-28 shrink-0 truncate font-mono text-text-primary" title={p.name}>
                        {p.name}
                      </span>
                      {onOpenProjectDocs ? (
                        <button
                          type="button"
                          title="The project's living PRD and decision log"
                          onClick={() => onOpenProjectDocs(p.name)}
                          className="shrink-0 rounded-full border border-white/10 px-1.5 py-px text-[10px] font-semibold text-text-muted hover:text-text-primary"
                        >
                          Docs
                        </button>
                      ) : null}
                      <span className="flex-1 text-text-dim">
                        {showCost && <>{fmtUsd(p.costUsd)} · </>}
                        {p.shipped} shipped · {p.memberIds.length} on it
                      </span>
                      <span
                        className={
                          p.trend === 'churning'
                            ? 'text-error'
                            : p.trend === 'converging'
                              ? 'text-success'
                              : 'text-text-muted'
                        }
                      >
                        {p.trend === 'churning' ? '▼' : p.trend === 'converging' ? '▲' : '—'}{' '}
                        {p.trend}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {(hasUnblock || scoping.length > 0) && (
            <div className="grid gap-4 border-t border-white/[0.06] pt-4 lg:grid-cols-2">
              {hasUnblock && typeof digest.clearTime.medianHours === 'number' && (
                <div>
                  <p className="n-label-medium text-text-secondary">Time to unblock</p>
                  <p className="n-label-regular mt-0.5 text-text-dim">
                    How long the team waits — measured from when you clear them
                  </p>
                  <p className="mt-2 flex items-baseline gap-2">
                    <span className="n-h4 text-text-primary">
                      {Math.round(digest.clearTime.medianHours)}h
                    </span>
                    <span className="n-label-regular text-text-dim">median</span>
                    {typeof digest.clearTime.priorMedianHours === 'number' && (
                      <span className="n-label-regular">
                        <Delta
                          current={digest.clearTime.medianHours}
                          previous={digest.clearTime.priorMedianHours}
                          invert
                        />
                      </span>
                    )}
                  </p>
                  <p className="n-label-regular mt-1 text-text-dim">across {cleared} cleared</p>
                </div>
              )}

              {scoping.length > 0 && (
                <div>
                  <p className="n-label-medium text-text-secondary">What work like this costs</p>
                  <p className="n-label-regular mt-0.5 text-text-dim">
                    Median spend on shipped work, by difficulty — use it to scope the next one
                  </p>
                  <div className="mt-2 flex flex-col gap-1">
                    {scoping.map((row) => (
                      <div key={row.complexity} className="flex items-center gap-3 n-label-regular">
                        <span className="w-20 shrink-0 text-text-secondary">
                          complexity {row.complexity}
                        </span>
                        <span className="inline-flex gap-[3px]" aria-hidden="true">
                          {[1, 2, 3, 4, 5].map((n) => (
                            <span
                              key={n}
                              className={`h-1.5 w-1.5 rounded-full ${n <= row.complexity ? 'bg-text-secondary' : 'bg-white/15'}`}
                            />
                          ))}
                        </span>
                        <span className="text-text-primary">{fmtUsd(row.medianCostUsd)}</span>
                        <span className="text-text-dim">from {row.shipped} shipped</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          <p className="flex flex-wrap items-center gap-x-2 n-label-regular text-text-dim">
            <UsersIcon size={12} />
            {digest.coveredMemberIds.length} member
            {digest.coveredMemberIds.length === 1 ? '' : 's'} covered
            {asOf && <> · as of {asOf}</>}
            {stats.churning && (
              <span className="inline-flex items-center gap-1 text-accent-amber">
                <AlertTriangleIcon size={12} /> some items flagged churning
              </span>
            )}
          </p>
        </>
      )}
    </section>
  );
};
