import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Area, AreaChart, ReferenceLine, ResponsiveContainer } from 'recharts';
import { BarChart3, RefreshCw, Search } from 'lucide-react';
import {
  ropeteamApi,
  teamsApi,
  type ApiTeam,
  type ApiTeamSnapshot,
  type ApiDevSnapshot,
  type ApiRopeUsageWindow,
} from '@services/api';
import { fmtTokens } from '@data/format';
import { teamEffortBaseline, type EffortBaseline } from '@data/effortBaseline';
import { fmtUsd, useShowCost } from '@data/showCost';
import { UserAvatar } from '@components/UserAvatar';
import { useAppSelector } from '@store/store';
import { selectCurrentUser, selectIsAdmin } from '@store/slices/userSlice';
import { makeSelectIsManagerAnywhere } from '@store/slices/teamsSlice';
import { cssVar, withAlpha } from '@services/theme';

/**
 * "Team analytics" — the manager's card wall: one card per person who has the
 * Ropeteam desktop app connected (the snapshot endpoint only returns synced
 * members, so the roster's un-enrolled majority never appears here). It's the
 * dashboard-native twin of the desktop app's own Team view — same shape (live
 * line, today's trail, the four usage windows), rendered in the app theme.
 *
 * Read is admin/team-manager only, enforced server-side by GET /ropeteam/snapshot;
 * a non-manager simply gets their own card back.
 */

const AXIS = cssVar('--color-text-secondary', '#9BA2BC');

const PRESENCE_DOT: Record<'active' | 'idle' | 'away', string> = {
  active: cssVar('--success', '#57a773'),
  idle: cssVar('--color-accent-amber', '#f59e0b'),
  away: cssVar('--color-text-muted', '#5e657e'),
};

const timeAgo = (iso: string | null): string => {
  if (!iso) return 'never';
  const mins = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.round(hrs / 24)}d ago`;
};

const clock = (iso?: string | null): string =>
  iso ? new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';

/** Live-session duration, e.g. "1h 27m" — mirrors the desktop card's line. */
const sessionDuration = (dev: ApiDevSnapshot): string | null => {
  const start = dev.live?.startTs;
  if (!start) return null;
  const end = dev.live?.endTs ? new Date(dev.live.endTs).getTime() : Date.now();
  const mins = Math.max(0, Math.round((end - new Date(start).getTime()) / 60_000));
  const h = Math.floor(mins / 60);
  return h > 0 ? `${h}h ${mins % 60}m` : `${mins}m`;
};

/**
 * One usage window on a member's card. Tokens lead, and cost is absent
 * entirely — including for a reader who has dollars switched on.
 *
 * This is a wall of PEOPLE, so a dollar here sits under a name and lets anyone
 * rank the team by money at a glance. Money belongs beside the work it bought,
 * on that member's own page, never beside a person. The team-wide rollup above
 * is the one honest place for a figure on this screen, and it is gated.
 */
const WindowTile: React.FC<{ label: string; win: ApiRopeUsageWindow }> = ({ label, win }) => (
  <div className="flex flex-col items-center gap-0.5 rounded-lg border border-white/[0.06] bg-white/[0.03] px-2 py-2 text-center">
    <span className="text-sm font-bold tabular-nums text-success">{fmtTokens(win.tokens)}</span>
    <span className="text-xs text-text-dim">tok</span>
    <span className="text-xs tabular-nums text-success/70">✍ {win.words.toLocaleString()}</span>
    <span className="mt-0.5 text-xs uppercase tracking-wide text-text-muted">{label}</span>
  </div>
);

/** Local calendar-day key, e.g. "2026-07-15" — buckets trail points per day. */
const dayKeyOf = (d: string | number | Date) => new Date(d).toLocaleDateString('en-CA');

/**
 * Per-day token trail as a filled area — mirrors the desktop app's Team card:
 * a day dropdown (Today default, then every synced day, newest first) scopes
 * the chart. The trail carries hourly buckets back to the team-wide
 * historyFrom date, so managers can flip through past days. Sparse days
 * render a padded flat segment with dots instead of nothing.
 *
 * `baseline` is the TEAM's, computed once by the page and handed to every card,
 * so all the cards on the wall carry the same lines to read against.
 */
const Trail: React.FC<{ dev: ApiDevSnapshot; baseline: EffortBaseline | null }> = ({
  dev,
  baseline,
}) => {
  const todayKey = dayKeyOf(new Date());
  const [day, setDay] = useState(todayKey);

  const days = useMemo(() => {
    const keys = new Set((dev.trail ?? []).map((p) => dayKeyOf(p.t)));
    keys.add(todayKey); // today is always offered, even before any data
    return [...keys].sort().reverse().slice(0, 31);
  }, [dev.trail, todayKey]);

  const dayLabel = (k: string) => {
    if (k === todayKey) return 'Today';
    if (k === dayKeyOf(Date.now() - 24 * 3600e3)) return 'Yesterday';
    return new Date(`${k}T12:00:00`).toLocaleDateString([], {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
    });
  };

  const data = useMemo(() => {
    const points = (dev.trail ?? [])
      .filter((p) => dayKeyOf(p.t) === day)
      .map((p) => ({ t: p.t, tok: p.tok }));
    // A single hourly bucket can't draw an area — pad a flat hour so early-
    // morning (or one-burst) days are visible rather than blank.
    if (points.length === 1) {
      points.push({
        t: new Date(new Date(points[0].t).getTime() + 3600e3).toISOString(),
        tok: points[0].tok,
      });
    }
    return points;
  }, [dev.trail, day]);

  const picker = (
    <div
      className="flex items-center justify-between px-1 pb-1.5"
      onClick={(e) => e.stopPropagation()}
    >
      <span className="text-xs uppercase tracking-wide text-text-muted">Activity</span>
      <select
        value={day}
        onChange={(e) => setDay(e.target.value)}
        aria-label="Graph day"
        className="rounded-md border border-white/10 bg-white/[0.04] px-1.5 py-0.5 text-xs text-text-dim outline-none focus:border-primary-border"
      >
        {days.map((k) => (
          <option key={k} value={k}>{dayLabel(k)}</option>
        ))}
      </select>
    </div>
  );

  if (data.length === 0) {
    return (
      <div className="rounded-lg border border-white/[0.05] bg-white/[0.02] p-2">
        {picker}
        <div className="grid h-20 place-items-center">
          <span className="text-xs text-text-dim">
            {day === todayKey ? 'No activity yet today' : 'No recorded activity on this day'}
          </span>
        </div>
      </div>
    );
  }
  const first = clock(data[0].t);
  const last = clock(data[data.length - 1].t);
  const accent = cssVar('--accent', '#ececec');
  return (
    <div className="rounded-lg border border-white/[0.05] bg-white/[0.02] p-2">
      {picker}
      <div className="h-20">
        <ResponsiveContainer width="100%" height="100%">
          {/* The right margin holds the reference labels in full — "team
              median" was losing its last letter at 56. The bottom margin is
              for "team low": its line sits near zero, and half of a label
              centred on it hangs below the plot. */}
          <AreaChart data={data} margin={{ top: 4, right: 66, bottom: 6, left: 2 }}>
            <defs>
              <linearGradient id="ta-trail" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={accent} stopOpacity={0.35} />
                <stop offset="100%" stopColor={accent} stopOpacity={0} />
              </linearGradient>
            </defs>
            {/* extendDomain, because these lines are no longer this person's
                own range: recharts discards a reference line that falls outside
                the plotted data, so a quiet day would drop the team lines
                silently — losing them exactly where they say the most. */}
            {baseline && (
              <>
                <ReferenceLine
                  y={baseline.p90}
                  ifOverflow="extendDomain"
                  stroke={AXIS}
                  strokeDasharray="4 4"
                  strokeOpacity={0.45}
                  label={{ value: 'team top', position: 'right', fill: AXIS, fontSize: 9 }}
                />
                <ReferenceLine
                  y={baseline.p50}
                  ifOverflow="extendDomain"
                  stroke={AXIS}
                  strokeDasharray="6 3"
                  strokeOpacity={0.4}
                  label={{ value: 'team median', position: 'right', fill: AXIS, fontSize: 9 }}
                />
                <ReferenceLine
                  y={baseline.p10}
                  ifOverflow="extendDomain"
                  stroke={AXIS}
                  strokeDasharray="4 4"
                  strokeOpacity={0.3}
                  label={{ value: 'team low', position: 'right', fill: AXIS, fontSize: 9 }}
                />
              </>
            )}
            <Area
              type="monotone"
              dataKey="tok"
              stroke={accent}
              strokeWidth={1.5}
              fill="url(#ta-trail)"
              isAnimationActive={false}
              // Sparse days: visible dots so one or two buckets read as activity.
              dot={data.length <= 4 ? { r: 2.5, fill: accent, strokeWidth: 0 } : false}
            />
          </AreaChart>
        </ResponsiveContainer>
      </div>
      <div className="flex justify-between px-1 pt-1 text-xs tabular-nums text-text-dim">
        <span>{first}</span>
        <span>{last}</span>
      </div>
    </div>
  );
};

const DevCard: React.FC<{ dev: ApiDevSnapshot; baseline: EffortBaseline | null }> = ({
  dev,
  baseline,
}) => {
  const navigate = useNavigate();
  const presence = (['active', 'idle', 'away'] as const).includes(
    dev.status as 'active' | 'idle' | 'away',
  )
    ? (dev.status as 'active' | 'idle' | 'away')
    : 'away';
  // The card used to read `live.text` and nothing else, so a member with the app
  // open but no sitting in the last ten minutes got the placeholder "Working…" —
  // asserting something the payload does not actually say. Their most recent
  // session is already here (the team read strips only screenshots), and its
  // description is the AI summary, so there is a real answer to show.
  const newest = [...(dev.sessions ?? [])]
    .filter((s) => !s.private)
    .sort((a, b) => (b.endedAt ?? '').localeCompare(a.endedAt ?? ''))[0];
  const liveText =
    dev.live?.text?.trim() ||
    newest?.description ||
    newest?.title ||
    (presence === 'active' ? 'Working now.' : 'No active session right now.');
  const dur = sessionDuration(dev);
  const w = dev.windows;

  // The whole card opens this person's full analytics page — same destination
  // the Climb nodes and the Overview graph's hover card navigate to. Nested
  // controls (the day picker, the Full-analytics button) stop propagation.
  const openAnalytics = () => navigate(`/analytics/${dev.id}`, { state: { name: dev.name } });
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={openAnalytics}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          openAnalytics();
        }
      }}
      aria-label={`Open ${dev.name}'s analytics`}
      className="flex cursor-pointer flex-col gap-3 rounded-2xl border border-white/10 bg-white/[0.03] p-4 outline-none transition-all hover:-translate-y-px hover:border-primary-border focus-visible:border-primary-border"
      // Working right now reads at a glance, the way the desktop card does it —
      // green border + soft glow while a live sitting is fresh. Inline style only
      // when active, so the resting border keeps its hover.
      style={
        presence === 'active'
          ? {
              borderColor: withAlpha(cssVar('--success', '#57a773'), 0.4),
              boxShadow: `0 0 0 1px ${withAlpha(cssVar('--success', '#57a773'), 0.08)}, 0 6px 22px ${withAlpha(cssVar('--success', '#57a773'), 0.05)}`,
            }
          : undefined
      }
    >
      {/* Header */}
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-3">
          <UserAvatar
            name={dev.name}
            avatarUrl={dev.avatarDataUrl}
            size={40}
            className={dev.avatarDataUrl ? 'avatar-pop ring-1 ring-white/10' : 'ring-1 ring-white/10'}
          />
          <div className="flex min-w-0 flex-col">
            <span className="truncate text-sm font-medium text-text-primary">{dev.name}</span>
            <span className="truncate text-xs text-text-muted">
              {dev.live?.project ? (
                <>
                  working in <span className="text-text-secondary">{dev.live.project}</span> ·{' '}
                </>
              ) : null}
              updated {timeAgo(dev.lastActivity)}
            </span>
          </div>
        </div>
        <span
          className="mt-1 h-2.5 w-2.5 shrink-0 rounded-full"
          style={{ background: PRESENCE_DOT[presence] }}
          title={presence}
        />
      </div>

      {/* Live line */}
      <p className="line-clamp-3 text-sm text-text-secondary">{liveText}</p>

      {/* session meta — the live sitting; today's effort lives in the pill below */}
      <div className="flex flex-wrap items-center gap-x-2 text-xs tabular-nums text-text-dim">
        {dur ? (
          <span>
            session {dur}
            {typeof dev.live?.tokens === 'number' ? ` · ${fmtTokens(dev.live.tokens)} tok` : ''}
          </span>
        ) : (
          <span>{fmtTokens(w.today.tokens)} tok today</span>
        )}
      </div>

      {/* Words typed today — the green effort pill, same as the desktop card */}
      <div className="flex items-center justify-between gap-2 rounded-lg border border-success-border bg-success-bg px-3 py-1.5 text-xs text-text-secondary">
        <span>
          ✍ <b className="tabular-nums text-success">{w.today.words.toLocaleString()}</b> words typed today
        </span>
        <span>
          <b className="tabular-nums text-success">{w.today.prompts}</b> prompts
        </span>
      </div>

      {/* Trail */}
      <Trail dev={dev} baseline={baseline} />

      {/* Four windows */}
      <div className="grid grid-cols-4 gap-1.5">
        <WindowTile label="Today" win={w.today} />
        <WindowTile label="Yesterday" win={w.yesterday} />
        <WindowTile label="7 days" win={w.week} />
        <WindowTile label="30 days" win={w.month} />
      </div>

      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          navigate(`/analytics/${dev.id}`, { state: { name: dev.name } });
        }}
        className="inline-flex h-8 w-full items-center justify-center rounded-[10px] border border-white/10 bg-white/5 text-xs font-semibold text-text-primary transition-colors hover:bg-white/10"
      >
        <BarChart3 size={13} className="mr-1.5" />
        Full analytics
      </button>
    </div>
  );
};

const Stat: React.FC<{ label: string; value: string; tone?: 'success' }> = ({
  label,
  value,
  tone,
}) => (
  <div className="flex flex-col gap-0.5">
    <span className={`n-h2 tabular-nums ${tone === 'success' ? 'text-success' : 'text-text-primary'}`}>
      {value}
    </span>
    <span className="text-xs uppercase tracking-wide text-text-muted">{label}</span>
  </div>
);

// Mirrors the desktop app's Team-tab controls so the two read the same.
const STATUS_FILTERS = [
  { key: 'all', label: 'All' },
  { key: 'active', label: 'Active' },
  { key: 'idle', label: 'Idle' },
  { key: 'away', label: 'Away' },
] as const;
type StatusFilter = (typeof STATUS_FILTERS)[number]['key'];

// `metric` sorts rank one person against another. Teammates browse each other
// here now, and a peer-facing list ordered by a metric is a leaderboard however
// it is labelled — so those stay a manager's tool. Spend additionally needs the
// money setting on: once the reader has opted into dollars the figure is
// already on every card, and ordering by what is visibly there hides nothing.
const SORTS = [
  { key: 'busiest', label: 'Busiest today (high→low)', metric: true },
  { key: 'spend', label: 'Spend today (high→low)', metric: true, cost: true },
  { key: 'name', label: 'Name (A→Z)' },
  { key: 'recent', label: 'Recently active' },
] as const;
type SortKey = (typeof SORTS)[number]['key'];

export const TeamAnalytics: React.FC = () => {
  const [snapshot, setSnapshot] = useState<ApiTeamSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [sortKey, setSortKey] = useState<SortKey>('busiest');
  const me = useAppSelector(selectCurrentUser);
  const isAdmin = useAppSelector(selectIsAdmin);
  const isManager = useAppSelector(makeSelectIsManagerAnywhere(me?.id));
  const canRank = isAdmin || isManager;
  const [query, setQuery] = useState('');
  const showCost = useShowCost();
  // Ranking sorts fall back for non-managers, and spend also falls back when
  // the money setting goes off mid-session — never leave the wall ordered by a
  // number nobody can see.
  const effectiveSort: SortKey = !canRank
    ? sortKey === 'busiest' || sortKey === 'spend'
      ? 'name'
      : sortKey
    : sortKey === 'spend' && !showCost
      ? 'busiest'
      : sortKey;

  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);

  const load = React.useCallback(async () => {
    setLoading(true);
    try {
      const snap = await ropeteamApi.snapshot();
      setSnapshot(snap);
      setError(null);
      setLastUpdated(new Date());
    } catch (e) {
      // Never the raw message: it can be a network or runtime string that was
      // not written for anyone to read.
      setError("Couldn't load your team right now.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Team switcher — admins can pick any team (membership irrelevant, "All" =
  // everyone using the app); everyone else sees their ASSIGNED teams. The
  // snapshot itself is scoped server-side (manager → managed teams' members;
  // plain member → own card only), so selecting a team you merely belong to
  // shows just yourself — team roles are per-team, only platform admins are
  // global.
  const [teams, setTeams] = useState<ApiTeam[]>([]);
  const [teamFilter, setTeamFilter] = useState('all');
  useEffect(() => {
    let cancelled = false;
    teamsApi.list() // role-scoped: admins all, others their assigned teams
      .then((t) => { if (!cancelled) setTeams(t); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);

  // Auto-refresh: the desktop apps heartbeat every ~45s and batch every ~3min,
  // so a 60s poll keeps this page current without hammering the API. Paused
  // while the tab is hidden; refreshes immediately when it becomes visible.
  useEffect(() => {
    const id = setInterval(() => {
      if (document.visibilityState === 'visible') void load();
    }, 60_000);
    const onVisible = () => {
      if (document.visibilityState === 'visible') void load();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [load]);

  // Ticks every 10s so the "Updated Xs ago" label stays honest between polls.
  const [agoTick, setAgoTick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setAgoTick((t) => t + 1), 10_000);
    return () => clearInterval(id);
  }, []);
  const agoLabel = useMemo(() => {
    if (!lastUpdated) return '';
    const s = Math.max(0, Math.round((Date.now() - lastUpdated.getTime()) / 1000));
    if (s < 10) return 'just now';
    if (s < 60) return `${s}s ago`;
    return `${Math.round(s / 60)}m ago`;
  }, [lastUpdated, agoTick]); // eslint-disable-line react-hooks/exhaustive-deps -- agoTick drives re-eval

  const allMembers = useMemo(() => {
    let all = Object.values(snapshot?.team ?? {});
    if (teamFilter !== 'all') {
      const t = teams.find((x) => x.id === teamFilter);
      if (t) {
        const ids = new Set(t.members.map((m) => m.userId));
        all = all.filter((d) => ids.has(d.id));
      }
    }
    return all;
  }, [snapshot, teamFilter, teams]);

  // One set of reference lines for the whole wall, pooled from everyone in
  // scope instead of each person's own past. Pooled from `allMembers` — before
  // the status filter and the search box — so typing a name cannot redraw the
  // lines, or quietly narrow "the team" down to the one person on screen.
  // Hourly buckets, because that is what these cards plot: daily totals would
  // sit an order of magnitude above the area and never cross it.
  const teamBaseline = useMemo(
    () =>
      teamEffortBaseline(allMembers, (d) => (d.trail ?? []).map((p) => p.tok)),
    [allMembers],
  );

  // Filter (status + name search) then sort — the same order the app applies.
  const members = useMemo(() => {
    const q = query.trim().toLowerCase();
    let base = allMembers;
    if (statusFilter !== 'all') base = base.filter((d) => d.status === statusFilter);
    if (q) base = base.filter((d) => (d.name ?? '').toLowerCase().includes(q));
    return [...base].sort((a, b) => {
      const byName = (x: ApiDevSnapshot, y: ApiDevSnapshot) =>
        (x.name ?? '').localeCompare(y.name ?? '');
      if (effectiveSort === 'name') return byName(a, b);
      if (effectiveSort === 'recent') return (b.lastActivity ?? '').localeCompare(a.lastActivity ?? '');
      if (effectiveSort === 'spend')
        return (b.windows.today.cost ?? 0) - (a.windows.today.cost ?? 0) || byName(a, b);
      // 'busiest' — most tokens today, nothing else. Active people used to be
      // pulled to the front, which made the order contradict its own label
      // (someone on 134M ahead of someone on 2.23B) and reshuffled the wall
      // every time a live sitting aged out. Who is working now is already the
      // dot, the green card, and the status filter.
      return (b.windows.today.tokens ?? 0) - (a.windows.today.tokens ?? 0) || byName(a, b);
    });
  }, [allMembers, statusFilter, effectiveSort, query]);

  return (
    <div className="flex flex-col gap-6">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-col gap-1">
          <p className="eyebrow">Ropeteam · manager view</p>
          <h1 className="h-title text-text-primary">Team analytics.</h1>
          <p className="n-p2 mt-1 text-text-secondary">
            One card per person with the Ropeteam app connected — live session, today&apos;s trail,
            and their usage windows. Titles and numbers only; check-in calls are the one
            exception, recorded in full.
          </p>
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-error-border bg-error-bg px-4 py-3 text-sm text-error">
          {error}
        </div>
      )}

      {/* Freshness — auto-refreshes every 60s (paused when the tab is hidden);
          the compact control replaces the old full-height header button. */}
      <div className="-mt-3 flex items-center justify-end gap-2 text-xs text-text-dim">
        <span aria-live="polite">
          {loading ? 'Refreshing…' : agoLabel ? `Updated ${agoLabel} · auto-refresh 60s` : ''}
        </span>
        <button
          type="button"
          onClick={() => void load()}
          disabled={loading}
          aria-label="Refresh now"
          title="Refresh now"
          className="grid h-8 w-8 place-items-center rounded-full border border-white/10 bg-white/5 text-text-muted transition-colors hover:text-text-primary"
        >
          <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
        </button>
      </div>

      {/* Rollup */}
      {snapshot && (
        <div className="grid grid-cols-2 gap-4 rounded-2xl border border-white/10 bg-white/[0.03] px-5 py-4 sm:grid-cols-4">
          <Stat label="Connected" value={String(allMembers.length)} />
          <Stat label="Active now" value={String(snapshot.rollup.activeNow)} tone="success" />
          {/* The team total is the only figure on this screen with no name
              attached, so it is the only one dollars are offered for — and only
              when the reader has asked for them. Off, the slot carries effort
              rather than going blank. */}
          {showCost ? (
            <Stat label="Spend today" value={fmtUsd(snapshot.rollup.today.cost)} />
          ) : (
            <Stat label="Prompts today" value={snapshot.rollup.today.prompts.toLocaleString()} />
          )}
          <Stat label="Tokens today" value={fmtTokens(snapshot.rollup.today.tokens)} />
        </div>
      )}

      {/* Controls — team switcher · status filter · sort · search (mirrors the desktop Team tab) */}
      {snapshot && (
        <div className="flex flex-wrap items-center gap-3">
          {teams.length > 0 && (
            <select
              value={teamFilter}
              onChange={(e) => setTeamFilter(e.target.value)}
              aria-label="Filter by team"
              className="rounded-full border border-white/10 bg-white/5 px-3 py-1.5 text-xs text-text-secondary"
            >
              <option value="all">All teams</option>
              {teams.map((t) => (
                <option key={t.id} value={t.id}>{t.name}</option>
              ))}
            </select>
          )}
          <div className="flex items-center gap-1.5">
            {STATUS_FILTERS.map((f) => (
              <button
                key={f.key}
                type="button"
                onClick={() => setStatusFilter(f.key)}
                className={
                  statusFilter === f.key
                    ? 'rounded-full bg-primary-bg px-3 py-1.5 text-xs font-medium text-primary'
                    : 'rounded-full px-3 py-1.5 text-xs text-text-secondary transition-colors hover:bg-white/5 hover:text-text-primary'
                }
              >
                {f.label}
              </button>
            ))}
          </div>

          <select
            value={sortKey}
            onChange={(e) => setSortKey(e.target.value as SortKey)}
            aria-label="Sort members by"
            className="rounded-full border border-white/10 bg-white/5 px-3 py-1.5 text-xs text-text-secondary"
          >
            {SORTS.filter(
              (s) => (canRank || !('metric' in s && s.metric)) && (showCost || !('cost' in s && s.cost)),
            ).map((s) => (
              <option key={s.key} value={s.key}>
                {s.label}
              </option>
            ))}
          </select>

          <div className="relative ml-auto">
            <Search
              size={14}
              className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-text-muted"
            />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search name…"
              className="w-56 rounded-full border border-white/10 bg-white/5 py-1.5 pl-9 pr-3 text-xs text-text-primary placeholder:text-text-dim focus:border-primary-border focus:outline-none"
            />
          </div>
        </div>
      )}

      {/* Cards */}
      {loading && !snapshot ? (
        <p className="text-sm text-text-muted">Loading the team…</p>
      ) : allMembers.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-white/10 bg-white/[0.02] px-6 py-10 text-center">
          <p className="n-p2 text-text-secondary">No one on your team is on Ropeteam yet.</p>
          <p className="mt-1 text-sm text-text-muted">
            Cards appear here as people join and start working.
          </p>
        </div>
      ) : members.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-white/10 bg-white/[0.02] px-6 py-10 text-center">
          <p className="n-p2 text-text-secondary">No one matches these filters.</p>
          <p className="mt-1 text-sm text-text-muted">
            {statusFilter !== 'all' ? `No ${statusFilter} members` : 'No name matches'}
            {query ? ` for “${query}”.` : '.'}
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          {members.map((dev) => (
            <DevCard key={dev.id} dev={dev} baseline={teamBaseline} />
          ))}
        </div>
      )}
    </div>
  );
};

export default TeamAnalytics;
