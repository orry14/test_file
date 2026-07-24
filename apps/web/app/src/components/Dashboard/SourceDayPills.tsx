import React from 'react';
import { PillGroup } from './PillGroup';
import type { SourceFilter, DayRange } from './DashboardFilters';

const SOURCE_FILTERS: SourceFilter[] = ['All', 'Jira', 'Bitbucket', 'Email'];
const DAY_RANGES: DayRange[] = [1, 7, 14, 30];
export const dayRangeLabel = (d: DayRange): string => (d === 1 ? 'Today' : `${d}d`);
const SOURCE_LABEL: Record<SourceFilter, string> = { All: 'All', Jira: 'Jira', Bitbucket: 'Bitbucket', Email: 'Gmail' };

interface SourceDayPillsProps {
  sourceFilter: SourceFilter;
  onSourceFilterChange: (value: SourceFilter) => void;
  days: DayRange;
  onDaysChange: (value: DayRange) => void;
}

/** Source + time-range pills as one unit — used in the Overview filter row. */
export const SourceDayPills: React.FC<SourceDayPillsProps> = ({
  sourceFilter,
  onSourceFilterChange,
  days,
  onDaysChange,
}) => (
  <>
    <PillGroup
      options={SOURCE_FILTERS.map((s) => ({ key: s, label: SOURCE_LABEL[s] }))}
      active={sourceFilter}
      onChange={onSourceFilterChange}
    />
    <PillGroup
      options={DAY_RANGES.map((d) => ({ key: d, label: dayRangeLabel(d) }))}
      active={days}
      onChange={onDaysChange}
    />
  </>
);

export default SourceDayPills;
