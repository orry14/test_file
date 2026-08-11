// Time-window filtering, bucketing, and aggregation for usage records.
import type { TrailPoint } from '@ropeteam/contracts';

export const WINDOWS = [
  { key: 'today', label: 'Today' },
  { key: 'week', label: 'This Week' },
  { key: 'month', label: 'This Month' },
  { key: 'quarter', label: 'Quarter' },
  { key: 'year', label: 'Year' },
  { key: 'all', label: 'All Time' },
];

// Return the local-time start Date for a given window key.
export function windowStart(key: string, now = new Date()) {
  const d = new Date(now);
  switch (key) {
    case 'today':
      d.setHours(0, 0, 0, 0);
      return d;
    case 'week': {
      d.setHours(0, 0, 0, 0);
      const dow = (d.getDay() + 6) % 7; // Monday = 0
      d.setDate(d.getDate() - dow);
      return d;
    }
    case 'month':
      return new Date(now.getFullYear(), now.getMonth(), 1);
    case 'quarter': {
      const q = Math.floor(now.getMonth() / 3);
      return new Date(now.getFullYear(), q * 3, 1);
    }
    case 'year':
      return new Date(now.getFullYear(), 0, 1);
    case 'all':
    default:
      return new Date(0);
  }
}

// Fine-grained bucketing: dense series so short windows read minute-by-minute
// instead of a handful of coarse bars.
export function granularityMs(key: string) {
  switch (key) {
    case 'today': return 5 * 60e3;        // 5-minute buckets
    case 'week': return 30 * 60e3;        // 30-minute
    case 'month': return 3 * 3600e3;      // 3-hour
    case 'quarter': return 12 * 3600e3;   // half-day
    case 'year':
    case 'all':
    default: return 24 * 3600e3;          // daily
  }
}

export function granularityLabel(key: string) {
  switch (key) {
    case 'today': return '5 min';
    case 'week': return '30 min';
    case 'month': return '3 h';
    case 'quarter': return '12 h';
    default: return 'day';
  }
}

// Human label for a bucket timestamp, scaled to the window.
export function bucketLabel(ts: number | string | Date, key: string) {
  const d = new Date(ts);
  if (key === 'today') return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  if (key === 'week' || key === 'month') {
    return d.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  }
  return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

const emptyTotals = () => ({
  cost: 0,
  input: 0,
  output: 0,
  cacheWrite: 0,
  cacheRead: 0,
  totalTokens: 0,
  requests: 0,
});

function addRec(t: any, r: any) {
  t.cost += r.cost;
  t.input += r.input;
  t.output += r.output;
  t.cacheWrite += r.cacheWrite5m + r.cacheWrite1h;
  t.cacheRead += r.cacheRead;
  t.totalTokens += r.totalTokens;
  // A collapsed record stands for many responses (see compressOldRecords).
  t.requests += r.requests ?? 1;
}

// Main aggregation for a window. `inputs` (human typed prompts) is optional and
// bucketed onto the SAME time grid, so token output and human input share one
// axis — "what the AI produced" against "what the developer put in".
export function aggregate(records: any[], windowKey: string, now = new Date(), inputs: any[] = []) {
  const start = windowStart(windowKey, now);
  const startMs = start.getTime();
  const step = granularityMs(windowKey);

  const totals = emptyTotals();
  const input = { words: 0, chars: 0, prompts: 0 };
  const byModel: Record<string, any> = {};
  const byProject: Record<string, any> = {};
  const series = new Map();
  const pt = (bt) => {
    if (!series.has(bt)) series.set(bt, { ts: bt, bucket: bucketLabel(bt, windowKey), cost: 0, tokens: 0, requests: 0, words: 0, prompts: 0 });
    return series.get(bt);
  };

  for (const r of records) {
    if (!r.timestamp) continue;
    const dt = new Date(r.timestamp);
    if (dt.getTime() < startMs) continue;

    addRec(totals, r);

    (byModel[r.modelName] ||= { name: r.modelName, ...emptyTotals() });
    addRec(byModel[r.modelName], r);

    (byProject[r.project] ||= { name: r.project, ...emptyTotals() });
    addRec(byProject[r.project], r);

    const s = pt(Math.floor(dt.getTime() / step) * step);
    s.cost += r.cost;
    s.tokens += r.totalTokens;
    s.requests += r.requests ?? 1;
  }

  for (const inp of inputs || []) {
    if (!inp.timestamp) continue;
    const ms = new Date(inp.timestamp).getTime();
    if (ms < startMs) continue;
    input.words += inp.words || 0;
    input.chars += inp.chars || 0;
    input.prompts += 1;
    const s = pt(Math.floor(ms / step) * step);
    s.words += inp.words || 0;
    s.prompts += 1;
  }

  const seriesArr = [...series.values()].sort((a, b) => a.ts - b.ts);
  const modelArr = Object.values(byModel).sort((a, b) => b.cost - a.cost);
  const projectArr = Object.values(byProject).sort((a, b) => b.cost - a.cost);

  return { totals, input, series: seriesArr, models: modelArr, projects: projectArr, gran: granularityLabel(windowKey), start };
}

/**
 * Aggregate a synced team member's pre-bucketed `trail`/`dailyTrail` into the
 * SAME shape `aggregate()` returns, so the Analytics tab's chart JSX can
 * render either self (raw local records) or another member (already-bucketed
 * sync data) with no change to the JSX itself.
 *
 * No raw per-request records exist for another member — by design, only
 * Tier-1-safe aggregates ever leave their machine (see SYNC-PROTOCOL.md) — so
 * this works from what IS synced: `trail` (fine-grained, ~8 days of history)
 * for the short windows, `dailyTrail` (day-grained, the member's fuller
 * history) for the longer ones. Each trail point is already one complete
 * bucket, not a raw record, so there's no re-bucketing math here the way
 * `aggregate()` needs — just filtering to the window and reading through.
 *
 * Two fields `aggregate()` reports that trail data genuinely can't: a real
 * request count and a real prompt count (trail only carries token/cost/word
 * SUMS per bucket, not how many requests or prompts made them up). Both stay
 * 0 here rather than faking a number from bucket count — callers should not
 * show a "N requests" / "N prompts" sub-label for member data.
 */
export function aggregateTrail(trail: TrailPoint[] | null | undefined, dailyTrail: TrailPoint[] | null | undefined, windowKey: string, now = new Date()) {
  const start = windowStart(windowKey, now);
  const startMs = start.getTime();
  const useDaily = windowKey !== 'today' && windowKey !== 'week';
  const source = useDaily ? (dailyTrail || []) : (trail || []);

  const totals = emptyTotals();
  const input = { words: 0, chars: 0, prompts: 0 };
  const series = [];

  for (const p of source) {
    if (!p.t) continue;
    const ms = new Date(p.t).getTime();
    if (ms < startMs) continue;
    totals.cost += p.cost || 0;
    totals.totalTokens += p.tok || 0;
    input.words += p.words || 0;
    series.push({
      ts: ms, bucket: bucketLabel(ms, windowKey),
      cost: p.cost || 0, tokens: p.tok || 0, requests: 0, words: p.words || 0, prompts: 0,
    });
  }
  series.sort((a, b) => a.ts - b.ts);

  return {
    totals, input, series, models: [], projects: [],
    gran: useDaily ? 'day' : granularityLabel('week'),
    start,
  };
}

export function fmtUSD(n?: number | null) {
  if (n == null) return '$0.00';
  if (n >= 1000) return '$' + n.toLocaleString('en-US', { maximumFractionDigits: 0 });
  return '$' + n.toFixed(2);
}

export function fmtTokens(n?: number | null) {
  if (n == null) return '0';
  if (n >= 1e9) return (n / 1e9).toFixed(2) + 'B';
  if (n >= 1e6) return (n / 1e6).toFixed(1) + 'M';
  if (n >= 1e3) return (n / 1e3).toFixed(1) + 'K';
  return String(n);
}

export function fmtInt(n?: number | null) {
  return (n || 0).toLocaleString('en-US');
}

// Human duration between two ISO timestamps (or ms count).
export function fmtDuration(a: number | string, b?: string) {
  let ms = typeof a === 'number' ? a : (new Date(b).getTime() - new Date(a).getTime());
  if (!isFinite(ms) || ms < 0) return '';
  const m = Math.round(ms / 60000);
  if (m < 1) return '<1m';
  if (m < 60) return m + 'm';
  const h = Math.floor(m / 60);
  if (h < 24) return h + 'h' + (m % 60 ? ' ' + (m % 60) + 'm' : '');
  const d = Math.floor(h / 24);
  return d + 'd' + (h % 24 ? ' ' + (h % 24) + 'h' : '');
}
