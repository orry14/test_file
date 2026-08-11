import React from 'react';
import type { UsageWindow } from '@ropeteam/contracts';
import { fmtLeverage, fmtTokens } from '@ropeteam/core';
import { fmtInt, fmtUsd } from './format.js';

const GREEN = 'var(--success, #57a773)';
const ACCENT = 'var(--accent, #ececec)';
const AXIS = 'var(--text-secondary, #9b9b9b)';
const SERIES0 = '#adadad';

export const StatTile: React.FC<{
  label: string;
  value: string;
  color?: string;
  sub?: string;
  /** 'lg' is the headline KPI row size; Signals tiles stay 'md'. */
  size?: 'md' | 'lg';
}> = ({ label, value, color, sub, size = 'md' }) => (
  // min-width:0 is load-bearing: a grid item refuses to shrink below its
  // longest unbreakable word, and "orchestrating" spills through the border.
  <div className="rt-ana-tile">
    <p className="rt-ana-lab-rg rt-ana-tm">{label}</p>
    <p
      className={`rt-ana-tile-v ${size === 'lg' ? 'rt-ana-h1' : 'rt-ana-h3'}`}
      style={{
        color: color ?? undefined,
        // Numbers keep the full size; a long word steps down rather than
        // hyphenating mid-word.
        ...(value.length > 10 && size !== 'lg' ? { fontSize: 'clamp(15px, 2.4vw, 20px)' } : {}),
        overflowWrap: 'anywhere',
      }}
      title={value}
    >
      {value}
    </p>
    {sub && <p className="rt-ana-tile-sub rt-ana-lab-rg rt-ana-td">{sub}</p>}
  </div>
);

/**
 * The four headline tiles for the selected window. The headline is effort:
 * with dollars off, tokens take the lead tile outright — the row never opens
 * a hole where spend was.
 */
export const KpiTiles: React.FC<{
  window: UsageWindow | undefined;
  windowLabel: string;
  showCost: boolean;
}> = ({ window: w, windowLabel, showCost }) => {
  if (!w) {
    // quarter/year/all only exist once the desktop app syncs them — an honest
    // message rather than tiles quietly reading "$0".
    return <p className="rt-ana-p3 rt-ana-tm">No {windowLabel.toLowerCase()} totals for them yet.</p>;
  }
  return (
    <div className="rt-ana-tiles">
      {showCost ? (
        <>
          <StatTile
            size="lg"
            label="Total cost"
            value={fmtUsd(w.cost)}
            color={GREEN}
            sub={`${fmtInt(w.requests)} requests`}
          />
          <StatTile
            size="lg"
            label="AI tokens out"
            value={fmtTokens(w.tokens)}
            color={ACCENT}
            sub={
              typeof w.outputTokens === 'number' ? `Output ${fmtTokens(w.outputTokens)}` : undefined
            }
          />
        </>
      ) : (
        <>
          <StatTile
            size="lg"
            label="Total tokens"
            value={fmtTokens(w.tokens)}
            color={GREEN}
            sub={`${fmtInt(w.requests)} requests`}
          />
          <StatTile
            size="lg"
            label="Output tokens"
            value={fmtTokens(w.outputTokens ?? 0)}
            color={ACCENT}
            sub={
              typeof w.inputTokens === 'number' ? `Input ${fmtTokens(w.inputTokens)}` : undefined
            }
          />
        </>
      )}
      <StatTile
        size="lg"
        label="Words typed"
        value={fmtInt(w.words)}
        color={SERIES0}
        sub={`${fmtInt(w.prompts)} prompts`}
      />
      <StatTile
        size="lg"
        label="Leverage"
        value={w.words ? fmtLeverage(w.tokens / w.words) : '—'}
        color={AXIS}
        sub="AI tokens per word typed"
      />
    </div>
  );
};

export default KpiTiles;
