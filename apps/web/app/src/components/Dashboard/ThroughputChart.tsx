import React, { useMemo, useRef, useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';

/**
 * Throughput over time — an interactive spline area chart above the bar graph.
 * Three streams (Bitbucket commits / Jira tickets / email tasks) with gradient
 * fills + micro-glow, Day/Week toggle, per-member filter, pulsing crimson rings
 * on blocked days, and a hover tooltip. Sample data until live feeds are wired.
 */

/** Reads a theme CSS var at runtime — SVG `fill`/`stroke` props are plain JS
 *  values and can't reference Tailwind utility classes, so this is how the
 *  palette stays token-backed. */
const cssVar = (name: string, fallback: string): string =>
  (typeof document !== 'undefined'
    ? getComputedStyle(document.documentElement).getPropertyValue(name).trim()
    : '') || fallback;

// Real napster-theme-6 tokens only (no chart-*/coral — those aren't part of
// the canonical palette, see Foundation_Napster/napster-theme 6/references).
type SeriesKey = 'bitbucket' | 'jira' | 'email';
const SERIES: { k: SeriesKey; label: string; color: string }[] = [
  { k: 'bitbucket', label: 'Bitbucket commits', color: cssVar('--color-tag-blue', '#5da2ff') },
  { k: 'jira', label: 'Jira Tickets', color: cssVar('--color-tag-purple', '#A855F7') },
  { k: 'email', label: 'Email Tasks', color: cssVar('--color-success', '#10b981') },
];
const CRIMSON = cssVar('--color-error', '#ef4444');

const MEMBERS = [
  { name: 'All Team Members (36)', f: 1, seed: 1 },
  { name: 'Aisha Khan', f: 0.14, seed: 11 },
  { name: 'Rohan Mehta', f: 0.12, seed: 23 },
  { name: 'Maya Patel', f: 0.1, seed: 31 },
  { name: 'Leo Alvarez', f: 0.13, seed: 42 },
  { name: 'Nia Gupta', f: 0.11, seed: 55 },
  { name: 'Kai Suzuki', f: 0.09, seed: 67 },
];
const BLOCK: Record<number, { day: number[]; week: number[] }> = {
  0: { day: [9, 4], week: [6] },
  1: { day: [7], week: [3] },
  3: { day: [10, 5], week: [7] },
  5: { day: [8], week: [4] },
};

const W = 960;
const H = 340;
const pL = 18;
const pR = 18;
const pT = 24;
const pB = 16;

const rng = (n: number) => {
  const x = Math.sin(n * 127.1 + 31.7) * 43758.5453;
  return x - Math.floor(x);
};
const ser = (seed: number, len: number, b: number, amp: number) =>
  Array.from({ length: len }, (_, i) => {
    const w = Math.sin(i * 0.55 + seed * 1.3);
    return Math.max(0, Math.round(b + amp * w + amp * 0.7 * (rng(seed * 7 + i) - 0.5) * 2));
  });
const xAt = (i: number, len: number) => pL + (i * (W - pL - pR)) / (len - 1);
const yAt = (v: number, max: number) => pT + (1 - v / max) * (H - pT - pB);

/** Catmull-Rom → cubic-bezier spline path through the points. */
const spline = (pts: { x: number; y: number }[]) => {
  if (pts.length < 2) return '';
  let d = `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i - 1] || pts[i];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[i + 2] || p2;
    const t = 0.16;
    const c1x = p1.x + (p2.x - p0.x) * t;
    const c1y = p1.y + (p2.y - p0.y) * t;
    const c2x = p2.x - (p3.x - p1.x) * t;
    const c2y = p2.y - (p3.y - p1.y) * t;
    d += ` C ${c1x.toFixed(1)} ${c1y.toFixed(1)} ${c2x.toFixed(1)} ${c2y.toFixed(1)} ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`;
  }
  return d;
};

export const ThroughputChart: React.FC = () => {
  const [view, setView] = useState<'day' | 'week'>('day');
  const [mi, setMi] = useState(0);
  const [hidden, setHidden] = useState<Partial<Record<SeriesKey, boolean>>>({});
  const [dd, setDd] = useState(false);
  const [hover, setHover] = useState<{ idx: number; x: number; h: number } | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);

  const len = view === 'day' ? 14 : 10;
  const data = useMemo<Record<SeriesKey, number[]>>(() => {
    const m = MEMBERS[mi];
    const mul = view === 'week' ? 5 : 1;
    return {
      bitbucket: ser(m.seed + 1, len, 42 * m.f * mul, 16 * m.f * mul),
      jira: ser(m.seed + 2, len, 30 * m.f * mul, 12 * m.f * mul),
      email: ser(m.seed + 3, len, 22 * m.f * mul, 9 * m.f * mul),
    };
  }, [mi, view, len]);

  const labels = useMemo(() => {
    const out: string[] = [];
    if (view === 'day') {
      for (let i = 0; i < len; i++) {
        const d = new Date();
        d.setDate(d.getDate() - (len - 1 - i));
        out.push(d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }));
      }
    } else {
      for (let j = 0; j < len; j++) out.push(j === len - 1 ? 'This wk' : `${len - 1 - j}w`);
    }
    return out;
  }, [view, len]);

  const blockedIdx = (BLOCK[mi]?.[view] ?? []).filter((i) => i < len);
  const vis = SERIES.filter((s) => !hidden[s.k]);
  const max = Math.max(1, ...vis.flatMap((s) => data[s.k])) * 1.18;
  const base = H - pB;

  const onMove = (e: React.MouseEvent) => {
    const svg = svgRef.current;
    if (!svg) return;
    const r = svg.getBoundingClientRect();
    const sc = r.width / W;
    const vbx = (e.clientX - r.left) / sc;
    let idx = Math.round((vbx - pL) / ((W - pL - pR) / (len - 1)));
    idx = Math.max(0, Math.min(len - 1, idx));
    const x = Math.max(120, Math.min(xAt(idx, len) * sc, r.width - 120));
    setHover({ idx, x, h: base * sc });
  };

  const toggle = (k: SeriesKey) => {
    if (!hidden[k] && vis.length <= 1) return; // keep at least one stream
    setHidden((h) => ({ ...h, [k]: !h[k] }));
  };

  return (
    <div className="flex flex-col gap-4 rounded-2xl border border-white/10 bg-white/[0.04] p-5 md:p-6">
      {/* Header + glassmorphic pill */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="eyebrow">Throughput over time</p>
          <h2 className="n-h4 mt-0.5 text-text-primary">What the team is shipping</h2>
        </div>
        <div className="flex items-center gap-2 rounded-full border border-white/10 bg-white/[0.05] p-1.5 backdrop-blur">
          <div className="flex rounded-full bg-black/30 p-0.5">
            {(['day', 'week'] as const).map((v) => (
              <button
                key={v}
                type="button"
                onClick={() => setView(v)}
                className={
                  'rounded-full px-3.5 py-1.5 n-label-medium transition-colors ' +
                  (view === v ? 'bg-white/10 text-text-primary' : 'text-text-secondary hover:text-text-primary')
                }
              >
                {v === 'day' ? 'Day View' : 'Week View'}
              </button>
            ))}
          </div>
          <div className="relative">
            <button
              type="button"
              onClick={() => setDd((o) => !o)}
              className="flex items-center gap-2 rounded-full border border-white/10 bg-black/30 px-3 py-1.5 n-label-medium text-text-primary transition-colors hover:border-white/25"
            >
              {MEMBERS[mi].name}
              <ChevronDown size={14} className="text-text-muted" />
            </button>
            {dd && (
              <>
                <div className="fixed inset-0 z-10" onClick={() => setDd(false)} />
                <div className="glass-dropdown absolute right-0 top-full z-20 mt-1.5 min-w-[220px] rounded-xl p-1.5">
                  {MEMBERS.map((m, i) => (
                    <button
                      key={m.name}
                      type="button"
                      onClick={() => {
                        setMi(i);
                        setDd(false);
                      }}
                      className="flex w-full items-center justify-between gap-3 rounded-lg px-3 py-2 text-left n-p3 text-text-primary transition-colors hover:bg-white/5"
                    >
                      {m.name}
                      {mi === i && <Check size={14} style={{ color: SERIES[0].color }} />}
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
        </div>
      </div>

      {/* Legend — click to isolate a stream */}
      <div className="flex flex-wrap gap-2">
        {SERIES.map((s) => {
          const total = data[s.k].reduce((a, b) => a + b, 0);
          return (
            <button
              key={s.k}
              type="button"
              onClick={() => toggle(s.k)}
              className={
                'inline-flex items-center gap-2 rounded-lg border border-white/10 bg-white/[0.02] px-3 py-1.5 n-label-medium transition-opacity ' +
                (hidden[s.k] ? 'opacity-40' : '')
              }
            >
              <span
                className="h-2.5 w-2.5 rounded-[3px]"
                style={{ background: s.color, boxShadow: `0 0 10px ${s.color}` }}
              />
              <span className="text-text-primary">{s.label}</span>
              <span className="text-text-muted">{total}</span>
            </button>
          );
        })}
      </div>

      {/* Plot */}
      <div className="relative" onMouseMove={onMove} onMouseLeave={() => setHover(null)}>
        <svg
          ref={svgRef}
          viewBox={`0 0 ${W} ${H}`}
          preserveAspectRatio="xMidYMid meet"
          className="block h-auto w-full overflow-visible"
          role="img"
          aria-label="Spline area chart of Bitbucket commits, Jira tickets and email tasks over time"
        >
          <defs>
            {SERIES.map((s) => (
              <linearGradient key={s.k} id={`tc_${s.k}`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0" stopColor={s.color} stopOpacity="0.34" />
                <stop offset="1" stopColor={s.color} stopOpacity="0" />
              </linearGradient>
            ))}
            <filter id="tc_glow" x="-30%" y="-30%" width="160%" height="160%">
              <feGaussianBlur stdDeviation="3.2" result="b" />
              <feMerge>
                <feMergeNode in="b" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>
          </defs>

          {/* gridlines */}
          {[0, 1, 2, 3].map((g) => {
            const gy = pT + (g * (H - pT - pB)) / 3;
            return (
              <line
                key={g}
                x1={pL}
                y1={gy}
                x2={W - pR}
                y2={gy}
                stroke="rgba(148,163,184,.10)"
                strokeWidth={1}
              />
            );
          })}

          {/* series areas + lines */}
          {vis.map((s) => {
            const pts = data[s.k].map((v, i) => ({ x: xAt(i, len), y: yAt(v, max) }));
            const line = spline(pts);
            const area = `${line} L ${pts[len - 1].x.toFixed(1)} ${base} L ${pts[0].x.toFixed(1)} ${base} Z`;
            return (
              <g key={s.k}>
                <path d={area} fill={`url(#tc_${s.k})`} />
                <path
                  d={line}
                  fill="none"
                  stroke={s.color}
                  strokeWidth={2.6}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  filter="url(#tc_glow)"
                />
              </g>
            );
          })}

          {/* blocked pulsing rings on the Jira point (bottleneck) */}
          {blockedIdx.map((i) => {
            const cx = xAt(i, len);
            const cy = yAt(data.jira[i], max);
            return (
              <g key={`blk${i}`}>
                <circle cx={cx} cy={cy} r={4.5} fill={CRIMSON} />
                <circle cx={cx} cy={cy} r={4.5} fill="none" stroke={CRIMSON} strokeWidth={2}>
                  <animate attributeName="r" from="5" to="17" dur="1.7s" repeatCount="indefinite" />
                  <animate attributeName="opacity" from="0.85" to="0" dur="1.7s" repeatCount="indefinite" />
                </circle>
              </g>
            );
          })}

          {/* hover guide + markers */}
          {hover && (
            <g>
              <line
                x1={xAt(hover.idx, len)}
                y1={pT}
                x2={xAt(hover.idx, len)}
                y2={base}
                stroke="rgba(226,232,240,.28)"
                strokeWidth={1}
                strokeDasharray="3 3"
              />
              {vis.map((s) => (
                <circle
                  key={s.k}
                  cx={xAt(hover.idx, len)}
                  cy={yAt(data[s.k][hover.idx], max)}
                  r={5.5}
                  fill={cssVar('--color-surface', '#0a0a0a')}
                  stroke={s.color}
                  strokeWidth={2.6}
                />
              ))}
            </g>
          )}
        </svg>

        {/* hover tooltip */}
        {hover && (
          <div
            className="glass-dropdown pointer-events-none absolute z-30 min-w-[188px] -translate-x-1/2 rounded-xl p-3"
            style={{ left: hover.x, top: 6 }}
          >
            <p className="n-label-semibold uppercase tracking-wide text-text-muted">
              {labels[hover.idx]}
              {view === 'week' ? ' · week' : ''}
            </p>
            <div className="mt-2 flex flex-col gap-1.5">
              {vis.map((s) => (
                <div key={s.k} className="flex items-center justify-between gap-4">
                  <span className="inline-flex items-center gap-2 n-label-regular text-text-secondary">
                    <span
                      className="h-2 w-2 rounded-[2px]"
                      style={{ background: s.color, boxShadow: `0 0 8px ${s.color}` }}
                    />
                    {s.label}
                  </span>
                  <span className="n-label-medium" style={{ color: s.color }}>
                    {data[s.k][hover.idx]}
                  </span>
                </div>
              ))}
            </div>
            {blockedIdx.includes(hover.idx) && (
              <div
                className="mt-2 flex items-center gap-2 rounded-lg px-2.5 py-1.5 n-label-regular"
                style={{
                  color: CRIMSON,
                  background: 'rgba(251,59,107,.12)',
                  border: '1px solid rgba(251,59,107,.3)',
                }}
              >
                <span className="h-1.5 w-1.5 rounded-full" style={{ background: CRIMSON }} />
                Blocked task — bottleneck active
              </div>
            )}
          </div>
        )}
      </div>

      {/* x-axis labels (thinned on day view) */}
      <div className="flex justify-between px-0.5">
        {labels.map((t, i) => {
          const showLabel = view === 'week' || i % 2 === 0 || i === len - 1;
          return (
            <span key={i} className="n-label-regular text-text-muted">
              {showLabel ? t : ''}
            </span>
          );
        })}
      </div>
    </div>
  );
};

export default ThroughputChart;
