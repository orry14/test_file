import React from 'react';
import { Pill } from '@components/common';
import { usd } from '@utils/format';
import type { Anchor, DevSnapshot } from '@appTypes/models';

interface AnchorsProps {
  anchors: Anchor[];
  team: Record<string, DevSnapshot>;
}

export const Anchors: React.FC<AnchorsProps> = ({ anchors, team }) => (
  <div className="grid gap-3.5" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))' }}>
    {anchors.map((a) => {
      const dev = team[a.devId];
      const n = a.adoptedBy.length;
      return (
        <div key={a.sessionId} className="n-card card-glow-soft">
          <div className="flex items-center justify-between">
            <span className="n-h4 text-text-primary">{a.title}</span>
            <Pill tone="pink">{usd(a.costUsd)}</Pill>
          </div>
          <p className="n-p3 text-text-secondary my-2">{a.structure}</p>
          <div className="n-label-regular text-text-muted">
            {dev?.name} · {a.project} · adopted by {n} teammate{n === 1 ? '' : 's'}
          </div>
        </div>
      );
    })}
  </div>
);

export default Anchors;
