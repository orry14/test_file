import React from 'react';
import type { MemberStatus } from '@appTypes/models';
import { STATUS_META } from './statusMeta';

/** Dot + label per status — the single legend used across the heatmap and trend chart. */
export const StatusLegend: React.FC = () => (
  <div className="flex flex-wrap items-center gap-3">
    {(Object.keys(STATUS_META) as MemberStatus[]).map((status) => (
      <span key={status} className="inline-flex items-center gap-1.5 n-label-regular text-text-muted">
        <span
          className="h-2.5 w-2.5 rounded-sm"
          style={{ backgroundColor: STATUS_META[status].color, opacity: 0.85 }}
          aria-hidden
        />
        {STATUS_META[status].label}
      </span>
    ))}
  </div>
);
