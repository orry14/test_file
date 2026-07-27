import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Loader2, Users } from 'lucide-react';
import { ApiError, ropeteamApi, type ApiTeamDigest, type ApiTeamNeed } from '@services/api';

type DigestState = 'loading' | 'done' | 'empty' | 'error';

const fmtUsd = (n: number): string =>
  n >= 100 ? `$${Math.round(n).toLocaleString()}` : `$${n.toFixed(2).replace(/\.00$/, '')}`;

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
 * Spend bucketed by what it produced. Cost never appears next to a person here —
 * only next to the impact tier of the work it bought, which is the only framing
 * that supports a decision rather than a comparison.
 */
const SpendBar: React.FC<{ spend: ApiTeamDigest['spendByImpact'] }> = ({ spend }) => {
  const total = spend.high + spend.medium + spend.low + spend.churn;
  if (total <= 0) return null;
  const pct = (v: number) => `${Math.max(0, (v / total) * 100)}%`;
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
            title={`${s.label}: ${fmtUsd(s.value)}`}
          />
        ))}
      </div>
      <div className="mt-2.5 flex flex-wrap gap-x-4 gap-y-1.5 n-label-regular text-text-secondary">
        {segments.map((s) => (
          <span key={s.key} className="inline-flex items-center gap-1.5">
            <span className={`inline-block h-2 w-2 rounded-[2px] ${s.className}`} />
            {s.label} <b className="text-text-primary">{fmtUsd(s.value)}</b>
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
  const [state, setState] = useState<DigestState>('loading');
  const [digest, setDigest] = useState<ApiTeamDigest | null>(null);
  const [errorText, setErrorText] = useState('');
  const runRef = useRef(0);

  useEffect(() => {
    const run = ++runRef.current;
    setState('loading');
    ropeteamApi
      .teamDigest({ ...(from ? { from } : {}), window: windowLabel })
      .then((res) => {
        if (runRef.current !== run) return;
        if (!res || (!res.headline && res.items.length === 0)) {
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
        setState('error');
        setErrorText('Couldn’t load the team story.');
      });
  }, [from, windowLabel]);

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
    <section className="flex flex-col gap-4 rounded-2xl border border-white/10 bg-white/[0.04] p-5 md:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="eyebrow">Team story</p>
        <span className="n-label-medium text-text-muted">{windowLabel}</span>
      </div>

      {state === 'loading' && (
        <p className="flex items-center gap-2 n-p3 text-text-secondary" role="status">
          <Loader2 size={14} className="animate-spin text-primary-light" /> Building the team
          story…
        </p>
      )}

      {state === 'error' && <p className="n-p3 text-text-secondary">{errorText}</p>}

      {state === 'done' && digest && (
        <>
          {digest.headline && (
            <p className="n-p2 whitespace-pre-line text-text-primary">{digest.headline}</p>
          )}

          {digest.needs.length > 0 && (
            <div>
              <p className="n-label-medium mb-2 text-text-secondary">Needs you now</p>
              <div className="flex flex-col gap-2">
                {digest.needs.slice(0, 5).map((need, i) => (
                  <div
                    key={i}
                    className="flex flex-wrap items-center gap-3 rounded-xl border border-white/10 bg-white/[0.03] px-3.5 py-3"
                  >
                    <span
                      className={`shrink-0 rounded-md px-2 py-1 font-mono text-[11px] ${NEED_TONE[need.kind]}`}
                    >
                      {fmtAgeHours(need.ageHours)}
                    </span>
                    <span className="min-w-0 flex-1 n-p3 text-text-primary">{need.text}</span>
                    {need.action && (
                      <span className="shrink-0 n-label-medium text-primary-light">
                        {need.action}
                      </span>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
            <div className="flex flex-col gap-3">
              <p className="n-label-medium text-text-secondary">
                What did {fmtUsd(
                  digest.spendByImpact.high +
                    digest.spendByImpact.medium +
                    digest.spendByImpact.low +
                    digest.spendByImpact.churn,
                )}{' '}
                buy?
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
                      {fmtUsd(p.costUsd)} · {p.shipped} shipped · {p.memberIds.length} on it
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

          <p className="flex flex-wrap items-center gap-x-2 n-label-regular text-text-dim">
            <Users size={12} />
            {digest.coveredMemberIds.length} member
            {digest.coveredMemberIds.length === 1 ? '' : 's'} covered · written on{' '}
            {digest.source === 'device' ? 'a manager’s machine' : 'the server'} ·{' '}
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
