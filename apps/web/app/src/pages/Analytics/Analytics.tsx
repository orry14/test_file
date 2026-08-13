import React, { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, ListChecks, Search, TrendingUp, X, Zap, type LucideIcon } from 'lucide-react';
import clsx from 'clsx';
import { Select, type SelectOption } from '@components/Select';
import { UserAvatar } from '@components/UserAvatar';
import {
  STATUS_META,
  STATUS_ORDER,
  fmtTokens,
  teamColor,
  type CheckinStatus,
  type TeamKey,
} from '@components/Dashboard/TeamOverviewGraph';
import { timeAgo } from '@components/Dashboard/statusMeta';
import { MEMBER_ROLES, type AnalyticsMember } from '@data/analyticsMembers';
import { useOrgSource } from '@data/orgSource';
import { withAlpha } from '@services/theme';

/**
 * Analytics — the member roster as cards, with the filters a manager actually
 * reaches for: who's blocked, which team, which role, where the check-ins are.
 *
 * People come from @data/orgSource: real rows in real mode, the demo fixture in
 * demo mode. This page used to render the fixture's ~52 invented people in both
 * modes — on real, that meant a roster of strangers sitting on top of the real
 * backend. Clicking a card opens that member's page at /analytics/:memberId.
 */

const ALL = 'all';

type SortKey = 'blocked' | 'consumption' | 'closure' | 'openItems' | 'name' | 'lastCheckIn';

const SORT_OPTIONS: SelectOption[] = [
  { value: 'blocked', label: 'Needs help first' },
  { value: 'consumption', label: 'Consumption (high → low)' },
  { value: 'closure', label: 'Closure rate (low → high)' },
  { value: 'openItems', label: 'Open items (most first)' },
  { value: 'lastCheckIn', label: 'Least recently checked in' },
  { value: 'name', label: 'Name (A → Z)' },
];

const ROLE_OPTIONS: SelectOption[] = [
  { value: ALL, label: 'All roles' },
  ...MEMBER_ROLES.map((r) => ({ value: r, label: r })),
];

const STATUS_OPTIONS: SelectOption[] = [
  { value: ALL, label: 'All statuses' },
  ...STATUS_ORDER.map((s) => ({ value: s, label: STATUS_META[s].label })),
];

export const Analytics: React.FC = () => {
  const [query, setQuery] = useState('');
  const [team, setTeam] = useState<string>(ALL);
  const [role, setRole] = useState<string>(ALL);
  const [status, setStatus] = useState<string>(ALL);
  const [blockedOnly, setBlockedOnly] = useState(false);
  const [sort, setSort] = useState<SortKey>('blocked');

  const isFiltered = query !== '' || team !== ALL || role !== ALL || status !== ALL || blockedOnly;

  const clearFilters = () => {
    setQuery('');
    setTeam(ALL);
    setRole(ALL);
    setStatus(ALL);
    setBlockedOnly(false);
  };

  const org = useOrgSource();
  // Real rows in real mode, the demo fixture in demo mode. This page used to
  // render ~52 invented people regardless of which backend it was talking to.
  const source = org.analytics;

  // The team filter's options are whatever teams actually exist in the data —
  // real teams in real mode — not a fixed list of six names only the fixture has.
  const teamOptions = useMemo<SelectOption[]>(() => {
    const names = new Set<string>();
    for (const m of source) for (const t of m.teams) names.add(t);
    return [
      { value: ALL, label: 'All teams' },
      ...[...names].sort().map((t) => ({ value: t, label: t })),
    ];
  }, [source]);

  const members = useMemo(() => {
    const q = query.trim().toLowerCase();
    const rows = source.filter((m) => {
      if (blockedOnly && !m.blocked) return false;
      // Match every team someone's on, not just their home team — a director
      // who oversees three teams should show up under all three.
      if (team !== ALL && !m.teams.includes(team as TeamKey)) return false;
      if (role !== ALL && m.role !== role) return false;
      if (status !== ALL && m.status !== status) return false;
      if (
        q &&
        !m.name.toLowerCase().includes(q) &&
        !m.email.toLowerCase().includes(q) &&
        !m.currentTask.toLowerCase().includes(q)
      )
        return false;
      return true;
    });

    const byName = (a: AnalyticsMember, b: AnalyticsMember) => a.name.localeCompare(b.name);
    return [...rows].sort((a, b) => {
      switch (sort) {
        case 'blocked':
          // Blocked first, longest-stuck at the top; then everyone else by name.
          if (a.blocked !== b.blocked) return a.blocked ? -1 : 1;
          if (a.blocked && b.blocked)
            return (b.blockedForDays ?? 0) - (a.blockedForDays ?? 0) || byName(a, b);
          return byName(a, b);
        case 'consumption':
          return b.tokens - a.tokens;
        case 'closure':
          return a.closure - b.closure || byName(a, b);
        case 'openItems':
          return b.openActionItems - a.openActionItems || byName(a, b);
        case 'lastCheckIn':
          return Date.parse(a.lastCheckIn) - Date.parse(b.lastCheckIn);
        case 'name':
        default:
          return byName(a, b);
      }
    });
  }, [source, query, team, role, status, blockedOnly, sort]);

  const blockedCount = members.filter((m) => m.blocked).length;

  return (
    <div className="flex flex-col gap-6">
      {/* Page header */}
      <div className="flex flex-col gap-1">
        <p className="eyebrow">Analytics</p>
        <h1 className="h-title text-text-primary">Read the room.</h1>
        <p className="n-p2 mt-1 text-text-secondary">
          Every member, how their day is actually going — filter down to who could use a hand.{' '}
          <span className="text-text-muted">
            {members.length} of {source.length} shown
            {blockedCount > 0 && `, ${blockedCount} blocked`}.
          </span>
        </p>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-2.5 rounded-2xl border border-white/10 bg-white/5 p-3">
        {/* Search — name, email, or what they're working on */}
        <div className="relative min-w-[220px] flex-1">
          <Search
            size={15}
            className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-text-muted"
          />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search name, email, or current work…"
            aria-label="Search members"
            className="w-full rounded-xl border border-white/10 bg-white/5 py-2.5 pl-10 pr-9 text-sm text-text-primary placeholder:text-text-muted transition-all hover:bg-white/[0.08] focus:border-primary-border focus:outline-none"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              aria-label="Clear search"
              className="absolute right-3 top-1/2 -translate-y-1/2 text-text-muted transition-colors hover:text-text-primary"
            >
              <X size={14} />
            </button>
          )}
        </div>

        <Select value={team} onChange={setTeam} options={teamOptions} ariaLabel="Filter by team" className="w-[150px]" />
        <Select value={role} onChange={setRole} options={ROLE_OPTIONS} ariaLabel="Filter by role" className="w-[150px]" />
        <Select value={status} onChange={setStatus} options={STATUS_OPTIONS} ariaLabel="Filter by check-in status" className="w-[165px]" />
        <Select
          value={sort}
          onChange={(v) => setSort(v as SortKey)}
          options={SORT_OPTIONS}
          ariaLabel="Sort members"
          className="w-[215px]"
        />

        {/* Blocked-only — the one filter that gets its own switch */}
        <button
          type="button"
          onClick={() => setBlockedOnly((b) => !b)}
          aria-pressed={blockedOnly}
          className={clsx(
            'inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3.5 py-2.5 text-xs font-medium transition-colors',
            blockedOnly
              ? 'border-error-border bg-error-bg text-error'
              : 'border-white/10 bg-white/5 text-text-secondary hover:bg-white/[0.08] hover:text-text-primary',
          )}
        >
          <AlertTriangle size={14} />
          Blocked only
        </button>

        {isFiltered && (
          <button
            type="button"
            onClick={clearFilters}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-full px-3 py-2.5 text-xs font-medium text-text-muted transition-colors hover:text-text-primary"
          >
            <X size={14} />
            Clear
          </button>
        )}
      </div>

      {/* Member cards */}
      {members.length === 0 ? (
        <div className="grid place-items-center rounded-2xl border border-white/10 bg-white/5 p-12 text-center">
          <p className="n-p2 text-text-secondary">No one matches these filters.</p>
          <button
            type="button"
            onClick={clearFilters}
            className="mt-4 inline-flex h-10 items-center justify-center rounded-xl border border-white/10 bg-white/5 px-4 text-sm font-semibold text-text-primary transition-colors hover:bg-white/10"
          >
            Clear filters
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          {members.map((member) => (
            <MemberCard key={member.id} member={member} />
          ))}
        </div>
      )}

      <p className="text-xs text-text-muted">
        Process and team health — never individual productivity scores. Sample data while the live
        feed is wired.
      </p>
    </div>
  );
};

const MemberCard: React.FC<{ member: AnalyticsMember }> = ({ member }) => {
  const {
    name,
    email,
    role,
    team,
    status,
    blocked,
    blockedForDays,
    blockedReason,
    currentTask,
    tokens,
    closure,
    openActionItems,
    lastCheckIn,
  } = member;
  const meta = STATUS_META[status as CheckinStatus];
  const accent = teamColor(team);

  return (
    <Link
      to={`/analytics/${member.id}`}
      className="flex flex-col gap-4 rounded-2xl border border-white/10 bg-white/5 p-5 text-left transition-colors hover:border-white/20 hover:bg-white/[0.08] focus:border-primary-border focus:outline-none md:p-6"
    >
      {/* Who — avatar ringed in their check-in status, name, role · team */}
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <UserAvatar name={name} avatarUrl={member.avatarUrl} size={44} ringColor={meta.color} />
          <div className="min-w-0">
            <h2 className="n-h4 truncate text-text-primary">{name}</h2>
            <p className="truncate text-xs text-text-muted">{email}</p>
            <div className="mt-1 flex items-center gap-1.5">
              <span
                className="rounded-full border px-2 py-0.5 text-xs font-medium"
                style={{ backgroundColor: withAlpha(accent, 0.08), borderColor: withAlpha(accent, 0.17), color: accent }}
              >
                {team}
              </span>
              <span className="text-xs text-text-secondary">{role}</span>
            </div>
          </div>
        </div>

        {/* Check-in status */}
        <span
          className="inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium"
          style={{
            backgroundColor: withAlpha(meta.color, 0.08),
            borderColor: withAlpha(meta.color, 0.17),
            color: meta.color,
          }}
          title={meta.detail}
        >
          <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: meta.color }} aria-hidden />
          {meta.label}
        </span>
      </div>

      {/* Blocked banner — the reason, in their words, and how long it's been */}
      {blocked && blockedReason && (
        <div className="flex items-start gap-2 rounded-xl border border-error-border bg-error-bg px-3 py-2">
          <AlertTriangle size={14} className="mt-0.5 shrink-0 text-error" />
          <p className="text-xs font-medium text-error">
            {blockedReason}
            {blockedForDays != null && (
              <span className="text-text-secondary"> · {blockedForDays}d stuck</span>
            )}
          </p>
        </div>
      )}

      {/* Working on */}
      <div className="rounded-xl border border-white/[0.06] bg-white/[0.03] px-3 py-2">
        <p className="text-xs text-text-muted">Working on</p>
        <p className="mt-0.5 truncate text-sm text-text-primary" title={currentTask}>{currentTask}</p>
      </div>

      {/* Metrics */}
      <div className="mt-auto grid grid-cols-3 gap-2">
        <Metric icon={TrendingUp} label="Closure" value={`${closure}%`} />
        <Metric icon={ListChecks} label="Open" value={String(openActionItems)} />
        <Metric icon={Zap} label="Tokens" value={fmtTokens(tokens)} />
      </div>

      <p className="text-xs text-text-muted">
        {lastCheckIn ? `Last check-in ${timeAgo(lastCheckIn)}` : 'No check-ins yet'}
      </p>
    </Link>
  );
};

const Metric: React.FC<{ icon: LucideIcon; label: string; value: string }> = ({
  icon: Icon,
  label,
  value,
}) => (
  <div className="rounded-xl border border-white/[0.06] bg-white/[0.03] px-2.5 py-2">
    <p className="flex items-center gap-1 text-xs text-text-muted">
      <Icon size={11} />
      {label}
    </p>
    <p className="mt-0.5 text-sm font-medium text-text-primary">{value}</p>
  </div>
);

export default Analytics;
