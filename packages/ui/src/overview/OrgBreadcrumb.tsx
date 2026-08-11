import React from 'react';
import { ChevronRightIcon } from './icons.js';
import type { OverviewPerson } from './model.js';

/**
 * Path back up the drill-down. The leading crumb is always the top-level
 * view — someone at the top of what this viewer can see (no visible manager)
 * still needs a way back to "All teams".
 */
export const OrgBreadcrumb: React.FC<{
  chain: OverviewPerson[];
  current: OverviewPerson;
  onNavigate: (id: string | null) => void;
}> = ({ chain, current, onNavigate }) => (
  <nav className="flex flex-wrap items-center gap-2 n-p2 text-text-muted" aria-label="Breadcrumb">
    <button
      type="button"
      onClick={() => onNavigate(null)}
      className="text-text-secondary transition-colors hover:text-text-primary"
    >
      All teams
    </button>
    <ChevronRightIcon size={18} className="shrink-0 text-text-dim" />
    {chain.map((n) => (
      <React.Fragment key={n.id}>
        <button
          type="button"
          onClick={() => onNavigate(n.id)}
          className="text-text-secondary transition-colors hover:text-text-primary"
        >
          {n.name}
        </button>
        <ChevronRightIcon size={18} className="shrink-0 text-text-dim" />
      </React.Fragment>
    ))}
    <span className="n-p2 font-semibold text-text-primary">{current.name}</span>
  </nav>
);

export default OrgBreadcrumb;
