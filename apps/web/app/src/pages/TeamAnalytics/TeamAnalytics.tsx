import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { RefreshCw, Search } from 'lucide-react';
import { MemberWallCard } from '@ropeteam/ui';
import '@ropeteam/ui/member-wall-card.css';
import {
  ropeteamApi,
  teamsApi,
  type ApiTeam,
  type ApiTeamSnapshot,
  type ApiDevSnapshot,
} from '@services/api';
import { fmtTokens } from '@data/format';
import { fmtUsd, useShowCost } from '@data/showCost';
import { useAppSelector } from '@store/store';
import { selectCurrentUser, selectIsAdmin } from '@store/slices/userSlice';
import { makeSelectIsManagerAnywhere } from '@store/slices/teamsSlice';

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

/* The member card itself — header, live line, trail chart, window tiles —
 * is @ropeteam/ui's MemberWallCard, shared verbatim with the desktop app's
 * Team tab. This page keeps only the wall around it. */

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
  const navigate = useNavigate();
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
          {/* `peers` pools the cards' team band from everyone in scope —
              before the status filter and the search box — so typing a name
              cannot redraw the lines, or quietly narrow "the team" down to
              the one person on screen. */}
          {members.map((dev) => (
            <MemberWallCard
              key={dev.id}
              dev={dev}
              peers={allMembers}
              onOpen={(id) => navigate(`/analytics/${id}`, { state: { name: dev.name } })}
            />
          ))}
        </div>
      )}
    </div>
  );
};

export default TeamAnalytics;
