import React from 'react';
import { Link } from 'react-router-dom';
import { ChevronRight } from 'lucide-react';
import type { OrgNode } from '@data/orgHierarchy';

/**
 * Path back to the top of whoever's dashboard you started from — the
 * drill-down's substitute for "seeing the whole tree at once". Each crumb
 * jumps straight back to that person's own overview page.
 */
export const OrgBreadcrumb: React.FC<{ chain: OrgNode[]; current: OrgNode }> = ({ chain, current }) => (
  <nav className="flex flex-wrap items-center gap-2 n-p2 text-text-muted" aria-label="Breadcrumb">
    {chain.map((n) => (
      <React.Fragment key={n.id}>
        <Link
          to={`/overview/${n.id}`}
          className="text-text-secondary transition-colors hover:text-text-primary"
        >
          {n.name}
        </Link>
        <ChevronRight size={18} className="shrink-0 text-text-dim" />
      </React.Fragment>
    ))}
    <span className="n-p2 font-semibold text-text-primary">{current.name}</span>
  </nav>
);

export default OrgBreadcrumb;
