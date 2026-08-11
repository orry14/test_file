import React from 'react';
import type { IngestSource, SourceDayStatus } from '@appTypes/models';

interface SourceCountRowProps {
  sources: Partial<Record<IngestSource, SourceDayStatus>>;
  sourcesToShow?: IngestSource[];
}

const DEFAULT_SOURCES: IngestSource[] = ['Jira', 'Bitbucket', 'Email'];

/** Compact "2 tickets · Jira" style chips — the actual volume behind a person's status. */
export const SourceCountRow: React.FC<SourceCountRowProps> = ({
  sources,
  sourcesToShow = DEFAULT_SOURCES,
}) => {
  const active = sourcesToShow.filter((s) => sources[s]);
  if (active.length === 0) return null;

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      {active.map((source) => {
        const entry = sources[source] as SourceDayStatus;
        return (
          <span key={source} className="n-label-regular text-text-secondary">
            <span className="n-label-medium text-text-primary">{entry.count}</span>{' '}
            {entry.unit}
            {entry.count !== 1 ? 's' : ''}
            {entry.secondaryCount !== undefined && (
              <>
                {' '}
                (<span className="n-label-medium text-text-primary">{entry.secondaryCount}</span>{' '}
                {entry.secondaryUnit}
                {entry.secondaryCount !== 1 ? 's' : ''})
              </>
            )}{' '}
            <span className="text-text-muted">· {source}</span>
          </span>
        );
      })}
    </div>
  );
};

export default SourceCountRow;
