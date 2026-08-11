import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Clipboard,
  GraduationCap,
  Loader2,
  PartyPopper,
  Sprout,
  Users,
} from 'lucide-react';
import {
  ApiError,
  ropeteamApi,
  type ApiTeamDigest,
  type ApiTeamInsight,
  type ApiTeamNeed,
} from '@services/api';
import { fmtUsd, useShowCost } from '@data/showCost';

type DigestState = 'loading' | 'done' | 'empty';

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

const NEED_TONE: Record<ApiTeamNeed['kind'], string> = {
  blocker: 'text-error bg-error/10',
  collision: 'text-accent-amber bg-accent-amber/10',
  churn: 'text-accent-amber bg-accent-amber/10',
};

/**
 * A number is only useful next to the last one. "3 shipped" decides nothing;
 * "3 shipped, down from 7" is a conversation.
 */
const Delta: React.FC<{ current: number; previous?: number; invert?: boolean; money?: boolean }> = ({
  current,
  previous,
  invert = false,
  money = false,
}) => {
  const showCost = useShowCost();
  // The money callers are filtered out already; this keeps a future one honest.
  if (money && !showCost) return null;
  if (previous === undefined) return null;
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

export const INSIGHT_TONE: Record<ApiTeamInsight['kind'], string> = {
  'repeat-blocker': 'border-error/35 bg-error/[0.09]',
  'aging-blocker': 'border-error/30 bg-error/[0.07]',
  'quiet-risk': 'border-error/25 bg-error/[0.05]',
  'coverage-gap': 'border-accent-amber/30 bg-accent-amber/[0.07]',
  'systemic-churn': 'border-accent-amber/30 bg-accent-amber/[0.07]',
  fragmentation: 'border-accent-amber/25 bg-accent-amber/[0.05]',
  concentration: 'border-white/10 bg-white/[0.03]',
  ramping: 'border-white/10 bg-white/[0.03]',
  'model-fit': 'border-white/10 bg-white/[0.03]',
  'knowledge-spread': 'border-success/20 bg-success/[0.05]',
  'unacknowledged-win': 'border-success/25 bg-success/[0.06]',
};

/** Positive and contextual findings get their own mark — not every row is a problem. */
export const insightIcon = (kind: ApiTeamInsight['kind'], severity: string): React.ReactNode => {
  if (kind === 'unacknowledged-win')
    return <PartyPopper size={14} className="mt-0.5 shrink-0 text-success" />;
  if (kind === 'knowledge-spread')
    return <Sprout size={14} className="mt-0.5 shrink-0 text-success" />;
  if (kind === 'ramping')
    return <GraduationCap size={14} className="mt-0.5 shrink-0 text-text-secondary" />;
  return (
    <AlertTriangle
      size={14}
      className={`mt-0.5 shrink-0 ${severity === 'high' ? 'text-error' : 'text-accent-amber'}`}
    />
  );
};

/**
 * Effort bucketed by what it produced. Cost never appears next to a person here —
 * only next to the impact tier of the work it bought, which is the only framing
 * that supports a decision rather than a comparison. With dollars off the bar is
 * unchanged and the legend reads shares, since the split is the point.
 */
const SpendBar: React.FC<{ spend: ApiTeamDigest['spendByImpact'] }> = ({ spend }) => {
  const showCost = useShowCost();
  const total = spend.high + spend.medium + spend.low + spend.churn;
  if (total <= 0) return null;
  const pct = (v: number) => `${Math.max(0, (v / total) * 100)}%`;
  const share = (v: number) => `${Math.round((v / total) * 100)}%`;
  const segments = [
    { key: 'high', label: 'High impact', value: spend.high, className: 'bg-primary' },
    { key: 'medium', label: 'Medium', value: spend.medium, className: 'bg-primary/60' },
    { key: 'low', label: 'Low', value: spend.low, className: 'bg-primary/30' },
    { key: 'churn', label: 'Churn', value: spend.churn, className: 'bg-error/70' },
  ].filter((s) => s.value > 0);

  return (
    <div>
      <div className="flex h-3.5 gap-0.5 overflow-hidden rounded-md">
        {segments.map((s) => (
          <span
            key={s.key}
            className={`block h-full rounded-sm ${s.className}`}
            style={{ width: pct(s.value) }}
            title={`${s.label}: ${showCost ? fmtUsd(s.value) : share(s.value)}`}
          />
        ))}
      </div>
      <div className="mt-2.5 flex flex-wrap gap-x-4 gap-y-1.5 n-label-regular text-text-secondary">
        {segments.map((s) => (
          <span key={s.key} className="inline-flex items-center gap-1.5">
            <span className={`inline-block h-2 w-2 rounded-[2px] ${s.className}`} />
            {s.label}{' '}
            <b className="text-text-primary">{showCost ? fmtUsd(s.value) : share(s.value)}</b>
          </span>
        ))}
      </div>
    </div>
  );
};

/**
 * The team digest — the manager's read-this-first surface.
 *
 * Every item here was re-scored in one pass by a single grader, because member
 * reports come from different machines with no shared calibration. The needs
 * queue is deliberately first: a ranked list of what to act on beats any chart.
 */
export const TeamStoryCard: React.FC<{ windowLabel?: string; from?: string }> = ({
  windowLabel = 'This Week',
  from,
}) => {
  const showCost = useShowCost();
  const [state, setState] = useState<DigestState>('loading');
  const [digest, setDigest] = useState<ApiTeamDigest | null>(null);
  const [copied, setCopied] = useState(false);
  const [dismissed, setDismissed] = useState<Set<string>>(new Set());
  const runRef = useRef(0);

  /**
   * Clear a finding off the list. Without this the same insight nags every day
   * and the whole page gets tuned out — which costs far more than one row.
   */
  const markHandled = (insight: ApiTeamInsight): void => {
    setDismissed((prev) => new Set(prev).add(insight.key));
    ropeteamApi
      .adjustItem({
        insightKey: insight.key,
        ...(insight.kind === 'unacknowledged-win' ? { acknowledge: true } : { handled: true }),
      })
      .catch(() => {
        setDismissed((prev) => {
          const next = new Set(prev);
          next.delete(insight.key);
          return next;
        });
      });
  };

  /** The manager reports upward too — this is that update, already written. */
  const copyOnePager = async (): Promise<void> => {
    const res = await ropeteamApi
      .onePager({ ...(from ? { from } : {}), window: windowLabel })
      .catch(() => null);
    if (!res?.markdown) return;
    try {
      await navigator.clipboard.writeText(res.markdown);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch {
      /* clipboard blocked — the button simply does nothing rather than erroring */
    }
  };

  useEffect(() => {
    const run = ++runRef.current;
    setState('loading');
    ropeteamApi
      .teamDigest({ ...(from ? { from } : {}), window: windowLabel })
      .then((res) => {
        if (runRef.current !== run) return;
        if (!res || (!res.headline && (res.items?.length ?? 0) === 0)) {
          setState('empty');
          return;
        }
        setDigest(res);
        setState('done');
      })
      .catch((e: unknown) => {
        if (runRef.current !== run) return;
        const httpStatus = e instanceof ApiError ? e.status : 0;
        // 403 is a normal outcome for a plain member — say nothing rather than
        // showing them an error for a surface that isn't theirs.
        if (httpStatus === 403) {
          setState('empty');
          return;
        }
        // A transient failure here is indistinguishable to the reader from
        // "nothing yet", and the latter is true far more often — so say nothing
        // rather than implying the product is broken.
        setState('empty');
      });
  }, [from, windowLabel]);

  const visibleInsights = useMemo(
    () => (digest?.insights ?? []).filter((i) => !dismissed.has(i.key)),
    [digest, dismissed],
  );

  const stats = useMemo(() => {
    const items = digest?.items ?? [];
    return {
      shipped: items.filter((i) => i.status === 'shipped').length,
      blocked: items.filter((i) => i.status === 'blocked').length,
      total: items.length,
    };
  }, [digest]);

  if (state === 'empty') return null;

  return (
    <section className="glass flex flex-col gap-4 rounded-2xl p-5 md:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="eyebrow">Team story</p>
        <div className="flex items-center gap-3">
          {state === 'done' && (
            <button
              type="button"
              onClick={copyOnePager}
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/5 px-3 py-1.5 n-label-medium text-text-secondary transition-colors hover:bg-white/[0.09] hover:text-text-primary"
            >
              <Clipboard size={12} /> {copied ? 'Copied' : 'Copy one-pager'}
            </button>
          )}
          <span className="n-label-medium text-text-muted">{windowLabel}</span>
        </div>
      </div>

      {state === 'loading' && (
        <p className="flex items-center gap-2 n-p3 text-text-secondary" role="status">
          <Loader2 size={14} className="animate-spin text-primary-light" /> Building the team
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
              <CheckCircle2 size={16} className="shrink-0 text-success" />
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
                {visibleInsights.slice(0, 7).map((ins) => (
                  <div
                    key={ins.key}
                    className={`flex flex-wrap items-start gap-3 rounded-xl border px-3.5 py-3 ${INSIGHT_TONE[ins.kind]}`}
                  >
                    {insightIcon(ins.kind, ins.severity)}
                    <div className="min-w-0 flex-1">
                      <p className="n-p3 text-text-primary">{ins.title}</p>
                      {ins.detail && (
                        <p className="n-label-regular mt-1 text-text-secondary">{ins.detail}</p>
                      )}
                    </div>
                    <span className="shrink-0 n-label-medium text-primary-light">{ins.action}</span>
                    <button
                      type="button"
                      onClick={() => markHandled(ins)}
                      title={
                        ins.kind === 'unacknowledged-win'
                          ? 'Mark as acknowledged'
                          : 'Mark as handled'
                      }
                      aria-label={
                        ins.kind === 'unacknowledged-win'
                          ? 'Mark as acknowledged'
                          : 'Mark as handled'
                      }
                      className="grid h-6 w-6 shrink-0 place-items-center rounded-full border border-white/10 bg-white/5 text-text-muted transition-colors hover:text-text-primary"
                    >
                      <Check size={12} />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {digest.deltas.hasPrevious && (
            <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4">
              {[
                { k: 'shipped', label: 'shipped', cur: digest.deltas.shipped, prev: digest.deltas.shippedPrev },
                { k: 'spend', label: 'spent', cur: digest.deltas.spend, prev: digest.deltas.spendPrev, money: true },
                { k: 'blocked', label: 'blocked', cur: digest.deltas.blocked, prev: digest.deltas.blockedPrev, invert: true },
                { k: 'churn', label: 'on churn', cur: digest.deltas.churnSpend, prev: digest.deltas.churnSpendPrev, money: true, invert: true },
              ].filter((d) => showCost || !d.money).map((d) => (
                <div key={d.k} className="rounded-xl border border-white/10 bg-white/[0.03] px-4 py-3">
                  <p className="n-h4 text-text-primary">
                    {d.money ? fmtUsd(d.cur) : d.cur}
                  </p>
                  <p className="n-label-regular mt-0.5 text-text-dim">{d.label}</p>
                  <p className="n-label-regular mt-1">
                    <Delta current={d.cur} previous={d.prev} invert={d.invert} money={d.money} />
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
                    key={i}
                    className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5 rounded-xl border border-white/10 bg-white/[0.03] px-3.5 py-3"
                  >
                    <span
                      className={`h-fit shrink-0 rounded-md px-2 py-1 font-mono text-[11px] ${NEED_TONE[need.kind]}`}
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

          <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
            <div className="flex flex-col gap-3">
              <p className="n-label-medium text-text-secondary">
                {showCost ? (
                  <>
                    What did{' '}
                    {fmtUsd(
                      digest.spendByImpact.high +
                        digest.spendByImpact.medium +
                        digest.spendByImpact.low +
                        digest.spendByImpact.churn,
                    )}{' '}
                    buy?
                  </>
                ) : (
                  'Where the effort went'
                )}
              </p>
              <SpendBar spend={digest.spendByImpact} />
              <p className="n-label-regular text-text-dim">
                {stats.shipped} of {stats.total} items shipped
                {stats.blocked > 0 && ` · ${stats.blocked} blocked`}
              </p>
            </div>

            {digest.projects.length > 0 && (
              <div className="flex flex-col gap-2">
                <p className="n-label-medium text-text-secondary">Projects across the team</p>
                {digest.projects.slice(0, 5).map((p) => (
                  <div key={p.name} className="flex items-center gap-3 n-label-regular">
                    <span className="w-28 shrink-0 truncate font-mono text-text-primary">
                      {p.name}
                    </span>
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

          {(digest.clearTime.cleared > 0 || (showCost && digest.scoping.length > 0)) && (
            <div className="grid gap-4 border-t border-white/[0.06] pt-4 lg:grid-cols-2">
              {digest.clearTime.cleared > 0 && typeof digest.clearTime.medianHours === 'number' && (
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
                  <p className="n-label-regular mt-1 text-text-dim">
                    across {digest.clearTime.cleared} cleared
                  </p>
                </div>
              )}

              {/* Nothing but a dollar median — with cost off there is no honest
                  token twin for it, so the panel goes rather than empties. */}
              {showCost && digest.scoping.length > 0 && (
                <div>
                  <p className="n-label-medium text-text-secondary">What work like this costs</p>
                  <p className="n-label-regular mt-0.5 text-text-dim">
                    Median spend on shipped work, by difficulty — use it to scope the next one
                  </p>
                  <div className="mt-2 flex flex-col gap-1">
                    {digest.scoping.map((row) => (
                      <div
                        key={row.complexity}
                        className="flex items-center gap-3 n-label-regular"
                      >
                        <span className="w-20 shrink-0 text-text-secondary">
                          complexity {row.complexity}
                        </span>
                        <span className="inline-flex gap-[3px]">
                          {[1, 2, 3, 4, 5].map((n) => (
                            <span
                              key={n}
                              className={`h-1.5 w-1.5 rounded-full ${n <= row.complexity ? 'bg-text-secondary' : 'bg-white/15'}`}
                            />
                          ))}
                        </span>
                        <span className="text-text-primary">{fmtUsd(row.medianCostUsd)}</span>
                        <span className="text-text-dim">
                          from {row.shipped} shipped
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          <p className="flex flex-wrap items-center gap-x-2 n-label-regular text-text-dim">
            <Users size={12} />
            {digest.coveredMemberIds.length} member
            {digest.coveredMemberIds.length === 1 ? '' : 's'} covered · as of{' '}
            {fmtSince(digest.createdAt)}
            {digest.items.some((i) => i.rubric.execution <= 2) && (
              <span className="inline-flex items-center gap-1 text-accent-amber">
                <AlertTriangle size={12} /> some items flagged churning
              </span>
            )}
          </p>
        </>
      )}
    </section>
  );
};

export default TeamStoryCard;
