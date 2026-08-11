import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { getAnalyticsMember } from '@data/analyticsMembers';
import { belayStatus, closurePct, isResolvedBlocker } from '@data/ropeteamDerive';
import { fmtTokens, fmtLeverage } from '@data/format';
import { BASELINE_DAYS, teamEffortBaseline } from '@data/effortBaseline';
import { fmtUsd, useShowCost } from '@data/showCost';
import type { MemberStatus } from '@appTypes/models';
import {
  Area,
  AreaChart,
  ReferenceLine,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { ChevronLeft, ListChecks, Radio, RefreshCw, X } from 'lucide-react';
import {
  ropeteamApi,
  type ApiDevSnapshot,
  type ApiRopeUsageWindow,
  type ApiRopeWindows,
} from '@services/api';
import { useAppSelector } from '@store/store';
import { selectIsDemo } from '@store/slices/appMetaSlice';
import { selectCurrentUser, selectIsAdmin } from '@store/slices/userSlice';
import { UserAvatar } from '@components/UserAvatar';
import {
  CHECKIN_TYPE_COLOR,
  CheckinTypeBadge,
  ProgressStoryCard,
  ShotStrip,
  WorkReportCard,
  type StripShot,
  OneOnOneCard,
  STATUS_META,
  timeAgo,
} from '@components/Dashboard';
import { LoadingState } from '@components/Feedback/LoadingState';
import { cssVar, withAlpha } from '@services/theme';

/**
 * One member's analytics — the Ropeteam desktop app's "Analytics" view, rebuilt
 * against the SYNCED snapshot (GET /api/ropeteam/members/:userId) and themed
 * natively. Real data only: if a person's app hasn't synced, we say "no signal
 * yet" rather than inventing numbers.
 *
 * (The desktop app's per-model cost breakdown isn't in the sync payload — it's
 * computed locally from transcripts — so that one chart is deliberately absent.)
 */

// Chart palette — semantic colours from the tokens, grey ramp for series.
const ACCENT = cssVar('--accent', '#ececec');
const GREEN = cssVar('--success', '#57a773');
const AMBER = '#E0A83E';
const CORAL = cssVar('--belay', '#e5484d');
const GRID = cssVar('--color-border-hover', 'rgba(255,255,255,0.1)');
const AXIS = cssVar('--color-text-secondary', '#9BA2BC');
const SERIES = ['#adadad', '#8a8a8a', '#676767', '#4f4f4f', '#c9c9c9'];

const fmtInt = (n: number) => Math.round(n).toLocaleString();

/** "14 Jul, 21:59" — the compact session timestamp the Recent card uses. */
const sessionWhen = (iso?: string): string => {
  if (!iso) return '';
  const d = new Date(iso);
  return `${d.toLocaleDateString([], { day: 'numeric', month: 'short' })}, ${d.toLocaleTimeString(
    [],
    { hour: '2-digit', minute: '2-digit' },
  )}`;
};

/* ------------------------------------------------------------------ sample --
 * Demo mode only. Until a member's desktop app syncs, the page shows sample
 * data so the shape is illustrative rather than a dead-ending empty page —
 * deterministic per member id, badged "Sample data" so nobody mistakes it for
 * the real feed. In real mode this fallback never fires: someone who hasn't
 * synced yet gets an honest "hasn't synced" state instead of fabricated
 * numbers (same principle the /ropeteam raw feed already follows).
 * ---------------------------------------------------------------------------- */

/** Deterministic pseudo-random in [0,1) from an id + salt — stable across reloads. */
const rnd = (seed: string, i: number) => {
  const s = `${seed}:${i}`;
  let h = 2166136261;
  for (let k = 0; k < s.length; k++) {
    h ^= s.charCodeAt(k);
    h = Math.imul(h, 16777619);
  }
  const x = Math.sin(h) * 43758.5453;
  return x - Math.floor(x);
};

const SAMPLE_PROJECTS = ['web-app', 'design-tokens', 'connect', 'agent-service', 'ropeteam'];
const SAMPLE_TASKS = [
  'Fix OTP rate limiter',
  'Digest endpoint tests',
  'Onboarding wizard copy',
  'Roster table pagination',
  'Cosmos query tuning',
  'Design tokens pass',
  'Webhook flakiness on staging',
  'Twin voice-call overlay',
  'Auth guard hardening',
  'Search-bar wiring',
];
const SAMPLE_STAGES = ['asking', 'delegating', 'orchestrating', 'verifying'] as const;
/** Display names the desktop app's pricing table uses. */
const SAMPLE_MODELS = ['Opus 4.8', 'Sonnet 5', 'Haiku 4.5'];

const sampleSnapshot = (id: string, name: string): ApiDevSnapshot => {
  const r = (i: number) => rnd(id, i);
  const scale = 0.55 + r(1) * 1.5;
  const now = Date.now();

  const win = (mult: number, i: number): ApiRopeUsageWindow => {
    const cost = Math.round(mult * (5 + r(i) * 20) * scale * 100) / 100;
    const tokens = Math.round(cost * (850_000 + r(i + 50) * 500_000));
    const prompts = Math.round(mult * (7 + r(i + 90) * 16));
    // Roughly matches real-world proportions (mostly output + cache read).
    const inputTokens = Math.round(tokens * 0.18);
    const outputTokens = Math.round(tokens * 0.52);
    const cacheWriteTokens = Math.round(tokens * 0.1);
    const cacheReadTokens = Math.max(0, tokens - inputTokens - outputTokens - cacheWriteTokens);
    const models = SAMPLE_MODELS.map((name, mi) => {
      const mCost = Math.round(cost * (0.15 + r(i * 30 + mi) * 0.55) * 100) / 100;
      return {
        name,
        cost: mCost,
        tokens: Math.round(mCost * (700_000 + r(950 + i * 10 + mi) * 700_000)),
        requests: Math.round(2 + r(970 + i * 10 + mi) * 10 * mult),
      };
    }).sort((a, b) => b.cost - a.cost);
    const projects = SAMPLE_PROJECTS.map((name, pi) => {
      const pCost = Math.round(cost * (0.1 + r(i * 40 + pi) * 0.4) * 100) / 100;
      const pTokens = Math.round(pCost * (700_000 + r(i * 40 + pi + 5) * 500_000));
      return {
        name,
        cost: pCost,
        tokens: pTokens,
        requests: Math.round(1 + r(i * 40 + pi + 9) * 8 * mult),
        inputTokens: Math.round(pTokens * 0.18),
        outputTokens: Math.round(pTokens * 0.52),
        cacheWriteTokens: Math.round(pTokens * 0.1),
        cacheReadTokens: Math.round(pTokens * 0.2),
      };
    }).sort((a, b) => b.cost - a.cost);
    return {
      cost,
      tokens,
      prompts,
      requests: Math.round(prompts * (1.2 + r(i + 120) * 0.9)),
      words: Math.round(tokens / 1.35),
      inputTokens,
      outputTokens,
      cacheWriteTokens,
      cacheReadTokens,
      models,
      projects,
    };
  };

  const sessions = Array.from({ length: 5 }, (_, i) => {
    const project = SAMPLE_PROJECTS[Math.floor(r(300 + i) * SAMPLE_PROJECTS.length)];
    const subTasks = Array.from({ length: 2 + Math.floor(r(400 + i) * 3) }, (_, j) => ({
      summary: SAMPLE_TASKS[Math.floor(r(500 + i * 7 + j) * SAMPLE_TASKS.length)],
      costUsd: Math.round((2 + r(600 + i * 7 + j) * 25) * scale * 100) / 100,
      resolved: r(700 + i * 7 + j) < 0.65,
    }));
    const costUsd = Math.round(subTasks.reduce((s, t) => s + t.costUsd, 0) * 100) / 100;
    const done = subTasks.filter((t) => t.resolved).length;
    return {
      sessionId: `${id}-s${i}`,
      title: subTasks[0]?.summary,
      description: `Worked in ${project} — ${done}/${subTasks.length} sub-tasks closed, ${
        done === subTasks.length ? 'landed cleanly' : 'still circling on one'
      }.`,
      project,
      startedAt: new Date(now - (i + 1) * 86_400_000).toISOString(),
      tokens: { total: Math.round(costUsd * 1_000_000) },
      costUsd,
      private: false,
      subTasks,
    };
  });

  const mixRaw = [1, 2, 3, 4].map((k) => 10 + r(800 + k) * 40);
  const mixTotal = mixRaw.reduce((a, b) => a + b, 0);
  const mix = mixRaw.map((v) => Math.round((v / mixTotal) * 100));

  // Cost/tokens by Claude model — mirrors what the desktop app prices locally.
  const models = SAMPLE_MODELS.map((name, i) => {
    const cost = Math.round((3 + r(900 + i) * 30) * scale * 100) / 100;
    return {
      name,
      cost,
      tokens: Math.round(cost * (700_000 + r(950 + i) * 700_000)),
      requests: Math.round(10 + r(970 + i) * 60),
    };
  }).sort((a, b) => b.cost - a.cost);

  return {
    id,
    name,
    role: 'engineer',
    initials:
      name
        .split(/\s+/)
        .map((p) => p[0])
        .slice(0, 2)
        .join('')
        .toUpperCase() || 'M',
    status: r(9) < 0.75 ? 'active' : 'idle',
    lastActivity: new Date(now - Math.round(r(10) * 5 * 3_600_000)).toISOString(),
    windows: {
      today: win(1, 2),
      yesterday: win(1.15, 3),
      week: win(5.5, 4),
      month: win(21, 5),
      // Calendar twins run smaller than the rolling spans they mirror: a
      // Monday-to-now week covers less ground than a trailing 7 days, and the
      // gap is widest early in the week. Deliberately distinct values so demo
      // mode would surface a regression that read the wrong key.
      weekCalendar: win(2.4, 11),
      monthCalendar: win(12, 12),
      quarter: win(58, 6),
      year: win(230, 7),
      all: win(340, 8),
    },
    live: null,
    lastShot: null,
    trail: Array.from({ length: 14 }, (_, i) => {
      const tok = Math.round((1.8 + r(200 + i) * 8) * 1e6 * scale);
      return {
        t: new Date(now - (13 - i) * 86_400_000).toISOString(),
        tok,
        cost: Math.round((tok / 900_000) * 100) / 100,
        words: Math.round(tok / 1.35),
      };
    }),
    // Reaches back ~14 months so the Quarter/Year/All-Time charts have
    // something real (bounded) to show, same as the daily trail would.
    dailyTrail: Array.from({ length: 420 }, (_, i) => {
      const tok = Math.round((0.6 + r(600 + i) * 4) * 1e6 * scale);
      return {
        t: new Date(now - (419 - i) * 86_400_000).toISOString(),
        tok,
        cost: Math.round((tok / 900_000) * 100) / 100,
        words: Math.round(tok / 1.35),
      };
    }),
    sessions,
    models,
    checkins: [],
    signals: {
      promptMix: { framing: mix[0], spec: mix[1], verification: mix[2], retry: mix[3] },
      leverageRatio: Math.round((1.4 + r(11) * 4) * 100) / 100,
      closureRate: Math.round((0.42 + r(12) * 0.5) * 100) / 100,
      anchorAdoption: Math.round((0.2 + r(13) * 0.6) * 100) / 100,
      climbStage: SAMPLE_STAGES[Math.floor(r(14) * SAMPLE_STAGES.length)],
    },
  } as ApiDevSnapshot;
};

// Matches the desktop app's own Analytics window switcher exactly (6 options;
// it has no "Yesterday" tab — that window still exists in the synced data
// for other views like the Teams drawer, it's just not offered as a tab here).
type WindowKey = 'today' | 'week' | 'month' | 'quarter' | 'year' | 'all';
const WINDOWS: { k: WindowKey; label: string }[] = [
  { k: 'today', label: 'Today' },
  { k: 'week', label: 'This Week' },
  { k: 'month', label: 'This Month' },
  { k: 'quarter', label: 'Quarter' },
  { k: 'year', label: 'Year' },
  { k: 'all', label: 'All Time' },
];

const DAY_MS = 86_400_000;

/**
 * The synced window backing a tab. Every window here is calendar-aligned, so
 * `week`/`month` read the `*Calendar` twins rather than the rolling 7/30-day
 * `week`/`month` the device also sends (those stay put for the Overview graph
 * and the consumption leaderboard, which are on their own basis).
 *
 * The fallback is the point: a desktop app too old to send `weekCalendar` has
 * only the rolling figure, and showing 0 there would read as "no spend this
 * week" instead of "not synced yet". `rangeFor` below keys off the exact same
 * condition, so the tiles and the lists under them never end up on opposite
 * bases for the same tab.
 */
const usesCalendarTwin = (ws: ApiRopeWindows | undefined, k: WindowKey): boolean =>
  (k === 'week' && Boolean(ws?.weekCalendar)) || (k === 'month' && Boolean(ws?.monthCalendar));

const windowFor = (
  ws: ApiRopeWindows | undefined,
  k: WindowKey,
): ApiRopeUsageWindow | undefined => {
  if (!ws) return undefined;
  if (k === 'week') return ws.weekCalendar ?? ws.week;
  if (k === 'month') return ws.monthCalendar ?? ws.month;
  return ws[k];
};

/**
 * The window as an actual time range, so the whole page can answer to it and
 * not just the usage tiles. Everything below the tiles is timestamped already
 * (`session.startedAt`, `trail.t`) — it was simply never filtered, which is why
 * clicking "Today" used to move the numbers and nothing else.
 *
 * Every window is calendar-aligned, matching the desktop app's own
 * `windowStart()` (src/lib/aggregate.js): `today` from local midnight, `week`
 * from Monday 00:00, `month` from the 1st, and quarter/year from their period
 * start. `week`/`month` fall back to the rolling 7/30-day span only when the
 * device is too old to have sent the calendar twin — the same condition the
 * tiles use, so both halves of the page always agree.
 */
const rangeFor = (k: WindowKey, ws?: ApiRopeWindows): { from: number; to: number } => {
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

/**
 * What the API keeps. The snapshot is a rolling buffer, not history: each sync
 * drops everything past these caps (see MAX_SESSIONS_KEPT / MAX_TRAIL_POINTS on
 * the server). So a wide range can be *retention-limited* rather than genuinely
 * quiet, and the page has to say which — showing a truncated buffer under a
 * "This month" heading would be a number that looks complete and isn't.
 */
const SESSION_CAP = 75; // MAX_SESSIONS_KEPT server-side — raised 20→50→75

/**
 * How many rows the Sessions and Check-ins feeds show before collapsing the
 * rest behind a "Show more" toggle — keeps a long history from running the
 * page off the bottom of the screen while still letting it all be seen.
 */
const FEED_LIMIT = 10;

/** One member's trailing days, the span every pooled baseline reads. */
const baselineDaysOf = (m: ApiDevSnapshot) => (m.dailyTrail ?? []).slice(-BASELINE_DAYS);

/** Elevated dark tooltip — matches the dashboard, not recharts' default. */
const ChartTip: React.FC<{
  active?: boolean;
  payload?: { name?: string; value?: number; color?: string }[];
  label?: string | number;
  unit?: 'tok' | 'usd';
}> = ({ active, payload, label, unit }) => {
  const showCost = useShowCost();
  if (!active || !payload?.length) return null;
  return (
    <div className="rounded-xl border border-white/10 bg-card-elevated px-3 py-2 shadow-xl">
      {label !== undefined && (
        <p className="n-label-regular text-text-muted">{String(label)}</p>
      )}
      {payload.map((p, i) => (
        <p key={i} className="n-label-medium" style={{ color: p.color ?? 'var(--text, #ececec)' }}>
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

/** Matches the desktop app's own CostTooltip — bucket label, tokens, cost.
 *  Tokens lead: effort is the measure, spend is the opt-in extra. No
 *  per-bucket request count is synced, so that line is omitted rather
 *  than shown as a fabricated number. */
const CostTrailTooltip: React.FC<{
  active?: boolean;
  payload?: { payload: { t: string; tok: number; cost?: number } }[];
}> = ({ active, payload }) => {
  const showCost = useShowCost();
  if (!active || !payload?.length) return null;
  const p = payload[0].payload;
  return (
    <div className="rounded-xl border border-white/10 bg-card-elevated px-3 py-2 shadow-xl">
      <p className="n-label-regular text-text-muted">{p.t}</p>
      <p className="n-label-medium text-text-primary">Tokens: {fmtTokens(p.tok)}</p>
      {showCost && (
        <p className="n-label-medium text-text-primary">Cost: {fmtUsd(p.cost ?? 0)}</p>
      )}
    </div>
  );
};

/** Matches the desktop app's own input-over-time tooltip — words typed and AI
 *  tokens for the bucket. No per-bucket prompt count is synced, so that line
 *  is omitted rather than shown as a fabricated number. */
const InputTrailTooltip: React.FC<{
  active?: boolean;
  payload?: { payload: { t: string; tok: number; words?: number } }[];
}> = ({ active, payload }) => {
  if (!active || !payload?.length) return null;
  const p = payload[0].payload;
  return (
    <div className="rounded-xl border border-white/10 bg-card-elevated px-3 py-2 shadow-xl">
      <p className="n-label-regular text-text-muted">{p.t}</p>
      <p className="n-label-medium text-text-primary">Words typed: {fmtInt(p.words ?? 0)}</p>
      <p className="n-label-medium text-text-primary">AI tokens: {fmtTokens(p.tok)}</p>
    </div>
  );
};

const StatTile: React.FC<{
  label: string;
  value: string;
  color?: string;
  sub?: string;
  /** 'lg' matches the desktop app's own KPI card value size (30px/700) — used
   *  for the headline KPI row; the narrower Signals tiles stay at the
   *  original size so four values don't crowd a half-width column. */
  size?: 'md' | 'lg';
}> = ({ label, value, color, sub, size = 'md' }) => (
  // min-w-0 is load-bearing: a grid item defaults to min-width:auto, so it
  // refuses to shrink below its longest unbreakable word and a state like
  // "orchestrating" spills straight out through the tile's own border.
  <div className="min-w-0 rounded-xl border border-white/10 bg-white/5 px-4 py-3">
    <p className="n-label-regular text-text-muted">{label}</p>
    <p
      className={`mt-1 ${size === 'lg' ? 'n-h1' : 'n-h3'}`}
      style={{
        color: color ?? undefined,
        // Numbers keep the full size; a long word steps down rather than
        // hyphenating mid-word, which is unreadable on a one-word value.
        ...(value.length > 10 && size !== 'lg' ? { fontSize: 'clamp(15px, 2.4vw, 20px)' } : {}),
        overflowWrap: 'anywhere',
      }}
      title={value}
    >
      {value}
    </p>
    {sub && <p className="mt-0.5 n-label-regular text-text-dim">{sub}</p>}
  </div>
);

const Panel: React.FC<{
  title: React.ReactNode;
  sub?: React.ReactNode;
  /** e.g. a chart-local toggle, like desktop's per-panel window switcher on
   *  "Cost over time" — sits opposite the title, same row. */
  headerRight?: React.ReactNode;
  /**
   * Size to content instead of stretching to the tallest panel in the row.
   *
   * Grid items stretch by default, so a short panel sitting beside a fixed
   * chart height inflates and shows a band of empty space inside its own
   * border — which reads as a rendering bug rather than a layout choice.
   */
  fitContent?: boolean;
  children: React.ReactNode;
}> = ({ title, sub, headerRight, fitContent, children }) => (
  <div
    className={`flex flex-col gap-3 rounded-2xl border border-white/10 bg-white/[0.04] p-5 md:p-6${
      fitContent ? ' self-start' : ''
    }`}
  >
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div>
        <h2 className="n-h4 text-text-primary">{title}</h2>
        {sub && <p className="mt-0.5 n-label-regular text-text-muted">{sub}</p>}
      </div>
      {headerRight}
    </div>
    {children}
  </div>
);

export const MemberAnalytics: React.FC = () => {
  // Route is /analytics/:memberId (the Analytics card grid links here). Ids join
  // the org hierarchy, so `getAnalyticsMember` gives the name; a real (synced)
  // member id won't be in that sample org, so router state is the fallback.
  const { memberId = '' } = useParams<{ memberId: string }>();
  const userId = memberId;
  const navigate = useNavigate();
  const location = useLocation();
  const orgMember = getAnalyticsMember(memberId);
  const navState = location.state as { name?: string; team?: string } | null;
  const passedName = orgMember?.name ?? navState?.name ?? undefined;
  // Teams passes the team it navigated from, so the back link can name where it goes.
  const fromTeam = Boolean(navState?.team);
  const isDemo = useAppSelector(selectIsDemo);
  // Dollars are opt-in and off by default; tokens carry every surface that used
  // to lead with spend.
  const showCost = useShowCost();
  // Correcting a score and prepping a 1:1 are management actions — a member
  // viewing their own page gets the report, not the controls.
  const isAdmin = useAppSelector(selectIsAdmin);
  const currentUserId = useAppSelector(selectCurrentUser)?.id;
  const [snap, setSnap] = useState<ApiDevSnapshot | null>(null);
  /**
   * Everyone this viewer can see, for the charts' reference lines only. The
   * snapshot endpoint is scoped server-side to exactly that set, so nothing here
   * is readable that Team analytics wouldn't already show — and only the pooled
   * four numbers reach the screen, never a figure beside a name.
   */
  const [teamMembers, setTeamMembers] = useState<ApiDevSnapshot[]>([]);
  const [isSample, setIsSample] = useState(false);
  const [loading, setLoading] = useState(true);
  /**
   * Which half of the page you are looking at.
   *
   * Money used to sit interleaved with the work, which is how it came to
   * dominate a page that is meant to answer "what did this person do". Cost is
   * a real question, just a different one — so it gets its own view rather than
   * competing for the same scroll.
   */
  const [section, setSection] = useState<'work' | 'cost'>('work');
  const [win, setWin] = useState<WindowKey>('week');
  // "Live · {time}" + a manual refresh, matching the desktop app's own header.
  const [lastRefreshedAt, setLastRefreshedAt] = useState<number | null>(null);
  // Feeds start collapsed to the most recent FEED_LIMIT rows; these expand them.
  const [activitiesOpen, setActivitiesOpen] = useState(false);
  const [showAllCheckins, setShowAllCheckins] = useState(false);
  const cancelledRef = useRef(false);

  const loadSnapshot = useCallback(() => {
    setLoading(true);
    // The pool behind the chart reference lines. Deliberately outside the page's
    // own loading state: a viewer without team scope still gets the whole page,
    // just no lines, rather than an error over someone's work.
    ropeteamApi
      .snapshot()
      .then((s) => {
        if (!cancelledRef.current) setTeamMembers(Object.values(s.team ?? {}));
      })
      .catch(() => {
        if (!cancelledRef.current) setTeamMembers([]);
      });

    const fallback = () => {
      if (cancelledRef.current) return;
      if (isDemo) {
        setSnap(sampleSnapshot(userId, passedName ?? 'Member'));
        setIsSample(true);
      } else {
        // Real mode: no fabricated numbers — an honest "hasn't synced" state.
        setSnap(null);
        setIsSample(false);
      }
    };

    ropeteamApi
      .member(userId)
      .then((s) => {
        if (cancelledRef.current) return;
        // Real numbers only when their app has actually synced something.
        const synced = Boolean(s && ((s.trail?.length ?? 0) > 0 || (s.sessions?.length ?? 0) > 0));
        if (synced) {
          setSnap(s);
          setIsSample(false);
        } else {
          fallback();
        }
      })
      .catch(fallback)
      .finally(() => {
        if (cancelledRef.current) return;
        setLoading(false);
        setLastRefreshedAt(Date.now());
      });
  }, [userId, passedName, isDemo]);

  useEffect(() => {
    cancelledRef.current = false;
    loadSnapshot();
    return () => {
      cancelledRef.current = true;
    };
  }, [loadSnapshot]);

  const range = useMemo(() => rangeFor(win, snap?.windows), [win, snap?.windows]);

  /**
   * The selected window as the story API's `from` (ISO), floored to local
   * midnight so it stays stable within a day — the server caches stories per
   * (member, windowFrom), so a churning start would miss the cache on every
   * render. Undefined for All Time, which the API reads as "from the epoch".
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
   * out rather than shown in every window — an undated row can't honestly claim
   * to belong to "Yesterday". `undated` counts them so the page can say so.
   */
  const { sessions, undated } = useMemo(() => {
    const all = snap?.sessions ?? [];
    return {
      sessions: all.filter((s) => inRange(s.startedAt)),
      undated: all.filter((s) => !s.startedAt).length,
    };
  }, [snap, inRange]);

  /**
   * True when the buffer is full AND its oldest retained row starts after the
   * window opens — i.e. there was activity in this range that the server has
   * already dropped. An empty list then means "not kept", not "didn't happen".
   */
  const truncated = useMemo(() => {
    const all = snap?.sessions ?? [];
    if (all.length < SESSION_CAP) return false;
    const oldest = Math.min(
      ...all.map((s) => (s.startedAt ? Date.parse(s.startedAt) : Infinity)).filter(Number.isFinite),
    );
    return Number.isFinite(oldest) && oldest > range.from;
  }, [snap, range]);

  // Cost/input-over-time source. The hourly trail only spans the last ~7 days
  // by default (Ropeteam's TRAIL_DAYS, unless a team history-start widens it),
  // so any window ≥ a month would just re-show that same 7-day slice — which is
  // why "This Month" looked identical to "This Week". Month/Quarter/Year/All
  // therefore read from the daily-bucketed twin, which reaches back years over
  // the member's full local history; Today/Week keep the finer hourly series.
  // cost/words on either series are only present once the desktop app syncs
  // them (older clients only ever sent tok).
  const usesDailyTrail =
    win === 'month' || win === 'quarter' || win === 'year' || win === 'all';

  /**
   * Reference lines for the two effort charts, pooled from the trailing daily
   * values of every member this viewer can see — a day reads against how the
   * team works, which the subject's own past cannot answer. Not the window on
   * screen, so switching timeframe does not move the baseline under the
   * reader's feet. Active days only; suppressed below five of them, and below
   * two contributing members, where "team" would just be one person.
   */
  const costBaseline = useMemo(
    () => teamEffortBaseline(teamMembers, (m) => baselineDaysOf(m).map((p) => p.cost)),
    [teamMembers],
  );
  // The same pool for the token series the chart falls back to when dollars are
  // off — always pooled on the metric being plotted, never one against another.
  const tokenBaseline = useMemo(
    () => teamEffortBaseline(teamMembers, (m) => baselineDaysOf(m).map((p) => p.tok)),
    [teamMembers],
  );
  const wordsBaseline = useMemo(
    () => teamEffortBaseline(teamMembers, (m) => baselineDaysOf(m).map((p) => p.words)),
    [teamMembers],
  );
  // Whichever series the trend chart is actually plotting.
  const trailBaseline = showCost ? costBaseline : tokenBaseline;
  const trail = useMemo(
    () =>
      (usesDailyTrail ? (snap?.dailyTrail ?? []) : (snap?.trail ?? []))
        .filter((p) => inRange(p.t))
        .map((p) => ({
          t: new Date(p.t).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }),
          tok: p.tok,
          cost: p.cost,
          words: p.words,
        })),
    [snap, inRange, usesDailyTrail],
  );

  // The trail only carries cost/words once the desktop app syncs them — hide
  // the Cost toggle and the input-over-time panel entirely rather than show a
  // chart that's silently all zeroes for members on an older app version.
  const trailHasCost = trail.some((p) => typeof p.cost === 'number');
  const trailHasWords = trail.some((p) => typeof p.words === 'number');

  // Top projects — grouped from the sessions in this window: Sessions/Tokens/
  // Cost only, a fallback for clients that predate the windowed, per-project
  // token-type rollup below.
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
      // Ranked by whatever the table actually prints, so "Top projects" is not
      // ordered by a column the reader cannot see.
      .sort((a, b) => (showCost ? b.cost - a.cost : b.tokens - a.tokens))
      .slice(0, 12);
  }, [sessions, showCost]);

  // Sub-task costs, flattened across the window's sessions.
  const subTasks = useMemo(
    () =>
      sessions
        .flatMap((s) => s.subTasks ?? [])
        .sort((a, b) => b.costUsd - a.costUsd)
        .slice(0, 8),
    [sessions],
  );

  // Their own real check-ins, straight off the synced snapshot — same source
  // and order (newest first) as the Ropeteam page and the Teams drawer.
  const checkins = snap?.checkins ?? [];

  // Collapsed to the most recent FEED_LIMIT until the user expands the feed.
  const visibleCheckins = showAllCheckins ? checkins : checkins.slice(0, FEED_LIMIT);

  // Grouped by calendar day (Today / Yesterday / a short date) so a run of
  // check-ins from the same sitting reads as one cluster instead of blending
  // into one continuous list — entries stay newest-first within each group.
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

  // ---- "Recent" card data — the deleted profile modal's "who is this, right
  // now" content, now living on the page. Same snapshot the rest of the page
  // reads (nothing extra fetched), and deliberately unwindowed: recent means
  // latest known, whatever tab the tiles are on. ----

  // Status in the dashboard's shared vocabulary (STATUS_META): a live belay
  // alert wins, an active device reads on-track, a same-day check-in without
  // one reads checked-in, and anything else is honestly "no signal".
  const recentStatus: MemberStatus = useMemo(() => {
    if (!snap) return 'idle';
    if (belayStatus(snap).blocked) return 'blocked';
    if (snap.status === 'active') return 'on-track';
    const today = new Date().toDateString();
    if ((snap.checkins ?? []).some((c) => new Date(c.ts).toDateString() === today))
      return 'checked-in';
    return 'idle';
  }, [snap]);

  const recentCheckins = useMemo(
    () =>
      [...(snap?.checkins ?? [])].sort((a, b) => (b.ts ?? '').localeCompare(a.ts ?? '')).slice(0, 4),
    [snap],
  );

  const recentSessions = useMemo(
    () =>
      [...(snap?.sessions ?? [])]
        .sort((a, b) => (b.startedAt ?? '').localeCompare(a.startedAt ?? ''))
        .slice(0, 3),
    [snap],
  );

  // Projects derived from the live sitting + session set, as the modal did.
  const recentProjects = useMemo(() => {
    const set = new Set<string>();
    if (snap?.live?.project) set.add(snap.live.project);
    for (const s of snap?.sessions ?? []) if (s.project) set.add(s.project);
    return [...set].slice(0, 6);
  }, [snap]);

  // Latest build shot per synced session — report items join on these, and
  // the story shows the window's strip under its narrative.
  const shotsBySession = useMemo(() => {
    const m = new Map<string, StripShot>();
    for (const s of snap?.sessions ?? []) {
      if (s.shot) m.set(s.sessionId, { ...s.shot, sessionId: s.sessionId });
    }
    return m;
  }, [snap]);

  const storyShots = useMemo(
    () =>
      [...shotsBySession.values()]
        .filter((sh) => !storyFrom || sh.ts >= storyFrom)
        .sort((a, b) => (b.ts || '').localeCompare(a.ts || '')),
    [shotsBySession, storyFrom],
  );

  const lastCall = useMemo(
    () => [...(snap?.checkinCalls ?? [])].sort((a, b) => (b.ts ?? '').localeCompare(a.ts ?? ''))[0],
    [snap],
  );

  if (loading) {
    return <LoadingState label="Loading their analytics…" />;
  }

  const w: ApiRopeUsageWindow | undefined = windowFor(snap?.windows, win);
  const winLabel = WINDOWS.find((o) => o.k === win)?.label ?? '';
  // The roster (or nav-state) name wins — the snapshot's copy can be stale.
  const memberName = passedName ?? snap?.name;
  const chartBucketLabel = usesDailyTrail ? 'bucketed daily' : 'bucketed hourly';

  // Today's work line for the Recent card — the live sitting when there is
  // one, else today's synced totals; nothing when the day is genuinely quiet.
  const todayWin = snap?.windows?.today;
  const todayHasWork = Boolean(
    todayWin && (todayWin.cost > 0 || todayWin.prompts > 0 || todayWin.tokens > 0),
  );
  const recentMeta = STATUS_META[recentStatus];

  // Real per-project Requests/Input/Output/Cache-read/Cost, windowed the same
  // as the KPI tiles — matches the desktop app's own Top-projects table
  // exactly. Present once the desktop app syncs it; older clients fall back
  // to the session-grouped Sessions/Tokens/Cost table (`fallbackProjects`).
  const richProjects = w?.projects;
  const hasRichProjects = Boolean(richProjects && richProjects.length > 0);

  // Real per-model rollup windowed the same way, replacing the flat,
  // unwindowed `snap.models` once the desktop app syncs it — so "Cost by
  // model"/"Model breakdown" respect whichever window is selected, matching
  // the desktop app (older clients fall back to the flat field).
  const richModelsRaw = w?.models && w.models.length > 0 ? w.models : snap?.models;
  // Ranked by whatever the panel prints, so the donut and its legend still read
  // top-down when the share is measured in tokens rather than dollars.
  const richModels = richModelsRaw
    ? [...richModelsRaw].sort((a, b) => (showCost ? b.cost - a.cost : b.tokens - a.tokens))
    : undefined;

  // Tokens by type — only present once the desktop app syncs the breakdown
  // (older clients only ever sent the total), matching the desktop app's own
  // "Tokens by type" chart for the same selected window.
  const tokenTypeData = [
    { name: 'Input', value: w?.inputTokens, color: SERIES[0] },
    { name: 'Output', value: w?.outputTokens, color: SERIES[1] },
    { name: 'Cache write', value: w?.cacheWriteTokens, color: SERIES[2] },
    { name: 'Cache read', value: w?.cacheReadTokens, color: SERIES[3] },
  ].filter((d): d is { name: string; value: number; color: string } => (d.value ?? 0) > 0);

  return (
    <div className="flex flex-col gap-6">
      {/* Header */}
      <div className="flex flex-col gap-3">
        {/* Came from a card on the Analytics grid, or from a graph/drawer button */}
        {orgMember ? (
          <Link
            to="/analytics"
            className="flex w-fit items-center gap-1.5 n-label-medium text-text-secondary transition-colors hover:text-text-primary"
          >
            <ChevronLeft size={14} /> Back to Analytics
          </Link>
        ) : (
          <button
            type="button"
            // navigate(-1) rather than a /teams link: it keeps whichever team was
            // selected there, which a fresh route load would drop.
            onClick={() => navigate(-1)}
            className="flex w-fit items-center gap-1.5 n-label-medium text-text-secondary transition-colors hover:text-text-primary"
          >
            <ChevronLeft size={14} /> {fromTeam ? 'Back to Team' : 'Back'}
          </button>
        )}
        <div className="flex flex-wrap items-center gap-4">
          <UserAvatar name={memberName ?? '—'} avatarUrl={snap?.avatarDataUrl} size={56} />
          <div>
            <p className="eyebrow">Analytics</p>
            <h1 className="mt-1.5 h-title text-text-primary">
              {memberName ?? 'Member'}
              {snap?.role ? <span className="n-p2 text-text-muted"> · {snap.role}</span> : null}
            </h1>
            <p className="n-p3 mt-0.5 text-text-secondary">
              Human input &amp; AI output, over time — from their Ropeteam data.
            </p>
          </div>

          {/* Honest provenance: real once their device syncs, sample only in demo mode */}
          <div className="ml-auto flex shrink-0 items-center gap-2">
            <span
              className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 n-label-medium"
              style={
                isSample
                  ? { borderColor: withAlpha(AMBER, 0.4), background: withAlpha(AMBER, 0.12), color: AMBER }
                  : snap
                    ? { borderColor: withAlpha(GREEN, 0.4), background: withAlpha(GREEN, 0.12), color: GREEN }
                    : {
                        borderColor: 'rgba(255,255,255,.15)',
                        background: 'rgba(255,255,255,.05)',
                        color: 'var(--text-secondary, #9b9b9b)',
                      }
              }
            >
              <Radio size={12} />
              {isSample ? 'Sample data' : snap ? 'Live' : 'No activity yet'}
              {lastRefreshedAt && ` · ${new Date(lastRefreshedAt).toLocaleTimeString()}`}
            </span>
            {/* Gated on the member having ANY sessions, not on the selected
                window holding some: on a Monday "This Week" is empty for almost
                everyone, and the button vanishing reads as a missing feature.
                The dialog has its own empty-window copy. */}
            {(snap?.sessions?.length ?? 0) > 0 && (
              <button
                type="button"
                onClick={() => setActivitiesOpen(true)}
                className="flex shrink-0 items-center gap-1.5 rounded-lg border border-white/10 bg-white/5 px-3 py-1.5 n-label-medium text-text-secondary transition-colors hover:bg-white/[0.09] hover:text-text-primary"
              >
                <ListChecks size={13} /> Activities
              </button>
            )}
            <button
              type="button"
              onClick={loadSnapshot}
              disabled={loading}
              title="Refresh now"
              aria-label="Refresh now"
              className="grid h-7 w-7 shrink-0 place-items-center rounded-full border border-white/10 bg-white/5 text-text-secondary transition-colors hover:text-text-primary disabled:opacity-50"
            >
              <RefreshCw size={13} className={loading ? 'animate-spin' : undefined} />
            </button>
          </div>
        </div>
      </div>

      {!snap ? (
        <div className="rounded-2xl border border-dashed border-white/10 bg-white/[0.02] px-6 py-14 text-center">
          <p className="n-p2 text-text-secondary">Nothing to show yet.</p>
          <p className="mt-1.5 n-p3 text-text-muted">
            Their analytics appear here once they start working. Nothing is estimated in the
            meantime.
          </p>
        </div>
      ) : (
        <>
          {/* Work vs Cost, across the top. With dollars off the second half is
              still worth reading — it is the same consumption view measured in
              tokens — so it is named for what it shows. */}
          <nav className="flex flex-wrap items-center gap-2" aria-label="Section">
            {(['work', 'cost'] as const).map((k) => (
              <button
                key={k}
                type="button"
                onClick={() => setSection(k)}
                aria-current={section === k ? 'page' : undefined}
                className={
                  'rounded-lg border px-4 py-1.5 n-label-medium transition-colors ' +
                  (section === k
                    ? 'border-primary-border bg-primary/10 text-text-primary'
                    : 'border-white/10 bg-white/[0.03] text-text-secondary hover:text-text-primary')
                }
              >
                {k === 'work' ? 'Work' : showCost ? 'Cost' : 'Usage'}
              </button>
            ))}
          </nav>

          {/* One timeframe control for the whole page — the story, the tiles and
              the charts all read `win`, so it sits above everything it governs. */}
          <div className="inline-flex w-fit rounded-full border border-white/10 bg-white/5 p-0.5">
            {WINDOWS.map((o) => (
              <button
                key={o.k}
                type="button"
                onClick={() => setWin(o.k)}
                className={
                  'rounded-full px-3.5 py-1.5 n-label-medium transition-colors ' +
                  (win === o.k
                    ? 'bg-white/10 text-text-primary'
                    : 'text-text-secondary hover:text-text-primary')
                }
              >
                {o.label}
              </button>
            ))}
          </div>

          {section === 'work' && (
          <>
          {/* The work report leads: what was produced, what is stuck, and whether
              the effort was worth it. The narrative story and the raw numbers
              below are its supporting evidence. Sample mode is excluded — there
              is no real report for a fabricated member. */}
          {!isSample && (
            <WorkReportCard
              memberId={userId}
              from={storyFrom}
              windowLabel={winLabel}
              canAdjust={isAdmin}
              onOpenSessions={() => setActivitiesOpen(true)}
              shots={shotsBySession}
            />
          )}

          {/* Only for someone else's page — you don't prep a 1:1 with yourself. */}
          {!isSample && isAdmin && userId !== currentUserId && (
            <OneOnOneCard
              memberId={userId}
              memberName={memberName}
              from={storyFrom}
              windowLabel={winLabel}
            />
          )}

          {!isSample && (
            <ProgressStoryCard
              memberId={userId}
              memberName={memberName}
              from={storyFrom}
              windowLabel={winLabel}
              lastActivity={snap.lastActivity}
              status={snap.status}
              shots={storyShots}
            />
          )}

          <div className="flex flex-col gap-3">
            {/* quarter/year/all only exist once the desktop app syncs them —
                an honest message rather than tiles quietly reading "$0". */}
            {!w ? (
              <p className="n-p3 text-text-muted">
                No {winLabel.toLowerCase()} totals for them yet.
              </p>
            ) : (
              <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                {/* The headline is effort. With dollars off, tokens take the
                    lead tile outright and requests take the second — the row
                    stays four wide rather than opening a hole where spend was. */}
                {showCost ? (
                  <>
                    <StatTile
                      size="lg"
                      label="Total cost"
                      value={fmtUsd(w.cost)}
                      color={GREEN}
                      sub={`${fmtInt(w.requests)} requests`}
                    />
                    <StatTile
                      size="lg"
                      label="AI tokens out"
                      value={fmtTokens(w.tokens)}
                      color={ACCENT}
                      sub={
                        typeof w.outputTokens === 'number'
                          ? `Output ${fmtTokens(w.outputTokens)}`
                          : undefined
                      }
                    />
                  </>
                ) : (
                  // Same tile set and labels as the desktop app — "AI tokens
                  // out 74M · Output 101K" read as a contradiction when the big
                  // number was actually the total.
                  <>
                    <StatTile
                      size="lg"
                      label="Total tokens"
                      value={fmtTokens(w.tokens)}
                      color={GREEN}
                      sub={`${fmtInt(w.requests)} requests`}
                    />
                    <StatTile
                      size="lg"
                      label="Output tokens"
                      value={fmtTokens(w.outputTokens ?? 0)}
                      color={ACCENT}
                      sub={
                        typeof w.inputTokens === 'number'
                          ? `Input ${fmtTokens(w.inputTokens)}`
                          : undefined
                      }
                    />
                  </>
                )}
                <StatTile
                  size="lg"
                  label="Words typed"
                  value={fmtInt(w.words)}
                  color={SERIES[0]}
                  sub={`${fmtInt(w.prompts)} prompts`}
                />
                <StatTile
                  size="lg"
                  label="Leverage"
                  value={w.words ? fmtLeverage(w.tokens / w.words) : '—'}
                  color={AXIS}
                  sub="AI tokens per word typed"
                />
              </div>
            )}
          </div>

          {/* Recent — the old profile modal's content as a proper section:
              current status, today's work, the latest check-ins and sessions.
              Everything reads the snapshot already fetched above. */}
          <div className="flex flex-col gap-4 rounded-2xl border border-white/10 bg-white/[0.04] p-5 md:p-6">
            <p className="eyebrow">Recent</p>

            {/* Status line + today's work */}
            <div className="flex flex-col gap-2">
              <p className="flex items-center gap-2">
                <span
                  className="h-2 w-2 shrink-0 rounded-full"
                  style={{ background: recentMeta.color }}
                />
                <span className="n-p3-medium text-text-primary">{recentMeta.label}</span>
                <span className="n-label-regular text-text-muted">
                  · last active {snap?.lastActivity ? timeAgo(snap.lastActivity) : 'never'}
                </span>
              </p>
              {snap?.live ? (
                <p className="n-p3 text-text-secondary">
                  Right now — {snap.live.text}
                  {snap.live.project && (
                    <span className="text-text-muted"> ({snap.live.project})</span>
                  )}
                </p>
              ) : todayHasWork && todayWin ? (
                <p className="n-p3 text-text-secondary">
                  Today — {fmtTokens(todayWin.tokens)} tokens · {fmtInt(todayWin.prompts)} prompts
                  {showCost && ` · ${fmtUsd(todayWin.cost)}`}
                </p>
              ) : null}
            </div>

            <div className="grid grid-cols-1 gap-x-6 gap-y-4 lg:grid-cols-2">
              {/* Latest check-ins + the last recorded check-in call */}
              <div className="flex flex-col gap-2">
                <p className="n-label-semibold uppercase tracking-wide text-text-muted">
                  Check-ins
                </p>
                {recentCheckins.length === 0 ? (
                  <p className="n-label-regular text-text-dim">No check-ins yet.</p>
                ) : (
                  recentCheckins.map((c, i) => (
                    <p key={i} className="flex items-center gap-2">
                      <span
                        className="h-1.5 w-1.5 shrink-0 rounded-full"
                        style={{
                          background: CHECKIN_TYPE_COLOR[c.type] ?? CHECKIN_TYPE_COLOR.note,
                        }}
                      />
                      <span className="min-w-0 flex-1 truncate n-p3 text-text-secondary">
                        {c.text}
                      </span>
                      <span className="shrink-0 n-label-regular tabular-nums text-text-dim">
                        {timeAgo(c.ts)}
                      </span>
                    </p>
                  ))
                )}
                {lastCall && (
                  // Indented past the check-in bullets above it (dot + gap), so
                  // the column reads as one left edge rather than two.
                  <p className="line-clamp-2 pl-3.5 n-label-regular text-text-muted">
                    Last check-in call · {timeAgo(lastCall.ts)}
                    {lastCall.summary ? ` — ${lastCall.summary}` : ''}
                  </p>
                )}
              </div>

              {/* Latest sessions + the projects they touch */}
              <div className="flex flex-col gap-2">
                <p className="n-label-semibold uppercase tracking-wide text-text-muted">
                  Sessions
                </p>
                {recentSessions.length === 0 ? (
                  <p className="n-label-regular text-text-dim">No sessions synced yet.</p>
                ) : (
                  recentSessions.map((s) => (
                    <p key={s.sessionId} className="flex items-baseline gap-3">
                      <span className="min-w-0 flex-1 truncate n-p3 text-text-secondary">
                        {s.private ? 'Private session' : (s.title ?? 'Untitled session')}
                      </span>
                      {/* Each trailing column gets its own width, so the
                          project and date stay in line down the list instead of
                          sliding left whenever a figure is wider ($9.20 vs
                          $1164.16). */}
                      <span className="flex shrink-0 items-baseline gap-3 n-label-regular tabular-nums text-text-dim">
                        <span className="w-20 truncate text-right">{s.project ?? ''}</span>
                        <span className="w-24 text-right">
                          {(s.startedAt ?? s.endedAt) ? sessionWhen(s.startedAt ?? s.endedAt) : ''}
                        </span>
                        <span
                          className="w-20 text-right n-label-medium"
                          style={{ color: showCost ? GREEN : ACCENT }}
                        >
                          {showCost
                            ? fmtUsd(s.costUsd)
                            : s.tokens?.total
                              ? `${fmtTokens(s.tokens.total)} tok`
                              : ''}
                        </span>
                      </span>
                    </p>
                  ))
                )}
                {recentProjects.length > 0 && (
                  <div className="mt-0.5 flex flex-wrap gap-1.5">
                    {recentProjects.map((p) => (
                      <span
                        key={p}
                        className="rounded-full border border-white/10 bg-white/5 px-2.5 py-1 n-label-regular text-text-secondary"
                      >
                        {p}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {/* Newest build screenshot — visible even before a report cites it,
                so this page never shows less than the Overview drill-down. */}
            {snap.lastShot && (snap.lastShot.url || snap.lastShot.dataUrl) && (
              <div className="flex flex-col gap-2">
                <p className="n-label-semibold uppercase tracking-wide text-text-muted">
                  Latest build
                </p>
                <ShotStrip shots={[{ ...snap.lastShot, dataUrl: snap.lastShot.dataUrl ?? undefined }]} />
              </div>
            )}
          </div>

          </>
          )}

          {/* Cost over time / Your input over time — side by side, matching
              the desktop app's own layout. Both follow the page's single
              period switcher above, so choosing a window moves the KPI tiles
              and these trend charts together. Quarter/Year/All Time switch to
              the daily-bucketed trail so the chart has real data that far back
              — the hourly trail's ~83-day point cap can't reach those ranges. */}
          <div className="grid grid-cols-1 gap-6">
            {section === 'cost' && (
            <Panel
              title={showCost ? 'Cost over time' : 'Tokens over time'}
              sub={
                showCost
                  ? `${winLabel} · ${chartBucketLabel} · ${fmtUsd(w?.cost ?? 0)} total`
                  : `${winLabel} · ${chartBucketLabel} · ${fmtTokens(w?.tokens ?? 0)} total`
              }
            >
              {(showCost ? !trailHasCost : trail.length === 0) ? (
                <p className="n-p3 text-text-muted">
                  {showCost
                    ? 'No cost data synced yet for this range.'
                    : 'No token data synced yet for this range.'}
                </p>
              ) : (
                <div className="h-64 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    {/* Right margin holds the reference-line labels; "team
                        median" is wider than the "median" it replaced and would
                        otherwise run off the plot. */}
                    <AreaChart data={trail} margin={{ top: 8, right: 68, left: 0, bottom: 0 }}>
                      <defs>
                        {/* Green is the money colour on this page, so the token
                            series gets the neutral accent instead. */}
                        <linearGradient id="ma_cost" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="0%" stopColor={showCost ? GREEN : ACCENT} stopOpacity={0.4} />
                          <stop offset="100%" stopColor={showCost ? GREEN : ACCENT} stopOpacity={0} />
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
                      <Tooltip content={<CostTrailTooltip />} cursor={{ stroke: 'rgba(255,255,255,.2)' }} />
                      {/* Pooled across the team in view, and labelled as such —
                          a reader must never take the median for their own. */}
                      {trailBaseline && (
                        <>
                          <ReferenceLine y={trailBaseline.p90} stroke={AXIS} strokeDasharray="4 4" strokeOpacity={0.5} label={{ value: 'team top', position: 'right', fill: AXIS, fontSize: 10 }} />
                          <ReferenceLine y={trailBaseline.mean} stroke={AXIS} strokeDasharray="2 3" strokeOpacity={0.45} label={{ value: 'team avg', position: 'right', fill: AXIS, fontSize: 10 }} />
                          <ReferenceLine y={trailBaseline.p50} stroke={AXIS} strokeDasharray="6 3" strokeOpacity={0.45} label={{ value: 'team median', position: 'right', fill: AXIS, fontSize: 10 }} />
                          <ReferenceLine y={trailBaseline.p10} stroke={AXIS} strokeDasharray="4 4" strokeOpacity={0.35} label={{ value: 'team low', position: 'right', fill: AXIS, fontSize: 10 }} />
                        </>
                      )}
                      <Area
                        type="monotone"
                        dataKey={showCost ? 'cost' : 'tok'}
                        name={showCost ? 'Cost' : 'Tokens'}
                        stroke={showCost ? GREEN : ACCENT}
                        strokeWidth={2.4}
                        fill="url(#ma_cost)"
                      />
                    </AreaChart>
                  </ResponsiveContainer>
                </div>
              )}
            </Panel>
            )}

            {/* Your input over time — words typed is effort, not spend, so it
                stays on the Work side. Always renders its shell so a member
                without word data yet reads as "nothing yet", not as a panel
                that silently vanished. */}
            {section === 'work' && (
            <Panel
              title={
                <>
                  Your input over time · <span style={{ color: SERIES[0] }}>words you typed</span>
                </>
              }
              sub={`${winLabel} · ${chartBucketLabel} · ${fmtInt(
                w?.words ?? 0,
              )} words · ${fmtInt(w?.prompts ?? 0)} prompts`}
            >
              {!trailHasWords ? (
                <p className="n-p3 text-text-muted">No word data synced yet for this range.</p>
              ) : (
                <div className="h-56 w-full">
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
                      <Tooltip content={<InputTrailTooltip />} cursor={{ fill: 'rgba(255,255,255,.04)' }} />
                      {/* Words pooled against words — the pool always matches
                          the series under it. */}
                      {wordsBaseline && (
                        <>
                          <ReferenceLine y={wordsBaseline.p90} stroke={AXIS} strokeDasharray="4 4" strokeOpacity={0.5} label={{ value: 'team top', position: 'right', fill: AXIS, fontSize: 10 }} />
                          <ReferenceLine y={wordsBaseline.mean} stroke={AXIS} strokeDasharray="2 3" strokeOpacity={0.45} label={{ value: 'team avg', position: 'right', fill: AXIS, fontSize: 10 }} />
                          <ReferenceLine y={wordsBaseline.p50} stroke={AXIS} strokeDasharray="6 3" strokeOpacity={0.45} label={{ value: 'team median', position: 'right', fill: AXIS, fontSize: 10 }} />
                          <ReferenceLine y={wordsBaseline.p10} stroke={AXIS} strokeDasharray="4 4" strokeOpacity={0.35} label={{ value: 'team low', position: 'right', fill: AXIS, fontSize: 10 }} />
                        </>
                      )}
                      <Bar dataKey="words" name="Words" fill={SERIES[0]} radius={[3, 3, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              )}
            </Panel>
            )}
          </div>

          {/* Top projects — Requests/Input/Output/Cache-read/Cost, matching
              the desktop app's own project table exactly, once the desktop
              app syncs the per-project breakdown. Older clients fall back to
              a Sessions/Tokens/Cost table grouped from the session list. */}
          <Panel title="Top projects" sub={`Where the tokens went · ${winLabel}`}>
            {hasRichProjects && richProjects ? (
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left">
                  <thead>
                    <tr className="border-b border-white/10">
                      <th className="py-2 pr-3 n-label-semibold uppercase tracking-wide text-text-muted">
                        Project
                      </th>
                      <th className="py-2 pr-3 text-right n-label-semibold uppercase tracking-wide text-text-muted">
                        Requests
                      </th>
                      <th className="py-2 pr-3 text-right n-label-semibold uppercase tracking-wide text-text-muted">
                        Input
                      </th>
                      <th className="py-2 pr-3 text-right n-label-semibold uppercase tracking-wide text-text-muted">
                        Output
                      </th>
                      <th className="py-2 pr-3 text-right n-label-semibold uppercase tracking-wide text-text-muted">
                        Cache read
                      </th>
                      {showCost && (
                        <th className="py-2 text-right n-label-semibold uppercase tracking-wide text-text-muted">
                          Cost
                        </th>
                      )}
                    </tr>
                  </thead>
                  <tbody>
                    {richProjects.map((p) => (
                      <tr key={p.name} className="border-b border-white/[0.05] last:border-0">
                        <td
                          className="max-w-[160px] truncate py-2 pr-3 n-p3 text-text-secondary"
                          title={p.name}
                        >
                          {p.name}
                        </td>
                        <td className="py-2 pr-3 text-right n-p3 text-text-secondary">
                          {fmtInt(p.requests)}
                        </td>
                        <td className="py-2 pr-3 text-right n-p3 text-text-secondary">
                          {fmtTokens(p.inputTokens ?? 0)}
                        </td>
                        <td className="py-2 pr-3 text-right n-p3 text-text-secondary">
                          {fmtTokens(p.outputTokens ?? 0)}
                        </td>
                        <td className="py-2 pr-3 text-right n-p3 text-text-secondary">
                          {fmtTokens(p.cacheReadTokens ?? 0)}
                        </td>
                        {showCost && (
                          <td className="py-2 text-right n-label-medium" style={{ color: GREEN }}>
                            {fmtUsd(p.cost)}
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : fallbackProjects.length === 0 ? (
              <p className="n-p3 text-text-muted">No project data yet.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left">
                  <thead>
                    <tr className="border-b border-white/10">
                      <th className="py-2 pr-3 n-label-semibold uppercase tracking-wide text-text-muted">
                        Project
                      </th>
                      <th className="py-2 pr-3 text-right n-label-semibold uppercase tracking-wide text-text-muted">
                        Sessions
                      </th>
                      <th className="py-2 pr-3 text-right n-label-semibold uppercase tracking-wide text-text-muted">
                        Tokens
                      </th>
                      {showCost && (
                        <th className="py-2 text-right n-label-semibold uppercase tracking-wide text-text-muted">
                          Cost
                        </th>
                      )}
                    </tr>
                  </thead>
                  <tbody>
                    {fallbackProjects.map((p) => (
                      <tr key={p.name} className="border-b border-white/[0.05] last:border-0">
                        <td
                          className="max-w-[160px] truncate py-2 pr-3 n-p3 text-text-secondary"
                          title={p.name}
                        >
                          {p.name}
                        </td>
                        <td className="py-2 pr-3 text-right n-p3 text-text-secondary">
                          {fmtInt(p.sessions)}
                        </td>
                        <td className="py-2 pr-3 text-right n-p3 text-text-secondary">
                          {fmtTokens(p.tokens)}
                        </td>
                        {showCost && (
                          <td className="py-2 text-right n-label-medium" style={{ color: GREEN }}>
                            {fmtUsd(p.cost)}
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>

          {/* Cost by model — donut + simple legend, matching the desktop
              app's own "Cost by model" card exactly (name + cost only; the
              requests/tokens breakdown lives in the separate Model breakdown
              table below, same as the desktop app's own layout). Reads the
              windowed rollup once the desktop app syncs it, so this respects
              the selected window like desktop does — falls back to the flat,
              unwindowed snapshot field for older clients. */}
          {section === 'cost' && (
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          {(richModels ?? []).length > 0 && (
            <Panel
              title={showCost ? 'Cost by model' : 'Tokens by model'}
              sub={`${showCost ? 'Share of spend' : 'Share of tokens'} · ${winLabel}`}
            >
              <div className="flex items-center gap-4">
                <div className="h-48 w-1/2 min-w-[180px]">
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
                      <Tooltip content={<ChartTip unit={showCost ? 'usd' : 'tok'} />} />
                    </PieChart>
                  </ResponsiveContainer>
                </div>
                <div className="flex flex-1 flex-col gap-2">
                  {(richModels ?? []).map((m, i) => (
                    <div key={m.name} className="flex items-center justify-between gap-3">
                      <span className="inline-flex min-w-0 items-center gap-2 truncate n-p3 text-text-secondary">
                        <span
                          className="h-2.5 w-2.5 shrink-0 rounded-sm"
                          style={{ background: SERIES[i % SERIES.length] }}
                        />
                        {m.name}
                      </span>
                      <span className="n-label-medium text-text-primary">
                        {showCost ? fmtUsd(m.cost) : fmtTokens(m.tokens)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </Panel>
          )}

          {/* Model breakdown — Model/Requests/Tokens/Cost, matching the
              desktop app's own separate breakdown table. Same windowed
              rollup, same fallback, as "Cost by model" above. */}
          {(richModels ?? []).length > 0 && (
            <Panel
              title="Model breakdown"
              sub={`${showCost ? 'Cost, requests, and tokens' : 'Requests and tokens'} per model · ${winLabel}`}
            >
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left">
                  <thead>
                    <tr className="border-b border-white/10">
                      <th className="py-2 pr-3 n-label-semibold uppercase tracking-wide text-text-muted">
                        Model
                      </th>
                      <th className="py-2 pr-3 text-right n-label-semibold uppercase tracking-wide text-text-muted">
                        Requests
                      </th>
                      <th className="py-2 pr-3 text-right n-label-semibold uppercase tracking-wide text-text-muted">
                        Tokens
                      </th>
                      {showCost && (
                        <th className="py-2 text-right n-label-semibold uppercase tracking-wide text-text-muted">
                          Cost
                        </th>
                      )}
                    </tr>
                  </thead>
                  <tbody>
                    {(richModels ?? []).map((m, i) => (
                      <tr key={m.name} className="border-b border-white/[0.05] last:border-0">
                        <td className="py-2 pr-3 n-p3 text-text-secondary">
                          <span className="inline-flex min-w-0 items-center gap-2 truncate">
                            <span
                              className="h-2.5 w-2.5 shrink-0 rounded-sm"
                              style={{ background: SERIES[i % SERIES.length] }}
                            />
                            {m.name}
                          </span>
                        </td>
                        <td className="py-2 pr-3 text-right n-p3 text-text-secondary">
                          {fmtInt(m.requests)}
                        </td>
                        <td className="py-2 pr-3 text-right n-p3 text-text-secondary">
                          {fmtTokens(m.tokens)}
                        </td>
                        {showCost && (
                          <td className="py-2 text-right n-label-medium" style={{ color: GREEN }}>
                            {fmtUsd(m.cost)}
                          </td>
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
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          {/* Tokens by type — matches the desktop app's own chart, only once
              the token-type breakdown is actually synced. */}
          {tokenTypeData.length > 0 && (
            <Panel title="Tokens by type" sub="Input · output · cache write · cache read">
              <div className="h-56 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={tokenTypeData} layout="vertical" margin={{ left: 8, right: 20 }}>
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
                    <Tooltip content={<ChartTip unit="tok" />} cursor={{ fill: 'rgba(255,255,255,.04)' }} />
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
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              <StatTile
                label="Climb stage"
                value={snap?.signals?.climbStage ?? '—'}
                color={ACCENT}
              />
              <StatTile
                label="Closure rate"
                // No device enrolled means no closure rate — "—", not "0%".
                value={
                  typeof snap?.signals?.closureRate === 'number' ? `${closurePct(snap)}%` : '—'
                }
                color={GREEN}
              />
              <StatTile
                label="Leverage ratio"
                value={
                  typeof snap?.signals?.leverageRatio === 'number'
                    ? fmtLeverage(snap.signals.leverageRatio)
                    : '—'
                }
                color={AXIS}
              />
              <StatTile
                label="Anchors adopted"
                // A count of anchors teammates reused — not a rate. Rendering it
                // as a percentage ranked 1 anchor (100%) above 4 (4%).
                value={
                  typeof snap?.signals?.anchorAdoption === 'number'
                    ? String(snap.signals.anchorAdoption)
                    : '—'
                }
                color={ACCENT}
              />
            </div>
          </Panel>
          </div>
          )}

          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          {/* Check-ins — their own real Doing/Blocker/Win/Note entries, not a score.
              Grouped by day (Today / Yesterday / date) so a run from the same
              sitting reads as one cluster; each row is a tight, left-aligned
              line — badge + time-of-day right together, then the text — rather
              than stretched edge-to-edge with the time pinned to the far side. */}
          <Panel title="Check-ins" sub="What they've logged, straight from their synced device">
            {checkins.length === 0 ? (
              <p className="n-label-regular text-text-dim">No check-ins yet.</p>
            ) : (
              <div className="flex flex-col gap-4">
                {checkinGroups.map((group) => (
                  <div key={group.label} className="flex flex-col gap-1.5">
                    <p className="n-label-semibold uppercase tracking-wide text-text-muted">
                      {group.label}
                    </p>
                    {group.entries.map((c, i) => (
                      <div
                        key={i}
                        className="flex items-center gap-2 rounded-lg border border-white/[0.06] bg-white/[0.03] px-3 py-2"
                      >
                        <CheckinTypeBadge type={c.type} resolved={isResolvedBlocker(snap, c)} />
                        <span className="shrink-0 n-label-regular text-text-dim">
                          {new Date(c.ts).toLocaleTimeString(undefined, {
                            hour: 'numeric',
                            minute: '2-digit',
                          })}
                        </span>
                        <span className="n-p3 text-text-secondary">{c.text}</span>
                      </div>
                    ))}
                  </div>
                ))}
              </div>
            )}
            {checkins.length > FEED_LIMIT && (
              <button
                type="button"
                onClick={() => setShowAllCheckins((v) => !v)}
                className="mt-3 n-label-medium text-text-muted transition-colors hover:text-text-primary"
              >
                {showAllCheckins
                  ? 'Show less'
                  : `Show ${checkins.length - FEED_LIMIT} more`}
              </button>
            )}
          </Panel>
          </div>

          {/* Sub-task costs. Sub-tasks carry a dollar figure and nothing else —
              no token total is synced per task — so with dollars off there is
              no honest metric to lead with and the panel stands down. */}
          {section === 'cost' && showCost && subTasks.length > 0 && (
            <Panel title="Costliest sub-tasks" sub="Per-task spend — resolved vs still circling">
              <div className="flex flex-col gap-1.5">
                {subTasks.map((t, i) => (
                  <div
                    key={i}
                    className="flex items-center justify-between gap-3 rounded-lg border border-white/[0.06] bg-white/[0.03] px-3 py-2"
                  >
                    <span className="flex min-w-0 items-center gap-2 truncate n-p3 text-text-secondary">
                      <span
                        className="h-1.5 w-1.5 shrink-0 rounded-full"
                        style={{ background: t.resolved ? GREEN : CORAL }}
                      />
                      <span className="truncate">{t.summary}</span>
                    </span>
                    <span className="shrink-0 n-label-medium text-text-primary">
                      {fmtUsd(t.costUsd)}
                    </span>
                  </div>
                ))}
              </div>
            </Panel>
          )}
        </>
      )}

      {activitiesOpen && (
        <ActivitiesDialog
          name={memberName ?? 'Member'}
          windowLabel={winLabel}
          sessions={sessions}
          undated={undated}
          truncated={truncated}
          onClose={() => setActivitiesOpen(false)}
        />
      )}
    </div>
  );
};

/**
 * The sessions feed as a popup — the same summaries the Sessions panel lists,
 * reachable from the header without scrolling the page.
 */
const ActivitiesDialog: React.FC<{
  name: string;
  windowLabel: string;
  sessions: ApiDevSnapshot['sessions'];
  /** Sessions with no start time — can't honestly be placed in a window. */
  undated: number;
  /** The snapshot's session buffer is full, so earlier activity is already gone. */
  truncated: boolean;
  onClose: () => void;
}> = ({ name, windowLabel, sessions, undated, truncated, onClose }) => {
  const showCost = useShowCost();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center bg-black/60 p-4 backdrop-blur-sm"
      onClick={onClose}
      role="presentation"
    >
      <div
        className="flex max-h-[80vh] w-full max-w-2xl flex-col rounded-2xl border border-white/10 bg-card-elevated shadow-[0_24px_60px_rgba(0,0,0,0.55)]"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label={`${name} activities`}
      >
        <div className="flex items-start justify-between gap-4 border-b border-white/[0.07] p-5">
          <div>
            {/* .eyebrow is line-height:1 with no margin, so anything directly
                under it collides with it — every eyebrow/title pair needs its
                own gap. */}
            <p className="eyebrow">Activities</p>
            <h2 className="mt-1.5 n-h4 text-text-primary">{name}</h2>
            <p className="n-label-regular mt-1 text-text-muted">
              {sessions.length} session{sessions.length === 1 ? '' : 's'} · {windowLabel} ·
              summaries only, never prompts or transcripts
              {undated > 0 && ` · ${undated} undated not shown`}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="grid h-8 w-8 shrink-0 place-items-center rounded-full border border-white/10 bg-white/5 text-text-secondary transition-colors hover:text-text-primary"
          >
            <X size={15} />
          </button>
        </div>
        <div className="flex flex-col gap-2 overflow-y-auto p-5">
          {truncated && sessions.length > 0 && (
            <p className="n-label-regular text-text-muted">
              Retention-limited: only the last {SESSION_CAP} sessions are kept, so this range may
              be missing earlier activity.
            </p>
          )}
          {sessions.length === 0 ? (
            <p className="n-p3 text-text-muted">
              {truncated
                ? 'Nothing kept for this range — the snapshot only retains the most recent sessions, so older activity has already been dropped.'
                : 'No sessions in this window.'}
            </p>
          ) : (
            sessions.map((s) => (
              <div
                key={s.sessionId}
                className="flex flex-col gap-1.5 rounded-xl border border-white/[0.07] bg-white/[0.03] p-3.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="flex min-w-0 items-center gap-2">
                    <span className="truncate n-p3-medium text-text-primary">
                      {s.title ?? 'Untitled session'}
                    </span>
                    {s.project && (
                      <span
                        className="shrink-0 rounded-md px-2 py-0.5 text-[11px] font-medium leading-none"
                        style={{ background: 'var(--surface, rgba(255,255,255,0.04))', color: 'var(--text-muted, #6b6b6b)' }}
                      >
                        {s.project}
                      </span>
                    )}
                  </span>
                  <span className="flex shrink-0 items-center gap-3 n-label-regular text-text-muted">
                    {s.tokens?.total ? <span>{fmtTokens(s.tokens.total)} tok</span> : null}
                    {showCost && (
                      <span className="n-label-medium" style={{ color: GREEN }}>
                        {fmtUsd(s.costUsd)}
                      </span>
                    )}
                  </span>
                </div>
                {s.description && <p className="n-p3 text-text-secondary">{s.description}</p>}
                {s.startedAt && (
                  <p className="n-label-regular text-text-dim">
                    {new Date(s.startedAt).toLocaleString('en-US', {
                      month: 'short',
                      day: 'numeric',
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                    {s.subTasks?.length ? ` · ${s.subTasks.length} sub-tasks` : ''}
                  </p>
                )}
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
};

export default MemberAnalytics;
