import type { TrailPoint } from '@appTypes/models';

export const usd = (n: number, dec = false): string =>
  '$' + (dec ? (n || 0).toFixed(2) : Math.round(n || 0).toLocaleString('en-US'));

export const tok = (n: number): string => {
  n = n || 0;
  if (n >= 1e9) return (n / 1e9).toFixed(1) + 'B';
  if (n >= 1e6) return (n / 1e6).toFixed(0) + 'M';
  if (n >= 1e3) return (n / 1e3).toFixed(0) + 'K';
  return String(Math.round(n));
};

export function timeAgo(iso: string | null): string {
  if (!iso) return '—';
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 60) return 'just now';
  const m = s / 60;
  if (m < 60) return Math.round(m) + 'm ago';
  const h = m / 60;
  if (h < 24) return Math.round(h) + 'h ago';
  return Math.round(h / 24) + 'd ago';
}

/** Build a polyline point string for a 24h token sparkline. */
export function sparkPoints(trail: TrailPoint[], w = 100, h = 32, pad = 4): string {
  if (!trail || !trail.length) return '';
  const max = Math.max(...trail.map((p) => p.tok), 1);
  const n = trail.length;
  return trail
    .map((p, i) => {
      const x = n === 1 ? w / 2 : (i / (n - 1)) * w;
      const y = h - pad - (p.tok / max) * (h - 2 * pad);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');
}
