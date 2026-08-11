// TeamStory — the desktop port of the web dashboard's TeamStoryCard: one
// manager-facing "read this first" panel for the whole team over one window.
//
//   <TeamStory from={windowStart('week').toISOString()} windowLabel="This Week" />
//
// Everything on it comes from a single cached read (window.tokenAPI.teamDigest).
// The digest is assembled server-side from every member's report and re-scored
// in ONE pass, which is the only reason numbers from different machines are
// comparable at all. Two write paths exist: marking an insight handled, and
// copying the forwardable one-pager.
//
// The insights queue is deliberately first. A ranked list of what to act on
// beats any chart, and the charts below only exist to explain the list.
//
// Renders NOTHING until a digest comes back. teamDigest resolves null both for
// a plain member (this surface isn't theirs) and for a read that failed, so
// there is nothing honest to say in either case — and nothing to flash while
// the read is in flight.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Clipboard,
  GraduationCap,
  PartyPopper,
  Sprout,
  Users,
} from 'lucide-react';
import { fmtTokens } from '../lib/aggregate';
import { useShowCost } from '../lib/cost';

// Cents matter below $100 here — "$8.40 on churn" and "$8,400 on churn" are
// different conversations — so this is deliberately not lib/aggregate's fmtUSD.
function fmtUsd(n: unknown) {
  const v = Number(n) || 0;
  return v >= 100 ? `$${Math.round(v).toLocaleString()}` : `$${v.toFixed(2).replace(/\.00$/, '')}`;
}

const fmtTok = (n: unknown) => `${fmtTokens(Number(n) || 0)} tok`;

// Age of a need. Hours while the number still means something to a human, days
// after that — past two days nobody counts in hours.
function fmtAgeHours(h: unknown) {
  const v = Number(h) || 0;
  if (v < 1) return 'just now';
  if (v < 48) return `${Math.round(v)}h`;
  return `${Math.round(v / 24)}d`;
}

function fmtSince(iso?: string) {
  const t = Date.parse(iso || '');
  if (Number.isNaN(t)) return '';
  const mins = Math.max(0, Math.round((Date.now() - t) / 60000));
  if (mins < 60) return `${mins}m ago`;
  if (mins < 60 * 36) return `${Math.round(mins / 60)}h ago`;
  return `${Math.round(mins / 1440)}d ago`;
}

// Four tones, and the tone is the message: coral needs you, amber is worth
// watching, plain is context, green is good news. Unknown kinds fall back to
// plain rather than vanishing — the server can add kinds before this build ships.
export const INSIGHT_TONE = {
  'repeat-blocker': 'ts-ins--danger',
  'aging-blocker': 'ts-ins--danger',
  'quiet-risk': 'ts-ins--danger',
  'coverage-gap': 'ts-ins--warn',
  'systemic-churn': 'ts-ins--warn',
  fragmentation: 'ts-ins--warn',
  concentration: 'ts-ins--calm',
  ramping: 'ts-ins--calm',
  'model-fit': 'ts-ins--calm',
  'knowledge-spread': 'ts-ins--good',
  'unacknowledged-win': 'ts-ins--good',
};

const NEED_TONE = {
  blocker: 'ts-age--blocker',
  collision: 'ts-age--warn',
  churn: 'ts-age--warn',
};

// Positive and contextual findings get their own mark — not every row here is a
// problem, and a wall of warning triangles trains the eye to skip all of them.
export function insightIcon(kind: string, severity?: string) {
  if (kind === 'unacknowledged-win') {
    return <PartyPopper size={14} className="ts-ins-icon" style={{ color: 'var(--success)' }} />;
  }
  if (kind === 'knowledge-spread') {
    return <Sprout size={14} className="ts-ins-icon" style={{ color: 'var(--success)' }} />;
  }
  if (kind === 'ramping') {
    return <GraduationCap size={14} className="ts-ins-icon" style={{ color: 'var(--text-dim)' }} />;
  }
  return (
    <AlertTriangle
      size={14}
      className="ts-ins-icon"
      style={{ color: severity === 'high' ? 'var(--coral)' : 'var(--amber)' }}
    />
  );
}

// A number is only useful next to the last one. "3 shipped" decides nothing;
// "3 shipped, down from 7" is a conversation.
//
// `invert` is the part that matters: for blocked work and churn spend a DROP is
// the win, so the arrow still points down while the colour goes green.
function Delta({ current, previous, invert = false, money = false }: { current: number; previous?: number; invert?: boolean; money?: boolean }) {
  if (typeof previous !== 'number' || Number.isNaN(previous)) return null;
  const diff = current - previous;
  if (Math.abs(diff) < (money ? 1 : 0.5)) return <span className="ts-delta is-flat">unchanged</span>;
  const better = invert ? diff < 0 : diff > 0;
  const shown = money ? `$${Math.abs(Math.round(diff))}` : Math.abs(Math.round(diff));
  return (
    <span className={'ts-delta ' + (better ? 'is-good' : 'is-bad')}>
      {diff > 0 ? '▲' : '▼'} {shown} vs last
    </span>
  );
}

// Effort bucketed by what it PRODUCED. It never appears next to a person on
// this panel — only next to the impact tier of the work it bought, which is the
// only framing that supports a decision instead of a comparison between people.
// `fmt` decides the unit: dollars when the member asked for them, tokens
// otherwise, and the buckets are the same four either way.
function ImpactBar({ buckets, fmt }: { buckets?: any; fmt: (n: number) => string }) {
  const s = buckets || {};
  const segments = [
    { key: 'high', label: 'High impact', value: Number(s.high) || 0, cls: 'ts-seg--high' },
    { key: 'medium', label: 'Medium', value: Number(s.medium) || 0, cls: 'ts-seg--med' },
    { key: 'low', label: 'Low', value: Number(s.low) || 0, cls: 'ts-seg--low' },
    { key: 'churn', label: 'Churn', value: Number(s.churn) || 0, cls: 'ts-seg--churn' },
  ];
  const total = segments.reduce((sum, x) => sum + x.value, 0);
  if (total <= 0) return null;
  const shown = segments.filter((x) => x.value > 0);
  return (
    <div>
      <div className="ts-bar">
        {shown.map((x) => (
          <span
            key={x.key}
            className={'ts-seg ' + x.cls}
            style={{ width: `${(x.value / total) * 100}%` }}
            title={`${x.label}: ${fmt(x.value)}`}
          />
        ))}
      </div>
      <div className="ts-legend">
        {shown.map((x) => (
          <span className="ts-legend-item" key={x.key}>
            <span className={'ts-swatch ' + x.cls} />
            {x.label} <b>{fmt(x.value)}</b>
          </span>
        ))}
      </div>
    </div>
  );
}

const COPY_LABEL = {
  idle: 'Copy one-pager',
  busy: 'Copying…',
  copied: 'Copied',
  empty: 'Nothing to copy yet',
};

function bucketTotal(buckets: any) {
  const s = buckets || {};
  return (Number(s.high) || 0) + (Number(s.medium) || 0) + (Number(s.low) || 0) + (Number(s.churn) || 0);
}

// The digest carries no token rollup, only spendByImpact — so with money off,
// the same four buckets are summed here from the tokens each item already
// cites. Same classification the server uses for spend, different unit.
function effortByImpact(items: any[]) {
  const out = { high: 0, medium: 0, low: 0, churn: 0 };
  for (const i of items || []) {
    const tok = Number(i && i.evidence && i.evidence.tokens) || 0;
    if (!tok) continue;
    const r = i.rubric || {};
    if (r.execution <= 2) out.churn += tok;
    else if (r.impact >= 4) out.high += tok;
    else if (r.impact === 3) out.medium += tok;
    else out.low += tok;
  }
  return out;
}

export default function TeamStory({ windowLabel = 'This Week', from }: { windowLabel?: string; from?: string }) {
  const [digest, setDigest] = useState<any>(null);
  // Insight keys cleared in this session, hidden ahead of the server's answer.
  const [dismissed, setDismissed] = useState(() => new Set<string>());
  const [copyState, setCopyState] = useState('idle'); // idle | busy | copied | empty
  const showCost = useShowCost();
  // A late response from a superseded read (window changed mid-flight) is dropped.
  const runRef = useRef(0);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!window.tokenAPI?.teamDigest) return;
    const myRun = ++runRef.current;
    setDigest(null);
    setDismissed(new Set());
    window.tokenAPI
      .teamDigest({ from, window: windowLabel })
      // The contract is "resolves the payload or null" — the catch is only for
      // an older main process that has no handler for the channel at all.
      .catch(() => null)
      .then((res) => {
        if (runRef.current !== myRun) return;
        // A digest with neither a headline nor items is the same as no digest.
        if (!res || (!res.headline && !(res.items || []).length)) return;
        setDigest(res);
      });
  }, [from, windowLabel]);

  useEffect(() => () => clearTimeout(copyTimer.current), []);

  const visibleInsights = useMemo(() => {
    const list = (digest && digest.insights) || [];
    return list.filter((i: any) => i && i.key && !dismissed.has(i.key));
  }, [digest, dismissed]);

  const stats = useMemo(() => {
    const items = (digest && digest.items) || [];
    return {
      shipped: items.filter((i: any) => i.status === 'shipped').length,
      blocked: items.filter((i: any) => i.status === 'blocked').length,
      total: items.length,
      churning: items.some((i: any) => i.rubric && i.rubric.execution <= 2),
    };
  }, [digest]);

  // Clear a finding off the list. Without this the same insight nags every day
  // and the whole panel gets tuned out — which costs far more than one row.
  // Optimistic, because the row should disappear on the click; the server's
  // "no" puts it back rather than leaving a lie on screen.
  const markHandled = (ins: any) => {
    setDismissed((prev) => new Set(prev).add(ins.key));
    const rollBack = () =>
      setDismissed((prev) => {
        const next = new Set(prev);
        next.delete(ins.key);
        return next;
      });
    // A preload with no adjustItem channel yields undefined, which lands in the
    // same rollback path as a server "no" — the row comes back either way.
    Promise.resolve(
      window.tokenAPI?.adjustItem?.({
        insightKey: ins.key,
        // The digest's own window start is what "handled" is recorded against.
        windowFrom: (digest && digest.windowFrom) || from,
        ...(ins.kind === 'unacknowledged-win' ? { acknowledge: true } : { handled: true }),
      }),
    ).then((res) => {
      if (!res) rollBack(); // null is this API's failure — not a quiet success
    }, rollBack);
  };

  // The manager reports upward too. This is that update, already written.
  const copyOnePager = () => {
    clearTimeout(copyTimer.current);
    setCopyState('busy');
    const settle = (next: string) => {
      setCopyState(next);
      copyTimer.current = setTimeout(() => setCopyState('idle'), 2500);
    };
    Promise.resolve(window.tokenAPI?.onePager?.({ from, window: windowLabel }))
      .catch(() => null)
      .then((res) => {
        const markdown = res && res.markdown;
        if (!markdown) return settle('empty');
        if (!navigator.clipboard?.writeText) return setCopyState('idle');
        return navigator.clipboard.writeText(markdown).then(
          () => settle('copied'),
          // Clipboard refused: say nothing rather than raise an error for
          // something the manager can retry with one more click.
          () => setCopyState('idle'),
        );
      });
  };

  if (!digest) return null;

  const deltas = digest.deltas || {};
  const clearTime = digest.clearTime || {};
  // The scoping reference is a money reference and nothing else — it is a median
  // of medianCostUsd over a wider set of reports than this digest carries, so
  // there is no honest token version of it to show in its place.
  const scoping = showCost ? (digest.scoping || []) : [];
  const projects = digest.projects || [];
  const needs = digest.needs || [];
  const covered = digest.coveredMemberIds || [];
  const totalSpend = bucketTotal(digest.spendByImpact);
  const effort = effortByImpact(digest.items);
  const totalEffort = bucketTotal(effort);
  const cleared = Number(clearTime.cleared) || 0;
  const hasSpend = totalSpend > 0 || stats.total > 0;
  const boughtTitle = showCost
    ? `What did ${fmtUsd(totalSpend)} buy?`
    : totalEffort > 0
      ? `What did ${fmtTok(totalEffort)} buy?`
      : 'What the work produced';
  const hasUnblock = cleared > 0 && typeof clearTime.medianHours === 'number';
  const asOf = fmtSince(digest.createdAt);

  return (
    <section className="card team-story">
      <div className="ts-head">
        <div className="md-sec-title" style={{ marginBottom: 0 }}>Team story</div>
        <div className="ts-head-right">
          <button
            className="ts-copy"
            onClick={copyOnePager}
            disabled={copyState === 'busy'}
            title="Copy a forwardable summary of this window"
          >
            <Clipboard size={12} /> {COPY_LABEL[copyState]}
          </button>
          <span className="ts-window">{windowLabel}</span>
        </div>
      </div>

      {digest.headline && <p className="ts-headline">{digest.headline}</p>}

      {digest.allClear && visibleInsights.length === 0 && (
        <div className="ts-allclear">
          <CheckCircle2 size={16} className="ts-allclear-icon" />
          <p>
            Nothing needs you today — no aging blockers, nothing stalled, no churn worth a
            conversation.
          </p>
        </div>
      )}

      {visibleInsights.length > 0 && (
        <div className="ts-block">
          <div className="ts-block-title">{digest.allClear ? 'Worth a word' : 'Needs you now'}</div>
          <div className="ts-list">
            {visibleInsights.slice(0, 7).map((ins: any) => {
              const tick =
                ins.kind === 'unacknowledged-win' ? 'Mark as acknowledged' : 'Mark as handled';
              return (
                <div key={ins.key} className={'ts-ins ' + (INSIGHT_TONE[ins.kind] || 'ts-ins--calm')}>
                  {insightIcon(ins.kind, ins.severity)}
                  <div className="ts-ins-body">
                    <div className="ts-ins-title">{ins.title}</div>
                    {ins.detail && <div className="ts-ins-detail">{ins.detail}</div>}
                  </div>
                  {ins.action && <span className="ts-action">{ins.action}</span>}
                  <button
                    className="ts-tick"
                    onClick={() => markHandled(ins)}
                    title={tick}
                    aria-label={tick}
                  >
                    <Check size={12} />
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* With money off the two spend tiles go rather than converting: the digest
          holds no prior-window token figure, and a tile whose whole job is
          "versus last week" has nothing to say without one. */}
      {deltas.hasPrevious && (
        <div className="ts-tiles">
          {[
            { k: 'shipped', label: 'shipped', cur: deltas.shipped, prev: deltas.shippedPrev },
            { k: 'spend', label: 'spent', cur: deltas.spend, prev: deltas.spendPrev, money: true },
            // A drop in either of the next two is good news — hence `invert`.
            { k: 'blocked', label: 'blocked', cur: deltas.blocked, prev: deltas.blockedPrev, invert: true },
            { k: 'churn', label: 'on churn', cur: deltas.churnSpend, prev: deltas.churnSpendPrev, money: true, invert: true },
          ].filter((d: any) => showCost || !d.money).map((d: any) => (
            <div className="ts-tile" key={d.k}>
              <div className="ts-tile-v">{d.money ? fmtUsd(d.cur) : Number(d.cur) || 0}</div>
              <div className="ts-tile-k">{d.label}</div>
              <div className="ts-tile-d">
                <Delta
                  current={Number(d.cur) || 0}
                  previous={d.prev}
                  invert={d.invert}
                  money={d.money}
                />
              </div>
            </div>
          ))}
        </div>
      )}

      {needs.length > 0 && (
        <div className="ts-block">
          <div className="ts-block-title">From the digest</div>
          <div className="ts-list">
            {needs.slice(0, 5).map((need: any, i: number) => (
              <div className="ts-need" key={`${need.kind}-${i}`}>
                <span className={'ts-age ' + (NEED_TONE[need.kind] || 'ts-age--warn')}>
                  {fmtAgeHours(need.ageHours)}
                </span>
                <span className="ts-need-text">{need.text}</span>
                {need.action && <span className="ts-need-action">→ {need.action}</span>}
              </div>
            ))}
          </div>
        </div>
      )}

      {(hasSpend || projects.length > 0) && (
        <div className="ts-cols">
          {hasSpend && (
            <div className="ts-block">
              <div className="ts-block-title">{boughtTitle}</div>
              <ImpactBar
                buckets={showCost ? digest.spendByImpact : effort}
                fmt={showCost ? fmtUsd : fmtTok}
              />
              <div className="ts-note">
                {stats.shipped} of {stats.total} items shipped
                {stats.blocked > 0 ? ` · ${stats.blocked} blocked` : ''}
              </div>
            </div>
          )}

          {projects.length > 0 && (
            <div className="ts-block">
              <div className="ts-block-title">Projects across the team</div>
              {projects.slice(0, 5).map((p: any) => (
                <div className="ts-proj" key={p.name}>
                  <span className="ts-proj-name" title={p.name}>{p.name}</span>
                  <span className="ts-proj-meta">
                    {showCost ? `${fmtUsd(p.costUsd)} · ` : ''}
                    {p.shipped} shipped · {(p.memberIds || []).length} on it
                  </span>
                  <span
                    className={
                      'ts-trend ' +
                      (p.trend === 'churning' ? 'is-down' : p.trend === 'converging' ? 'is-up' : 'is-flat')
                    }
                  >
                    {p.trend === 'churning' ? '▼' : p.trend === 'converging' ? '▲' : '—'} {p.trend}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {(hasUnblock || scoping.length > 0) && (
        <div className="ts-cols ts-cols--rule">
          {hasUnblock && (
            <div className="ts-block">
              <div className="ts-block-title">Time to unblock</div>
              <div className="ts-note">
                How long the team waits — measured from when you clear them
              </div>
              <div className="ts-median">
                <span className="ts-median-v">{Math.round(clearTime.medianHours)}h</span>
                <span className="ts-note">median</span>
                {typeof clearTime.priorMedianHours === 'number' && (
                  <span className="ts-note">
                    <Delta
                      current={clearTime.medianHours}
                      previous={clearTime.priorMedianHours}
                      invert
                    />
                  </span>
                )}
              </div>
              <div className="ts-note">across {cleared} cleared</div>
            </div>
          )}

          {scoping.length > 0 && (
            <div className="ts-block">
              <div className="ts-block-title">What work like this costs</div>
              <div className="ts-note">
                Median spend on shipped work, by difficulty — use it to scope the next one
              </div>
              <div className="ts-scope">
                {scoping.map((row: any) => (
                  <div className="ts-scope-row" key={row.complexity}>
                    <span className="ts-scope-k">complexity {row.complexity}</span>
                    <span className="ts-dots" aria-hidden="true">
                      {[1, 2, 3, 4, 5].map((n) => (
                        <span key={n} className={'ts-dot' + (n <= row.complexity ? ' is-on' : '')} />
                      ))}
                    </span>
                    <span className="ts-scope-v">{fmtUsd(row.medianCostUsd)}</span>
                    <span className="ts-note">from {row.shipped} shipped</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      <div className="ts-foot">
        <Users size={12} />
        <span>
          {covered.length} member{covered.length === 1 ? '' : 's'} covered
          {asOf ? ` · as of ${asOf}` : ''}
        </span>
        {stats.churning && (
          <span className="ts-foot-warn">
            <AlertTriangle size={12} /> some items flagged churning
          </span>
        )}
      </div>
    </section>
  );
}
