import React from 'react';
import { SourceDayPills } from './SourceDayPills';

export type SourceFilter = 'All' | 'Jira' | 'Bitbucket' | 'Email';
/** 1 = today only. */
export type DayRange = 1 | 7 | 14 | 30;
export type TeamFilter = string; // 'All' or one of the team names

interface DashboardFiltersProps {
  sourceFilter: SourceFilter;
  onSourceFilterChange: (value: SourceFilter) => void;
  days: DayRange;
  onDaysChange: (value: DayRange) => void;
}

/**
 * Source + time-range pills. Team scope is set globally by the header
 * TeamSwitcher (not here), and person search lives in PersonSearch.
 */
export const DashboardFilters: React.FC<DashboardFiltersProps> = ({
  sourceFilter,
  onSourceFilterChange,
  days,
  onDaysChange,
}) => {
  return (
    <div className="flex flex-wrap items-center gap-2.5">
      <SourceDayPills
        sourceFilter={sourceFilter}
        onSourceFilterChange={onSourceFilterChange}
        days={days}
        onDaysChange={onDaysChange}
      />
    </div>
  );
};
