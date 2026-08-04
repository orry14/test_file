import React, { useMemo, useState } from 'react';
import { Search, X } from 'lucide-react';
import { UserAvatar } from '../UserAvatar';
import {
  buildMembers,
  STATUS_META,
  STATUS_ORDER,
  teamColor,
  CORAL,
  SLATE,
  type CheckinStatus,
  type Member,
} from './TeamOverviewGraph';
import { withAlpha } from '@services/theme';

/** A clickable status filter pill with a live count. */
const FilterChip: React.FC<{
  active: boolean;
  color: string;
  label: string;
  count: number;
  onClick: () => void;
}> = ({ active, color, label, count, onClick }) => (
  <button
    type="button"
    onClick={onClick}
    className={
      'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 n-label-medium transition-colors ' +
      (active ? '' : 'border-white/10 text-text-secondary hover:text-text-primary')
    }
    style={active ? { borderColor: color, background: withAlpha(color, 0.12), color } : undefined}
  >
    <span className="h-2 w-2 rounded-full" style={{ background: color }} />
    {label}
    <span className={active ? 'opacity-80' : 'text-text-muted'}>{count}</span>
  </button>
);

export interface MemberCheckinTableProps {
  /** Pre-scoped roster (e.g. one manager's subtree). Defaults to the full org. */
  members?: Member[];
}

/**
 * Per-member check-in table — a section of its own, below the Team Overview
 * graph. One row per member across three columns (Member / Check-in / Working
 * on), sorted most-attention-first (blocked → needs-input → checking in →
 * checked in → idle), with a name/team search. Sample data, same source as the
 * graph. Scoped to whoever's page it's rendered on — a lead sees their own
 * team's check-ins, not the whole org's.
 */
export const MemberCheckinTable: React.FC<MemberCheckinTableProps> = ({ members: membersProp }) => {
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<CheckinStatus | 'all'>('all');
  // Whether the table has more columns to the right than fit on screen — drives
  // the edge fade below, since a mobile scrollbar is invisible until touched.
  const [scrollableRight, setScrollableRight] = useState(false);

  const rows = useMemo(
    () =>
      [...(membersProp ?? buildMembers())].sort(
        (a, b) =>
          STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status) ||
          a.name.localeCompare(b.name),
      ),
    [membersProp],
  );

  const q = search.trim().toLowerCase();
  // Search first — the chip counts reflect what the search matched.
  const searched = useMemo(
    () =>
      !q
        ? rows
        : rows.filter((m) => m.name.toLowerCase().includes(q) || m.team.toLowerCase().includes(q)),
    [rows, q],
  );

  const counts = useMemo(() => {
    const c: Partial<Record<string, number>> = {};
    searched.forEach((m) => (c[m.status] = (c[m.status] ?? 0) + 1));
    return c;
  }, [searched]);

  // Then the status chip narrows further.
  const filtered = useMemo(
    () => (statusFilter === 'all' ? searched : searched.filter((m) => m.status === statusFilter)),
    [searched, statusFilter],
  );

  return (
    <div className="flex flex-col gap-4 rounded-2xl border border-white/10 bg-white/[0.04] p-5 md:p-6">
      {/* Header + search */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="n-h4 text-text-primary">Today’s check-ins</h2>
          <p className="mt-0.5 n-label-regular text-text-muted">
            {rows.length} member{rows.length === 1 ? '' : 's'}, sorted by who needs a look first
          </p>
        </div>
        <div className="relative w-full sm:w-64">
          <Search
            size={15}
            className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-text-muted"
          />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search members…"
            aria-label="Search members"
            className="w-full rounded-lg border border-white/10 bg-white/5 py-2 pl-9 pr-8 n-p3 text-text-primary placeholder-text-dim focus:border-primary-border focus:outline-none"
          />
          {search && (
            <button
              type="button"
              onClick={() => setSearch('')}
              aria-label="Clear search"
              className="absolute right-2 top-1/2 grid h-6 w-6 -translate-y-1/2 place-items-center rounded-md text-text-muted hover:text-text-primary"
            >
              <X size={13} />
            </button>
          )}
        </div>
      </div>

      {/* Status filter chips (counts reflect the search) */}
      <div className="flex flex-wrap items-center gap-2">
        <FilterChip
          active={statusFilter === 'all'}
          color={SLATE}
          label="All"
          count={searched.length}
          onClick={() => setStatusFilter('all')}
        />
        {STATUS_ORDER.map((s) => (
          <FilterChip
            key={s}
            active={statusFilter === s}
            color={STATUS_META[s].color}
            label={STATUS_META[s].label}
            count={counts[s] ?? 0}
            onClick={() => setStatusFilter((cur) => (cur === s ? 'all' : s))}
          />
        ))}
      </div>

      <div className="relative">
        <div
          className="max-h-[540px] overflow-auto rounded-xl border border-white/10"
          onScroll={(e) => {
            const el = e.currentTarget;
            setScrollableRight(el.scrollWidth - el.clientWidth - el.scrollLeft > 4);
          }}
          ref={(el) => {
            // Re-check on mount/resize — a fresh table might already be
            // scrollable (narrow phone) with no scroll event fired yet.
            if (el) setScrollableRight(el.scrollWidth - el.clientWidth > 4);
          }}
        >
        {/* `table-fixed` + explicit widths: without them the columns resize to fit
            whatever the longest cell happens to be, so the same table looked
            different on every page it was scoped to. `min-w` keeps those fixed-
            width columns (e.g. the 104px status pill) from being squeezed
            narrower than their content on a phone, which used to overlap
            adjacent cells — the wrapper above scrolls this table horizontally
            instead, contained to this card rather than the whole page. */}
        <table className="w-full min-w-[560px] table-fixed border-collapse text-left">
          <thead>
            <tr className="border-b border-white/10 bg-white/[0.04]">
              <th className="w-[38%] px-4 py-2.5 n-label-semibold uppercase tracking-wide text-text-muted">
                Member
              </th>
              <th className="w-[22%] px-4 py-2.5 n-label-semibold uppercase tracking-wide text-text-muted">
                Check-in
              </th>
              <th className="w-[40%] px-4 py-2.5 n-label-semibold uppercase tracking-wide text-text-muted">
                Working on
              </th>
            </tr>
          </thead>
          <tbody>
            {filtered.map((m) => {
              const meta = STATUS_META[m.status];
              const working = m.status === 'blocked' ? (m.reason ?? '') : (m.work ?? '');
              return (
                <tr
                  key={m.id}
                  className="border-b border-white/[0.05] transition-colors last:border-0 hover:bg-white/[0.03]"
                >
                  <td className="px-4 py-2.5">
                    <div className="flex items-center gap-2.5">
                      {/* Profile photo when the member has one, otherwise the
                          two-letter initials chip — both wearing the team-colored
                          ring so the row still reads by team at a glance. */}
                      <UserAvatar
                        name={m.name}
                        avatarUrl={m.avatarUrl}
                        size={28}
                        ringColor={teamColor(m.team)}
                      />
                      {/* The name takes the slack, so every team chip lands on the
                          same edge instead of trailing whatever length the name is. */}
                      <span className="min-w-0 flex-1 truncate n-p3-medium text-text-primary">
                        {m.name}
                      </span>
                      <span
                        className="shrink-0 whitespace-nowrap rounded px-1.5 py-0.5 text-[10px] font-medium leading-none"
                        style={{ background: withAlpha(teamColor(m.team), 0.13), color: teamColor(m.team) }}
                      >
                        {m.team}
                      </span>
                    </div>
                  </td>
                  <td className="px-4 py-2.5">
                    {/* One width for every label ("Blocked" … "Needs input"), so the
                        pills read as a column rather than a ragged edge. */}
                    <span
                      className="inline-flex w-[104px] items-center gap-1.5 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium leading-none"
                      style={{ background: withAlpha(meta.color, 0.12), color: meta.color }}
                    >
                      <span
                        className="h-1.5 w-1.5 shrink-0 rounded-full"
                        style={{ background: meta.color }}
                      />
                      {meta.label}
                    </span>
                  </td>
                  <td className="px-4 py-2.5">
                    {/* Truncated, not wrapped — a long blocker reason used to spill onto
                        a second line and make that one row taller than the rest. */}
                    <span
                      className="block truncate n-p3 text-text-secondary"
                      title={working}
                      style={m.status === 'blocked' ? { color: CORAL } : undefined}
                    >
                      {working}
                    </span>
                  </td>
                </tr>
              );
            })}
            {filtered.length === 0 && (
              <tr>
                <td colSpan={3} className="px-4 py-8 text-center n-p3 text-text-muted">
                  No members match your search or filter.
                </td>
              </tr>
            )}
          </tbody>
        </table>
        </div>
        {/* Hints that there's more to the right — native scrollbars are
            invisible-until-touched on mobile, so without this the "Working
            on" column just looks cut off rather than a swipe away. */}
        {scrollableRight && (
          <div
            className="pointer-events-none absolute inset-y-0 right-0 w-8 rounded-r-xl"
            style={{
              background: 'linear-gradient(to right, transparent, var(--color-background))',
              opacity: 0.35,
            }}
          />
        )}
      </div>
    </div>
  );
};

export default MemberCheckinTable;
