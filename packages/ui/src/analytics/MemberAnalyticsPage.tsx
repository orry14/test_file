import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { DevSnapshot, UsageWindow, Windows } from '@ropeteam/contracts';
import { closurePct, displayIdentity, fmtLeverage, fmtTokens, isResolvedBlocker } from '@ropeteam/core';
import {
  ANALYTICS_WINDOWS,
  type AnalyticsDataSource,
  type AnalyticsWindowKey,
} from './data-source.js';
import {
  BASELINE_DAYS,
  OWN_BASELINE_LABELS,
  TEAM_BASELINE_LABELS,
  effortBaseline,
  teamEffortBaseline,
  type BaselineLabels,
  type EffortBaseline,
} from './baseline.js';
import { fmtInt, fmtUsd } from './format.js';
import { ActivitiesDialog, SESSION_CAP } from './ActivitiesDialog.js';
import { KpiTiles, StatTile } from './KpiTiles.js';
import { RecentCard, CHECKIN_TYPE_COLOR } from './RecentCard.js';
import { WorkReportCard } from './WorkReportCard.js';
import { ProgressStoryCard } from './ProgressStoryCard.js';
import { OneOnOneCard } from './OneOnOneCard.js';
import { type StripShot } from './ShotStrip.js';
import { IconSpinner } from './icons.js';

/**
 * One member's analytics — the whole page below the app's own header/back
 * chrome, shared verbatim between the web dashboard and the desktop app.
 * Presentational: all IO goes through the injected AnalyticsDataSource, and
 * the hosts keep only their chrome and an adapter.
 */

// Chart palette — semantic colours from the tokens, grey ramp for series.
// var() strings resolve at paint, so the charts follow a theme flip without a
// re-render.
const ACCENT = 'var(--accent, #ececec)';
const GREEN = 'var(--success, #57a773)';
const CORAL = 'var(--belay, #e5484d)';
const GRID = 'var(--border, rgba(255,255,255,0.1))';
const AXIS = 'var(--text-secondary, #9b9b9b)';
const SERIES = ['#adadad', '#8a8a8a', '#676767', '#4f4f4f', '#c9c9c9'];

const DAY_MS = 86_400_000;

/**
 * How many rows the Check-ins feed shows before collapsing the rest behind a
 * "Show more" toggle.
 */
const FEED_LIMIT = 10;

/**
 * The synced window backing a tab. week/month read the calendar-aligned twins
 * the device sends; the fallback is the point — an app too old to send them
 * has only the rolling 7/30-day figure, and a 0 there reads as "no spend this
 * week" rather than "not synced yet". `rangeFor` keys off the same condition,
 * so the tiles and the lists under them never end up on opposite bases.
 */
const usesCalendarTwin = (ws: Windows | undefined, k: AnalyticsWindowKey): boolean =>
  (k === 'week' && Boolean(ws?.weekCalendar)) || (k === 'month' && Boolean(ws?.monthCalendar));

const windowFor = (ws: Windows | undefined, k: AnalyticsWindowKey): UsageWindow | undefined => {
  if (!ws) return undefined;
  if (k === 'week') return ws.weekCalendar ?? ws.week;
  if (k === 'month') return ws.monthCalendar ?? ws.month;
  return ws[k];
};

/**
 * The window as an actual time range, so the whole page answers to it and not
 * just the usage tiles. Calendar-aligned, matching the desktop's windowStart:
 * today from local midnight, week from Monday 00:00, month from the 1st,
 * quarter/year from their period start.
 */
const rangeFor = (k: AnalyticsWindowKey, ws?: Windows): { from: number; to: number } => {
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  switch (k) {
    case 'today':
      return { from: startOfToday, to: Infinity };
    case 'week': {
      if (!usesCalendarTwin(ws, 'week')) return { from: now.getTime() - 7 * DAY_MS, to: Infinity };
      const monday = new Date(startOfToday);
      monday.setDate(monday.getDate() - ((now.getDay() + 6) % 7)); // Monday = 0
      return { from: monday.getTime(), to: Infinity };
    }
    case 'month':
      return usesCalendarTwin(ws, 'month')
        ? { from: new Date(now.getFullYear(), now.getMonth(), 1).getTime(), to: Infinity }
        : { from: now.getTime() - 30 * DAY_MS, to: Infinity };
    case 'quarter': {
      const q = Math.floor(now.getMonth() / 3);
      return { from: new Date(now.getFullYear(), q * 3, 1).getTime(), to: Infinity };
    }
    case 'year':
      return { from: new Date(now.getFullYear(), 0, 1).getTime(), to: Infinity };
    case 'all':
      return { from: 0, to: Infinity };
  }
};

/** One member's trailing days, the span every pooled baseline reads. */
const baselineDaysOf = (m: DevSnapshot) => (m.dailyTrail ?? []).slice(-BASELINE_DAYS);

/** Elevated dark tooltip — matches the dashboard, not recharts' default. */
const ChartTip: React.FC<{
  active?: boolean;
  payload?: { name?: string; value?: number; color?: string }[];
  label?: string | number;
  unit?: 'tok' | 'usd';
  showCost?: boolean;
}> = ({ active, payload, label, unit, showCost }) => {
  if (!active || !payload?.length) return null;
  return (
    <div className="rt-ana-tip">
      {label !== undefined && <p className="rt-ana-lab-rg rt-ana-tm">{String(label)}</p>}
      {payload.map((p, i) => (
        <p key={i} className="rt-ana-lab-md" style={{ color: p.color ?? 'var(--text, #ececec)' }}>
          {p.name ? `${p.name}: ` : ''}
          {unit === 'usd' && showCost
            ? fmtUsd(Number(p.value ?? 0))
            : unit === 'tok'
              ? `${fmtTokens(Number(p.value ?? 0))} tokens`
              : fmtInt(Number(p.value ?? 0))}
        </p>
      ))}
    </div>
  );
};

/** Bucket label, tokens, cost. Tokens lead: effort is the measure, spend is
 *  the opt-in extra. No per-bucket request count is synced, so that line is
 *  omitted rather than shown as a fabricated number. */
const CostTrailTooltip: React.FC<{
  active?: boolean;
  payload?: { payload: { t: string; tok: number; cost?: number } }[];
  showCost?: boolean;
}> = ({ active, payload, showCost }) => {
  if (!active || !payload?.length) return null;
  const p = payload[0].payload;
  return (
    <div className="rt-ana-tip">
      <p className="rt-ana-lab-rg rt-ana-tm">{p.t}</p>
      <p className="rt-ana-lab-md rt-ana-tp">Tokens: {fmtTokens(p.tok)}</p>
      {showCost && <p className="rt-ana-lab-md rt-ana-tp">Cost: {fmtUsd(p.cost ?? 0)}</p>}
    </div>
  );
};

/** Words typed and AI tokens for the bucket — no per-bucket prompt count is
 *  synced, so that line is omitted rather than fabricated. */
const InputTrailTooltip: React.FC<{
  active?: boolean;
  payload?: { payload: { t: string; tok: number; words?: number } }[];
}> = ({ active, payload }) => {
  if (!active || !payload?.length) return null;
  const p = payload[0].payload;
  return (
    <div className="rt-ana-tip">
      <p className="rt-ana-lab-rg rt-ana-tm">{p.t}</p>
      <p className="rt-ana-lab-md rt-ana-tp">Words typed: {fmtInt(p.words ?? 0)}</p>
      <p className="rt-ana-lab-md rt-ana-tp">AI tokens: {fmtTokens(p.tok)}</p>
    </div>
  );
};

const Panel: React.FC<{
  title: React.ReactNode;
  sub?: React.ReactNode;
  /**
   * Size to content instead of stretching to the tallest panel in the row —
   * a short panel beside a fixed chart height otherwise inflates and shows a
   * band of empty space inside its own border.
   */
  fitContent?: boolean;
  children: React.ReactNode;
}> = ({ title, sub, fitContent, children }) => (
  <div className={`rt-ana-panel${fitContent ? ' is-fit' : ''}`}>
    <div className="rt-ana-panel-head">
      <div>
        <h2 className="rt-ana-h4 rt-ana-tp">{title}</h2>
        {sub && <p className="rt-ana-panel-sub rt-ana-lab-rg rt-ana-tm">{sub}</p>}
      </div>
    </div>
    {children}
  </div>
);

/** The four reference lines, drawn the same way on every effort chart. */
const baselineLines = (
  base: EffortBaseline | null,
  labels: BaselineLabels,
): React.ReactElement[] | null => {
  if (!base) return null;
  const line = (y: number, dash: string, op: number, label: string) => (
    <ReferenceLine
      key={label}
      y={y}
      stroke={AXIS}
      strokeDasharray={dash}
      strokeOpacity={op}
      label={{ value: label, position: 'right', fill: AXIS, fontSize: 10 }}
    />
  );
  return [
    line(base.p90, '4 4', 0.5, labels.p90),
    line(base.mean, '2 3', 0.45, labels.mean),
    line(base.p50, '6 3', 0.45, labels.p50),
    line(base.p10, '4 4', 0.35, labels.p10),
  ];
};

export interface MemberAnalyticsPageMeta {
  member: DevSnapshot | null;
  loading: boolean;
  lastRefreshedAt: number | null;
  hasSessions: boolean;
}

export interface MemberAnalyticsPageProps {
  memberId: string;
  dataSource: AnalyticsDataSource;
  /** Dollars are opt-in and off by default; tokens carry every surface. */
  showCost: boolean;
  /** Roster/nav name that wins over the snapshot's copy, which can be stale. */
  memberName?: string;
  /** Whether the viewer may correct a score — managers and admins only. */
  canAdjust?: boolean;
  /** Only for someone else's page — you don't prep a 1:1 with yourself. */
  showPrep?: boolean;
  /** Gates the three generated cards — the web's demo mode turns them off. */
  showGenerated?: boolean;
  /** Bump to refetch member + team (host poll or refresh button). */
  refreshKey?: number;
  /** A host still assembling its source (first poll in flight) — holds the
   *  spinner instead of flashing the empty state on a null first read. */
  pending?: boolean;
  /** Host-controlled Activities dialog — the header button lives with the host. */
  activitiesOpen?: boolean;
  onActivitiesOpenChange?: (open: boolean) => void;
  /** Second line of the not-synced empty state. */
  emptySubtitle?: string;
  loadingLabel?: string;
  onMeta?: (meta: MemberAnalyticsPageMeta) => void;
}

export const MemberAnalyticsPage: React.FC<MemberAnalyticsPageProps> = ({
  memberId,
  dataSource,
  showCost,
  memberName,
  canAdjust = false,
  showPrep = false,
  showGenerated = true,
  refreshKey = 0,
  pending = false,
  activitiesOpen,
  onActivitiesOpenChange,
  emptySubtitle,
  loadingLabel,
  onMeta,
}) => {
  const [member, setMember] = useState<DevSnapshot | null>(null);
  /**
   * Everyone this viewer can see, for the charts' reference lines only. Only
   * the pooled four numbers reach the screen, never a figure beside a name.
   */
  const [teamMembers, setTeamMembers] = useState<DevSnapshot[]>([]);
  const [loading, setLoading] = useState(true);
  const [lastRefreshedAt, setLastRefreshedAt] = useState<number | null>(null);
  /**
   * Which half of the page you are looking at. Cost is a real question, just a
   * different one from "what did this person do" — so it gets its own view
   * rather than competing for the same scroll.
   */
  const [section, setSection] = useState<'work' | 'cost'>('work');
  // One timeframe control for the whole page — the story, the tiles and the
  // charts all read it.
  const [win, setWin] = useState<AnalyticsWindowKey>('week');
  const [ownDialogOpen, setOwnDialogOpen] = useState(false);
  const [showAllCheckins, setShowAllCheckins] = useState(false);
  const lastIdRef = useRef<string | null>(null);

  const dialogOpen = activitiesOpen ?? ownDialogOpen;
  const setDialogOpen = useCallback(
    (v: boolean) => {
      setOwnDialogOpen(v);
      onActivitiesOpenChange?.(v);
    },
    [onActivitiesOpenChange],
  );

  useEffect(() => {
    let live = true;
    // A member switch blanks to the loading state; a refresh of the same
    // member keeps the page up and swaps the data underneath.
    if (lastIdRef.current !== memberId) {
      lastIdRef.current = memberId;
      setMember(null);
    }
    setLoading(true);
    // The pool behind the reference lines, deliberately outside the page's own
    // loading state: a viewer without team scope still gets the whole page,
    // just no lines.
    dataSource
      .getTeam()
      .then((t) => {
        if (live) setTeamMembers(t);
      })
      .catch(() => {
        if (live) setTeamMembers([]);
      });
    dataSource
      .getMember(memberId)
      .then((m) => {
        if (live) setMember(m);
      })
      .catch(() => {
        if (live) setMember(null);
      })
      .finally(() => {
        if (!live) return;
        setLoading(false);
        setLastRefreshedAt(Date.now());
      });
    return () => {
      live = false;
    };
  }, [memberId, dataSource, refreshKey]);

  const hasSessions = (member?.sessions?.length ?? 0) > 0;
  const onMetaRef = useRef(onMeta);
  onMetaRef.current = onMeta;
  useEffect(() => {
    onMetaRef.current?.({ member, loading, lastRefreshedAt, hasSessions });
  }, [member, loading, lastRefreshedAt, hasSessions]);

  const range = useMemo(() => rangeFor(win, member?.windows), [win, member?.windows]);

  /**
   * The selected window as the story API's `from` (ISO), floored to local
   * midnight so it stays stable within a day — the server caches per (member,
   * windowFrom). Undefined for All Time, which reads as "from the epoch".
   */
  const storyFrom = useMemo(() => {
    if (!Number.isFinite(range.from) || range.from <= 0) return undefined;
    const d = new Date(range.from);
    d.setHours(0, 0, 0, 0);
    return d.toISOString();
  }, [range.from]);

  const inRange = useCallback(
    (iso: string | undefined): boolean => {
      if (!iso) return false;
      const t = Date.parse(iso);
      return Number.isFinite(t) && t >= range.from && t < range.to;
    },
    [range],
  );

  /**
   * Sessions inside the selected window. Sessions with no `startedAt` are left
   * out rather than shown in every window — an undated row can't honestly
   * claim to belong to "Yesterday". `undated` counts them so the page says so.
   */
  const { sessions, undated } = useMemo(() => {
    const all = member?.sessions ?? [];
    return {
      sessions: all.filter((s) => inRange(s.startedAt)),
      undated: all.filter((s) => !s.startedAt).length,
    };
  }, [member, inRange]);

  /**
   * True when the buffer is full AND its oldest retained row starts after the
   * window opens — an empty list then means "not kept", not "didn't happen".
   */
  const truncated = useMemo(() => {
    const all = member?.sessions ?? [];
    if (all.length < SESSION_CAP) return false;
    const stamps = all
      .map((s) => (s.startedAt ? Date.parse(s.startedAt) : NaN))
      .filter(Number.isFinite);
    if (stamps.length === 0) return false;
    return Math.min(...stamps) > range.from;
  }, [member, range]);

  // The hourly trail only spans the last ~7 days, so any window ≥ a month
  // would just re-show that same slice — Month and wider read the daily twin,
  // which reaches back over the member's full local history.
  const usesDailyTrail = win === 'month' || win === 'quarter' || win === 'year' || win === 'all';

  const trail = useMemo(
    () =>
      (usesDailyTrail ? (member?.dailyTrail ?? []) : (member?.trail ?? []))
        .filter((p) => inRange(p.t))
        .map((p) => ({
          t: new Date(p.t).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }),
          tok: p.tok,
          cost: p.cost,
          words: p.words,
        })),
    [member, inRange, usesDailyTrail],
  );

  /**
   * Reference lines pooled from the trailing daily values of every member the
   * viewer can see — a day reads against how the team works. Not the window on
   * screen, so switching timeframe does not move the baseline under the
   * reader's feet. With nobody else in scope (a plain member's own page) the
   * lines fall back to that member's own history, and the labels say which.
   */
  const teamInScope = useMemo(
    () =>
      teamMembers.filter((m) =>
        baselineDaysOf(m).some((p) => (p.tok || 0) > 0 || (p.cost || 0) > 0 || (p.words || 0) > 0),
      ).length >= 2,
    [teamMembers],
  );
  const ownDaily = useMemo(() => (member?.dailyTrail ?? []).slice(-BASELINE_DAYS), [member]);
  const costBaseline = useMemo(
    () =>
      teamInScope
        ? teamEffortBaseline(teamMembers, (m) => baselineDaysOf(m).map((p) => p.cost))
        : effortBaseline(ownDaily.map((p) => p.cost)),
    [teamInScope, teamMembers, ownDaily],
  );
  const tokenBaseline = useMemo(
    () =>
      teamInScope
        ? teamEffortBaseline(teamMembers, (m) => baselineDaysOf(m).map((p) => p.tok))
        : effortBaseline(ownDaily.map((p) => p.tok)),
    [teamInScope, teamMembers, ownDaily],
  );
  const wordsBaseline = useMemo(
    () =>
      teamInScope
        ? teamEffortBaseline(teamMembers, (m) => baselineDaysOf(m).map((p) => p.words))
        : effortBaseline(ownDaily.map((p) => p.words)),
    [teamInScope, teamMembers, ownDaily],
  );
  const baselineLabels = teamInScope ? TEAM_BASELINE_LABELS : OWN_BASELINE_LABELS;
  // Whichever series the trend chart is actually plotting.
  const trailBaseline = showCost ? costBaseline : tokenBaseline;

  // cost/words only ride the trail once the member's app syncs them — hide the
  // panel rather than draw a chart that's silently all zeroes on an old build.
  const trailHasCost = trail.some((p) => typeof p.cost === 'number');
  const trailHasWords = trail.some((p) => typeof p.words === 'number');
  const trailHasTokens = trail.some((p) => p.tok > 0);

  // Top projects grouped from this window's sessions — the fallback for
  // clients that predate the windowed per-project rollup.
  const fallbackProjects = useMemo(() => {
    const by = new Map<string, { cost: number; tokens: number; sessions: number }>();
    sessions.forEach((s) => {
      const name = s.project || 'Unknown';
      const cur = by.get(name) ?? { cost: 0, tokens: 0, sessions: 0 };
      cur.cost += s.costUsd ?? 0;
      cur.tokens += s.tokens?.total ?? 0;
      cur.sessions += 1;
      by.set(name, cur);
    });
    return [...by.entries()]
      .map(([name, v]) => ({
        name,
        cost: Math.round(v.cost * 100) / 100,
        tokens: v.tokens,
        sessions: v.sessions,
      }))
      // Ranked by whatever the table actually prints.
      .sort((a, b) => (showCost ? b.cost - a.cost : b.tokens - a.tokens))
      .slice(0, 12);
  }, [sessions, showCost]);

  // Sub-task costs, flattened across the window's sessions.
  const subTasks = useMemo(
    () =>
      sessions
        .flatMap((s) => s.subTasks ?? [])
        .sort((a, b) => (b.costUsd || 0) - (a.costUsd || 0))
        .slice(0, 8),
    [sessions],
  );

  // Their own real check-ins, straight off the synced snapshot.
  const checkins = member?.checkins ?? [];
  const visibleCheckins = showAllCheckins ? checkins : checkins.slice(0, FEED_LIMIT);

  // Grouped by calendar day so a run of check-ins from the same sitting reads
  // as one cluster instead of blending into one continuous list.
  const checkinGroups = useMemo(() => {
    const dayLabel = (iso: string) => {
      const d = new Date(iso);
      const today = new Date();
      const yesterday = new Date(today);
      yesterday.setDate(yesterday.getDate() - 1);
      if (d.toDateString() === today.toDateString()) return 'Today';
      if (d.toDateString() === yesterday.toDateString()) return 'Yesterday';
      return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
    };
    const groups: { label: string; entries: typeof checkins }[] = [];
    for (const c of visibleCheckins) {
      const label = dayLabel(c.ts);
      const last = groups[groups.length - 1];
      if (last?.label === label) last.entries.push(c);
      else groups.push({ label, entries: [c] });
    }
    return groups;
  }, [visibleCheckins]);

  // Latest build shot per synced session — report items join on these, and
  // the story shows the window's strip under its narrative.
  const shotsBySession = useMemo(() => {
    const m = new Map<string, StripShot>();
    for (const s of member?.sessions ?? []) {
      if (s.shot) m.set(s.sessionId, { ...s.shot, sessionId: s.sessionId });
    }
    return m;
  }, [member]);

  const storyShots = useMemo(
    () =>
      [...shotsBySession.values()]
        .filter((sh) => !storyFrom || sh.ts >= storyFrom)
        .sort((a, b) => (b.ts || '').localeCompare(a.ts || '')),
    [shotsBySession, storyFrom],
  );

  if (!member && (loading || pending)) {
    return (
      <div className="rt-ana">
        <div className="rt-ana-loading" role="status">
          <IconSpinner size={28} className="rt-ana-primary" />
          <p className="rt-ana-p2 rt-ana-ts">{loadingLabel ?? 'Loading their analytics…'}</p>
        </div>
      </div>
    );
  }

  const w = windowFor(member?.windows, win);
  const winLabel = ANALYTICS_WINDOWS.find((o) => o.k === win)?.label ?? '';
  // The roster (or nav-state) name wins — the snapshot's copy can be stale.
  const name = memberName ?? (member ? displayIdentity(member).name : 'Member');
  const chartBucketLabel = usesDailyTrail ? 'bucketed daily' : 'bucketed hourly';

  // Real per-project Requests/Input/Output/Cache-read/Cost, windowed the same
  // as the KPI tiles. Present once the desktop app syncs it; older clients
  // fall back to the session-grouped table.
  const richProjects = w?.projects;
  const hasRichProjects = Boolean(richProjects && richProjects.length > 0);

  // Windowed model rollup, replacing the flat all-time field once the member's
  // app syncs it — older clients keep the flat rollup, labelled all-time.
  const windowedModels = Boolean(w?.models && w.models.length > 0);
  const richModelsRaw = windowedModels ? w?.models : member?.models;
  // Ranked by whatever the panel prints, so the donut and its legend read
  // top-down when the share is measured in tokens rather than dollars.
  const richModels = richModelsRaw
    ? [...richModelsRaw].sort((a, b) => (showCost ? b.cost - a.cost : b.tokens - a.tokens))
    : undefined;

  // Tokens by type — only present once the desktop app syncs the breakdown.
  const tokenTypeData = [
    { name: 'Input', value: w?.inputTokens, color: SERIES[0] },
    { name: 'Output', value: w?.outputTokens, color: SERIES[1] },
    { name: 'Cache write', value: w?.cacheWriteTokens, color: SERIES[2] },
    { name: 'Cache read', value: w?.cacheReadTokens, color: SERIES[3] },
  ].filter((d): d is { name: string; value: number; color: string } => (d.value ?? 0) > 0);

  return (
    <div className="rt-ana">
      {!member ? (
        <div className="rt-ana-empty">
          <p className="rt-ana-p2 rt-ana-ts">Nothing to show yet.</p>
          <p className="rt-ana-empty-sub rt-ana-p3 rt-ana-tm">
            {emptySubtitle ??
              'Their analytics appear here once they start working. Nothing is estimated in the meantime.'}
          </p>
        </div>
      ) : (
        <>
          {/* Work vs Cost, across the top. With dollars off the second half is
              still worth reading — the same consumption view measured in
              tokens — so it is named for what it shows. */}
          <nav className="rt-ana-secnav" aria-label="Section">
            {(['work', 'cost'] as const).map((k) => (
              <button
                key={k}
                type="button"
                onClick={() => setSection(k)}
                aria-current={section === k ? 'page' : undefined}
                className={`rt-ana-secbtn rt-ana-lab-md${section === k ? ' is-active' : ''}`}
              >
                {k === 'work' ? 'Work' : showCost ? 'Cost' : 'Usage'}
              </button>
            ))}
          </nav>

          {/* One timeframe control for the whole page. */}
          <div className="rt-ana-wins">
            {ANALYTICS_WINDOWS.map((o) => (
              <button
                key={o.k}
                type="button"
                onClick={() => setWin(o.k)}
                className={`rt-ana-win rt-ana-lab-md${win === o.k ? ' is-active' : ''}`}
              >
                {o.label}
              </button>
            ))}
          </div>

          {section === 'work' && (
            <>
              {/* The work report leads: what was produced, what is stuck, and
                  whether the effort was worth it. The narrative story and the
                  raw numbers below are its supporting evidence. */}
              {showGenerated && (
                <WorkReportCard
                  dataSource={dataSource}
                  memberId={memberId}
                  from={storyFrom}
                  windowLabel={winLabel}
                  canAdjust={canAdjust}
                  onOpenSessions={() => setDialogOpen(true)}
                  shots={shotsBySession}
                />
              )}

              {showGenerated && showPrep && (
                <OneOnOneCard
                  dataSource={dataSource}
                  memberId={memberId}
                  memberName={name}
                  from={storyFrom}
                  windowLabel={winLabel}
                />
              )}

              {showGenerated && (
                <ProgressStoryCard
                  dataSource={dataSource}
                  memberId={memberId}
                  memberName={name}
                  from={storyFrom}
                  windowLabel={winLabel}
                  lastActivity={member.lastActivity}
                  status={member.status}
                  shots={storyShots}
                />
              )}

              <KpiTiles window={w} windowLabel={winLabel} showCost={showCost} />

              <RecentCard member={member} showCost={showCost} />
            </>
          )}

          {/* Cost over time / input over time — both follow the page's single
              period switcher, so choosing a window moves the KPI tiles and
              these trend charts together. */}
          <div className="rt-ana-grid1">
            {section === 'cost' && (
              <Panel
                title={showCost ? 'Cost over time' : 'Tokens over time'}
                sub={
                  showCost
                    ? `${winLabel} · ${chartBucketLabel} · ${fmtUsd(w?.cost ?? 0)} total`
                    : `${winLabel} · ${chartBucketLabel} · ${fmtTokens(w?.tokens ?? 0)} total`
                }
              >
                {(showCost ? !trailHasCost : !trailHasTokens) ? (
                  <p className="rt-ana-p3 rt-ana-tm">
                    {showCost
                      ? 'No cost data synced yet for this range.'
                      : 'No token data synced yet for this range.'}
                  </p>
                ) : (
                  <div className="rt-ana-chart-64">
                    <ResponsiveContainer width="100%" height="100%">
                      {/* Right margin holds the reference-line labels. */}
                      <AreaChart data={trail} margin={{ top: 8, right: 68, left: 0, bottom: 0 }}>
                        <defs>
                          {/* Green is the money colour on this page, so the
                              token series gets the neutral accent instead. */}
                          <linearGradient id="rt_ana_cost" x1="0" y1="0" x2="0" y2="1">
                            <stop
                              offset="0%"
                              stopColor={showCost ? GREEN : ACCENT}
                              stopOpacity={0.4}
                            />
                            <stop
                              offset="100%"
                              stopColor={showCost ? GREEN : ACCENT}
                              stopOpacity={0}
                            />
                          </linearGradient>
                        </defs>
                        <CartesianGrid stroke={GRID} vertical={false} />
                        <XAxis
                          dataKey="t"
                          tick={{ fill: AXIS, fontSize: 11 }}
                          axisLine={false}
                          tickLine={false}
                        />
                        <YAxis
                          tickFormatter={(v: number) => (showCost ? fmtUsd(v) : fmtTokens(v))}
                          tick={{ fill: AXIS, fontSize: 11 }}
                          axisLine={false}
                          tickLine={false}
                          width={56}
                        />
                        <Tooltip
                          content={<CostTrailTooltip showCost={showCost} />}
                          cursor={{ stroke: 'rgba(255,255,255,.2)' }}
                        />
                        {/* Pooled across the team in view, and labelled as
                            such — a reader must never take the median for
                            their own. */}
                        {baselineLines(trailBaseline, baselineLabels)}
                        <Area
                          type="monotone"
                          dataKey={showCost ? 'cost' : 'tok'}
                          name={showCost ? 'Cost' : 'Tokens'}
                          stroke={showCost ? GREEN : ACCENT}
                          strokeWidth={2.4}
                          fill="url(#rt_ana_cost)"
                        />
                      </AreaChart>
                    </ResponsiveContainer>
                  </div>
                )}
              </Panel>
            )}

            {/* Words typed is effort, not spend, so it stays on the Work side.
                Always renders its shell so a member without word data reads as
                "nothing yet", not as a panel that silently vanished. */}
            {section === 'work' && (
              <Panel
                title={
                  <>
                    Your input over time ·{' '}
                    <span style={{ color: SERIES[0] }}>words you typed</span>
                  </>
                }
                sub={`${winLabel} · ${chartBucketLabel} · ${fmtInt(w?.words ?? 0)} words · ${fmtInt(
                  w?.prompts ?? 0,
                )} prompts`}
              >
                {!trailHasWords ? (
                  <p className="rt-ana-p3 rt-ana-tm">No word data synced yet for this range.</p>
                ) : (
                  <div className="rt-ana-chart-56">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart data={trail} margin={{ top: 8, right: 68, left: 0, bottom: 0 }}>
                        <CartesianGrid stroke={GRID} vertical={false} />
                        <XAxis
                          dataKey="t"
                          tick={{ fill: AXIS, fontSize: 11 }}
                          axisLine={false}
                          tickLine={false}
                        />
                        <YAxis
                          tickFormatter={(v: number) => fmtInt(v)}
                          tick={{ fill: AXIS, fontSize: 11 }}
                          axisLine={false}
                          tickLine={false}
                          width={44}
                        />
                        <Tooltip
                          content={<InputTrailTooltip />}
                          cursor={{ fill: 'rgba(255,255,255,.04)' }}
                        />
                        {/* Words pooled against words — the pool always
                            matches the series under it. */}
                        {baselineLines(wordsBaseline, baselineLabels)}
                        <Bar dataKey="words" name="Words" fill={SERIES[0]} radius={[3, 3, 0, 0]} />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                )}
              </Panel>
            )}
          </div>

          {/* Top projects — Requests/Input/Output/Cache-read/Cost once the
              desktop app syncs the per-project breakdown; older clients fall
              back to a Sessions/Tokens/Cost table grouped from the sessions. */}
          <Panel title="Top projects" sub={`Where the tokens went · ${winLabel}`}>
            {hasRichProjects && richProjects ? (
              <div className="rt-ana-tablewrap">
                <table className="rt-ana-table">
                  <thead>
                    <tr>
                      <th>Project</th>
                      <th className="rt-ana-right">Requests</th>
                      <th className="rt-ana-right">Input</th>
                      <th className="rt-ana-right">Output</th>
                      <th className="rt-ana-right">Cache read</th>
                      {showCost && <th className="rt-ana-right">Cost</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {richProjects.slice(0, 12).map((p) => (
                      <tr key={p.name}>
                        <td className="rt-ana-projcell" title={p.name}>
                          {p.name}
                        </td>
                        <td className="rt-ana-right">{fmtInt(p.requests)}</td>
                        <td className="rt-ana-right">{fmtTokens(p.inputTokens ?? 0)}</td>
                        <td className="rt-ana-right">{fmtTokens(p.outputTokens ?? 0)}</td>
                        <td className="rt-ana-right">{fmtTokens(p.cacheReadTokens ?? 0)}</td>
                        {showCost && (
                          <td className="rt-ana-right rt-ana-costcell">{fmtUsd(p.cost)}</td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : fallbackProjects.length === 0 ? (
              <p className="rt-ana-p3 rt-ana-tm">No project data yet.</p>
            ) : (
              <div className="rt-ana-tablewrap">
                <table className="rt-ana-table">
                  <thead>
                    <tr>
                      <th>Project</th>
                      <th className="rt-ana-right">Sessions</th>
                      <th className="rt-ana-right">Tokens</th>
                      {showCost && <th className="rt-ana-right">Cost</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {fallbackProjects.map((p) => (
                      <tr key={p.name}>
                        <td className="rt-ana-projcell" title={p.name}>
                          {p.name}
                        </td>
                        <td className="rt-ana-right">{fmtInt(p.sessions)}</td>
                        <td className="rt-ana-right">{fmtTokens(p.tokens)}</td>
                        {showCost && (
                          <td className="rt-ana-right rt-ana-costcell">{fmtUsd(p.cost)}</td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>

          {/* Cost by model + model breakdown — the windowed rollup once the
              desktop app syncs it; the flat lifetime rollup, labelled as such,
              for older clients. */}
          {section === 'cost' && (
            <div className="rt-ana-grid2">
              {(richModels ?? []).length > 0 && (
                <Panel
                  title={
                    <>
                      {showCost ? 'Cost by model' : 'Tokens by model'}
                      {!windowedModels && <span className="rt-ana-alltime"> · all-time</span>}
                    </>
                  }
                  sub={
                    windowedModels
                      ? `${showCost ? 'Share of spend' : 'Share of tokens'} · ${winLabel}`
                      : 'Not windowed — their app only syncs a lifetime model rollup.'
                  }
                >
                  <div className="rt-ana-donut-row">
                    <div className="rt-ana-donut">
                      <ResponsiveContainer width="100%" height="100%">
                        <PieChart>
                          <Pie
                            data={richModels ?? []}
                            dataKey={showCost ? 'cost' : 'tokens'}
                            nameKey="name"
                            innerRadius={52}
                            outerRadius={82}
                            paddingAngle={2}
                            stroke="none"
                          >
                            {(richModels ?? []).map((m, i) => (
                              <Cell key={m.name} fill={SERIES[i % SERIES.length]} />
                            ))}
                          </Pie>
                          <Tooltip
                            content={
                              <ChartTip unit={showCost ? 'usd' : 'tok'} showCost={showCost} />
                            }
                          />
                        </PieChart>
                      </ResponsiveContainer>
                    </div>
                    <div className="rt-ana-legend">
                      {(richModels ?? []).map((m, i) => (
                        <div key={m.name} className="rt-ana-legend-row">
                          <span className="rt-ana-legend-name rt-ana-p3 rt-ana-ts">
                            <span
                              className="rt-ana-sw"
                              style={{ background: SERIES[i % SERIES.length] }}
                            />
                            {m.name}
                          </span>
                          <span className="rt-ana-lab-md rt-ana-tp">
                            {showCost ? fmtUsd(m.cost) : fmtTokens(m.tokens)}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                </Panel>
              )}

              {(richModels ?? []).length > 0 && (
                <Panel
                  title="Model breakdown"
                  sub={`${showCost ? 'Cost, requests, and tokens' : 'Requests and tokens'} per model${windowedModels ? ` · ${winLabel}` : ''}`}
                >
                  <div className="rt-ana-tablewrap">
                    <table className="rt-ana-table">
                      <thead>
                        <tr>
                          <th>Model</th>
                          <th className="rt-ana-right">Requests</th>
                          <th className="rt-ana-right">Tokens</th>
                          {showCost && <th className="rt-ana-right">Cost</th>}
                        </tr>
                      </thead>
                      <tbody>
                        {(richModels ?? []).map((m, i) => (
                          <tr key={m.name}>
                            <td>
                              <span className="rt-ana-legend-name">
                                <span
                                  className="rt-ana-sw"
                                  style={{ background: SERIES[i % SERIES.length] }}
                                />
                                {m.name}
                              </span>
                            </td>
                            <td className="rt-ana-right">{fmtInt(m.requests)}</td>
                            <td className="rt-ana-right">{fmtTokens(m.tokens)}</td>
                            {showCost && (
                              <td className="rt-ana-right rt-ana-costcell">{fmtUsd(m.cost)}</td>
                            )}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </Panel>
              )}
            </div>
          )}

          {section === 'work' && (
            <div className="rt-ana-grid2">
              {/* Tokens by type — only once the breakdown is actually synced. */}
              {tokenTypeData.length > 0 && (
                <Panel title="Tokens by type" sub="Input · output · cache write · cache read">
                  <div className="rt-ana-chart-56">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart
                        data={tokenTypeData}
                        layout="vertical"
                        margin={{ left: 8, right: 20 }}
                      >
                        <CartesianGrid stroke={GRID} horizontal={false} />
                        <XAxis
                          type="number"
                          tickFormatter={(v: number) => fmtTokens(v)}
                          tick={{ fill: AXIS, fontSize: 11 }}
                          axisLine={false}
                          tickLine={false}
                        />
                        <YAxis
                          type="category"
                          dataKey="name"
                          tick={{ fill: AXIS, fontSize: 12 }}
                          axisLine={false}
                          tickLine={false}
                          width={90}
                        />
                        <Tooltip
                          content={<ChartTip unit="tok" />}
                          cursor={{ fill: 'rgba(255,255,255,.04)' }}
                        />
                        <Bar dataKey="value" name="Tokens" radius={[0, 5, 5, 0]}>
                          {tokenTypeData.map((d) => (
                            <Cell key={d.name} fill={d.color} />
                          ))}
                        </Bar>
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                </Panel>
              )}

              {/* Judgment signals */}
              <Panel title="Signals" sub="States, never a score to chase" fitContent>
                <div className="rt-ana-tiles">
                  <StatTile
                    label="Climb stage"
                    value={member.signals?.climbStage ?? '—'}
                    color={ACCENT}
                  />
                  <StatTile
                    label="Closure rate"
                    // No device enrolled means no closure rate — "—", not "0%".
                    value={
                      typeof member.signals?.closureRate === 'number'
                        ? `${closurePct(member)}%`
                        : '—'
                    }
                    color={GREEN}
                  />
                  <StatTile
                    label="Leverage ratio"
                    value={
                      typeof member.signals?.leverageRatio === 'number'
                        ? fmtLeverage(member.signals.leverageRatio)
                        : '—'
                    }
                    color={AXIS}
                  />
                  <StatTile
                    label="Anchors adopted"
                    // A count of anchors teammates reused — not a rate. As a
                    // percentage it ranked 1 anchor (100%) above 4 (4%).
                    value={
                      typeof member.signals?.anchorAdoption === 'number'
                        ? String(member.signals.anchorAdoption)
                        : '—'
                    }
                    color={ACCENT}
                  />
                </div>
              </Panel>
            </div>
          )}

          <div className="rt-ana-grid2">
            {/* Check-ins — their real Doing/Blocker/Win/Note entries, grouped
                by day so a run from the same sitting reads as one cluster. */}
            <Panel title="Check-ins" sub="What they’ve logged, straight from their synced device">
              {checkins.length === 0 ? (
                <p className="rt-ana-lab-rg rt-ana-td">No check-ins yet.</p>
              ) : (
                <div className="rt-ana-checkin-groups">
                  {checkinGroups.map((group) => (
                    <div key={group.label} className="rt-ana-checkin-group">
                      <p className="rt-ana-lab-sb rt-ana-up rt-ana-tm">{group.label}</p>
                      {group.entries.map((c, i) => {
                        const resolved = isResolvedBlocker(member, c);
                        const color = resolved
                          ? CHECKIN_TYPE_COLOR.note
                          : (CHECKIN_TYPE_COLOR[c.type] ?? CHECKIN_TYPE_COLOR.note);
                        return (
                          <div key={i} className="rt-ana-checkin">
                            {/* The colour-coded type pill; a blocker superseded
                                by a later, blocker-free session reads as
                                resolved rather than urgent forever. */}
                            <span
                              className="rt-ana-badge rt-ana-lab-rg"
                              style={{
                                borderColor: `color-mix(in oklab, ${color} 33%, transparent)`,
                                background: `color-mix(in oklab, ${color} 10%, transparent)`,
                                color,
                              }}
                            >
                              {c.type}
                              {resolved && <span className="rt-ana-nocase"> · resolved</span>}
                            </span>
                            <span className="rt-ana-shrink0 rt-ana-lab-rg rt-ana-td">
                              {new Date(c.ts).toLocaleTimeString(undefined, {
                                hour: 'numeric',
                                minute: '2-digit',
                              })}
                            </span>
                            <span className="rt-ana-p3 rt-ana-ts">{c.text}</span>
                          </div>
                        );
                      })}
                    </div>
                  ))}
                </div>
              )}
              {checkins.length > FEED_LIMIT && (
                <button
                  type="button"
                  onClick={() => setShowAllCheckins((v) => !v)}
                  className="rt-ana-more rt-ana-lab-md"
                >
                  {showAllCheckins ? 'Show less' : `Show ${checkins.length - FEED_LIMIT} more`}
                </button>
              )}
            </Panel>
          </div>

          {/* Sub-tasks carry a dollar figure and nothing else — no token total
              is synced per task — so with dollars off there is no honest
              metric to lead with and the panel stands down. */}
          {section === 'cost' && showCost && subTasks.length > 0 && (
            <Panel title="Costliest sub-tasks" sub="Per-task spend — resolved vs still circling">
              <div className="rt-ana-subtasks">
                {subTasks.map((t, i) => (
                  <div key={i} className="rt-ana-subtask">
                    <span className="rt-ana-subtask-name rt-ana-p3 rt-ana-ts">
                      <span
                        className="rt-ana-dot6"
                        style={{ background: t.resolved ? GREEN : CORAL }}
                      />
                      <span className="rt-ana-trunc">{t.summary}</span>
                    </span>
                    <span className="rt-ana-shrink0 rt-ana-lab-md rt-ana-tp">
                      {fmtUsd(t.costUsd)}
                    </span>
                  </div>
                ))}
              </div>
            </Panel>
          )}
        </>
      )}

      {dialogOpen && (
        <ActivitiesDialog
          name={name}
          windowLabel={winLabel}
          sessions={sessions}
          undated={undated}
          truncated={truncated}
          showCost={showCost}
          onClose={() => setDialogOpen(false)}
        />
      )}
    </div>
  );
};

export default MemberAnalyticsPage;
