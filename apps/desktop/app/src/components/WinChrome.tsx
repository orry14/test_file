import React from 'react';
import { fmtUSD, fmtTokens, fmtInt } from '../lib/aggregate';
import { useShowCost } from '../lib/cost';

export const MODEL_COLORS = ['#adadad', '#8a8a8a', '#676767', '#4f4f4f', '#c9c9c9', '#dcdcdc', '#5b5b5b'];
export const TOKEN_COLORS = { input: '#adadad', output: '#8a8a8a', cacheWrite: '#676767', cacheRead: '#4f4f4f' };

export function CostTooltip({ active, payload }: { active?: boolean; payload?: any[] }) {
  // Above the early return — the hook has to run on every render of this
  // component, including the ones where there is nothing to draw.
  const showCost = useShowCost();
  if (!active || !payload || !payload.length) return null;
  const p = payload[0].payload;
  return (
    <div className="tooltip">
      <div className="tt-b">{p.bucket}</div>
      <div className="tt-row">Tokens: {fmtTokens(p.tokens)}</div>
      <div className="tt-row">Requests: {fmtInt(p.requests)}</div>
      {showCost && <div className="tt-row">Cost: {fmtUSD(p.cost)}</div>}
    </div>
  );
}

export function KPICard({ label, value, sub, color, flash }: { label: React.ReactNode; value: React.ReactNode; sub?: React.ReactNode; color?: string; flash?: boolean }) {
  return (
    <div className={'card kpi' + (flash ? ' flash' : '')}>
      <div className="k-label">{color && <span className="k-badge" style={{ background: color }} />}{label}</div>
      <div className="k-value">{value}</div>
      {sub && <div className="k-sub">{sub}</div>}
    </div>
  );
}

// Header shared by the secondary (Analytics / Feed / Settings) windows.
// `live={false}` swaps the pulsing dot for a plain provenance string — a
// member whose app has never synced isn't live, and saying so beats a green
// dot next to "—".
export function WinHeader({ title, subtitle, updatedStr, onRefresh, actions, live = true, eyebrow }: { title: React.ReactNode; subtitle?: React.ReactNode; updatedStr?: string | null; onRefresh?: () => void; actions?: React.ReactNode; live?: boolean; eyebrow?: React.ReactNode }) {
  return (
    <header className="win-header">
      <div className="wh-title">
        {eyebrow && <p className="wh-eyebrow">{eyebrow}</p>}
        <div className="wh-titlerow">
          <h1>{title}</h1>
        </div>
        {subtitle && <p>{subtitle}</p>}
      </div>
      <div className="status">
        {live && updatedStr && <span className="live-dot" />}
        {updatedStr ? (live ? `Live · ${updatedStr}` : updatedStr) : null}
        {actions}
        {onRefresh && <button className="refresh-btn" onClick={onRefresh}>Refresh now</button>}
      </div>
    </header>
  );
}
