import React, { useEffect, useMemo, useState } from 'react';
import {
  ResponsiveContainer, AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip,
  PieChart, Pie, Cell, BarChart, Bar, ReferenceLine,
} from 'recharts';
import { ListChecks, X } from 'lucide-react';
import { WINDOWS, windowStart, bucketLabel, fmtUSD, fmtTokens, fmtInt } from '../lib/aggregate.js';
import { useShowCost } from '../lib/cost.js';
import {
  displayIdentity, toDevCardShape, belayStatus, closurePct, isResolvedBlocker, timeAgo,
} from '../lib/devshape.js';
import { useTeamSnapshot } from '../lib/use-team-snapshot.js';
import useTheme from '../lib/use-theme.js';
import { chartTheme, CappedBarCursor } from '../lib/chart-theme.js';
import { WinHeader, KPICard, CostTooltip, MODEL_COLORS, TOKEN_COLORS } from './WinChrome.jsx';
import WorkReport from './WorkReport.jsx';
import ProgressStory from './ProgressStory.jsx';
import ShotStrip from './ShotStrip.jsx';
import OneOnOne from './OneOnOne.jsx';

// The manager view of one member — the same page the web serves at
// /analytics/:id, panel for panel, off the synced DevSnapshot the team
// snapshot already carries. Everything the web reads (windowed models and
// projects, the token-type split, signals, check-ins, sub-tasks) is in that
// payload; it just wasn't being drawn here.

// What the API keeps per member: a rolling buffer, not history. A wide range
// can be retention-limited rather than genuinely empty, so say which.
const SESSION_CAP = 75; // MAX_SESSIONS_KEPT server-side — raised 20→50→75
// Rows a feed shows before collapsing the rest behind "Show more".
const FEED_LIMIT = 10;
const DAY_MS = 86_400_000;

const CHECKIN_LABEL = { doing: 'Working on', blocker: 'Blocker', win: 'Win', note: 'Done' };

const RECENT_META = {
  blocked: { label: 'Needs help', color: 'var(--coral)' },
  'on-track': { label: 'On track', color: 'var(--green)' },
  'checked-in': { label: 'Checked in', color: 'var(--accent)' },
  idle: { label: 'No signal', color: 'var(--text-faint)' },
};

// week/month read the calendar-aligned twins the device sends. The fallback is
// the point: an app too old to send them has only the rolling 7/30-day figure,
// and a 0 there reads as "no spend this week" rather than "not synced yet".
const usesCalendarTwin = (ws, k) =>
  (k === 'week' && Boolean(ws?.weekCalendar)) || (k === 'month' && Boolean(ws?.monthCalendar));

const windowFor = (ws, k) => {
  if (!ws) return undefined;
  if (k === 'week') return ws.weekCalendar || ws.week;
  if (k === 'month') return ws.monthCalendar || ws.month;
  return ws[k];
};

// The window as a real timestamp so everything under the tiles answers to it
// too — sessions, trail points and sub-tasks are all stamped, they just were
// never filtered. Keyed off the same condition as the tiles, so the two halves
// of the page can't end up on different bases for the same tab.
const rangeFrom = (k, ws) => {
  const now = new Date();
  if (k === 'week' && !usesCalendarTwin(ws, 'week')) return now.getTime() - 7 * DAY_MS;
  if (k === 'month' && !usesCalendarTwin(ws, 'month')) return now.getTime() - 30 * DAY_MS;
  return windowStart(k, now).getTime();
};

const sessionWhen = (iso) => {
  if (!iso) return '';
  const d = new Date(iso);
  return `${d.toLocaleDateString([], { day: 'numeric', month: 'short' })}, ${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
};

// `fitContent` sizes the panel to its contents instead of stretching to the
// tallest card in the row. Grid items stretch by default, so a short panel
// beside a fixed-height chart inflates and shows empty space inside its own
// border — which reads as a rendering bug, not a layout choice.
function Panel({ title, sub, fitContent, children }) {
  return (
    <div className={'card' + (fitContent ? ' card-fit' : '')}>
      <p className="panel-title">{title}</p>
      {sub && <p className="panel-sub">{sub}</p>}
      {children}
    </div>
  );
}

const NO_VALUE = '—';

function StatTile({ label, value, color }) {
  const empty = value === NO_VALUE;
  return (
    <div className="ma-tile">
      <div className="ma-tile-k">{label}</div>
      <div
        className={'ma-tile-v' + (empty ? ' empty-val' : '') + (String(value).length > 10 ? ' long' : '')}
        style={!empty && color ? { color } : undefined}
      >
        {value}
      </div>
    </div>
  );
}

// The percentile shape behind every reference line — mirrors effortBaseline in
// the web's data/effortBaseline.ts; change them together. Zero days are
// excluded so the median does not collapse for anyone who does not work seven
// days a week.
function effortBaseline(values) {
  const active = values.filter((v) => typeof v === 'number' && v > 0).sort((a, b) => a - b);
  if (active.length < 5) return null; // percentiles on 4 points are noise
  const at = (q) => active[Math.min(active.length - 1, Math.floor(q * active.length))];
  return {
    p10: at(0.1),
    p50: at(0.5),
    mean: Math.round(active.reduce((s, v) => s + v, 0) / active.length),
    p90: at(0.9),
    activeDays: active.length,
  };
}

// The same lines over the pooled daily values of every member the viewer can
// currently see. One contributing member is that person's own line wearing a
// team label, so it draws nothing instead.
function teamEffortBaseline(trails, pick) {
  const perMember = trails
    .map((t) => t.map(pick).filter((v) => typeof v === 'number' && v > 0))
    .filter((vals) => vals.length > 0);
  if (perMember.length < 2) return null;
  return effortBaseline(perMember.flat());
}

// Labels track the source — a team statistic under a personal-sounding label
// would read as the member's own past.
const TEAM_LABELS = { p90: 'team top', mean: 'team avg', p50: 'team median', p10: 'team low' };
const OWN_LABELS = { p90: 'top', mean: 'avg', p50: 'median', p10: 'low' };

// Four dashed lines, drawn the same way on every effort chart.
function BaselineLines({ base, labels, ReferenceLine, stroke }) {
  if (!base) return null;
  const line = (y, dash, op, label) => (
    <ReferenceLine
      key={label}
      y={y}
      stroke={stroke}
      strokeDasharray={dash}
      strokeOpacity={op}
      label={{ value: label, position: 'right', fill: stroke, fontSize: 9 }}
    />
  );
  return [
    line(base.p90, '4 4', 0.5, labels.p90),
    line(base.mean, '2 3', 0.45, labels.mean),
    line(base.p50, '6 3', 0.45, labels.p50),
    line(base.p10, '4 4', 0.35, labels.p10),
  ];
}

// The effort chart's tooltip with money off — the same bucket, measured in
// tokens. CostTooltip is still used when the setting is on.
function TokenTooltip({ active, payload }) {
  if (!active || !payload || !payload.length) return null;
  const p = payload[0].payload;
  return (
    <div className="tooltip">
      <div className="tt-b">{p.bucket}</div>
      <div className="tt-row">Tokens: {fmtTokens(p.tokens)}</div>
      {typeof p.words === 'number' && <div className="tt-row">Words typed: {fmtInt(p.words)}</div>}
    </div>
  );
}

// Where the back tab can lead, keyed by the nav mode the member was opened
// from (App.jsx passes it as `backTo`). Labels match the side rail.
const BACK_LABELS = {
  team: 'Team analytics',
  overview: 'Overview',
  feed: 'Feed',
  brain: 'The Climb',
  roles: 'Roles',
  teams2: 'Teams',
};

export default function MemberAnalytics({ memberId, goto, backTo, isAdmin, myId, fallbackSnapshot, isManager }) {
  // See AnalyticsWindow — the subscription is what recolours the charts.
  useTheme();
  const CT = chartTheme();
  // Money is one setting, off by default. Everything below reads tokens as the
  // measure of effort and only adds a dollar figure when this is on.
  const showCost = useShowCost();
  const { team, loading, error, refreshedAt, reload } = useTeamSnapshot();
  // A plain member's card comes from mySnapshot, not the synced team.
  const isSelf =
    !memberId || memberId === myId || (fallbackSnapshot && memberId === fallbackSnapshot.id);
  // The team read strips every session's build screenshot — a whole-roster
  // payload can't carry them — so this page fetches the member on its own to
  // get them back, presigned. Falls back to the team copy until it lands, and
  // stays on it if the server is older than this route.
  const [solo, setSolo] = useState(null);
  useEffect(() => {
    let live = true;
    setSolo(null);
    if (!memberId || isSelf || !window.tokenAPI?.syncMemberSnapshot) return undefined;
    window.tokenAPI
      .syncMemberSnapshot(memberId)
      .then((s) => { if (live && s && s.id && !s.error) setSolo(s); })
      .catch(() => {});
    return () => { live = false; };
  }, [memberId, isSelf, refreshedAt]);
  const raw = solo || team[memberId] || (isSelf ? fallbackSnapshot : null);
  const dev = useMemo(() => (raw ? toDevCardShape(raw) : null), [raw]);
  const name = dev ? displayIdentity(dev).name : '';

  // One timeframe control for the whole page — the report, the story, the
  // tiles and every chart read it, so there is no second per-panel switcher.
  const [win, setWin] = useState('week');
  // Work vs Cost. Money used to sit interleaved with the work, which is how it
  // came to dominate a page meant to answer "what did this person do". Same
  // split as the web twin — the two must not drift.
  const [section, setSection] = useState('work');
  const [activitiesOpen, setActivitiesOpen] = useState(false);
  const [showAllCheckins, setShowAllCheckins] = useState(false);

  const winLabel = WINDOWS.find((w) => w.key === win)?.label || win;

  // Every member the viewer can currently see, subject included. The team
  // snapshot this page already polls carries each one's dailyTrail, so pooling
  // costs no extra request. Trailing 90 days each, not the window on screen, so
  // switching timeframe does not move the lines under the reader's feet.
  const visibleTrails = useMemo(() => {
    const byId = new Map();
    for (const [id, m] of Object.entries(team)) {
      if (m) byId.set(m.id || id, (m.dailyTrail || []).slice(-90));
    }
    const selfId = fallbackSnapshot?.id || myId;
    if (fallbackSnapshot && selfId && !byId.has(selfId)) {
      byId.set(selfId, (fallbackSnapshot.dailyTrail || []).slice(-90));
    }
    return [...byId.values()];
  }, [team, fallbackSnapshot, myId]);

  // A plain member's own page has nobody else in scope, so there is no team to
  // pool from and the charts stay on that member's own history.
  const teamInScope = useMemo(
    () => visibleTrails.filter((t) => t.some((p) => (p.tok || 0) > 0 || (p.cost || 0) > 0 || (p.words || 0) > 0)).length >= 2,
    [visibleTrails],
  );

  const recentDaily = useMemo(() => (dev?.dailyTrail || []).slice(-90), [dev?.dailyTrail]);
  const costBaseline = useMemo(
    () => (teamInScope
      ? teamEffortBaseline(visibleTrails, (p) => p.cost || 0)
      : effortBaseline(recentDaily.map((p) => p.cost || 0))),
    [teamInScope, visibleTrails, recentDaily],
  );
  const wordsBaseline = useMemo(
    () => (teamInScope
      ? teamEffortBaseline(visibleTrails, (p) => p.words || 0)
      : effortBaseline(recentDaily.map((p) => p.words || 0))),
    [teamInScope, visibleTrails, recentDaily],
  );
  const tokensBaseline = useMemo(
    () => (teamInScope
      ? teamEffortBaseline(visibleTrails, (p) => p.tok || 0)
      : effortBaseline(recentDaily.map((p) => p.tok || 0))),
    [teamInScope, visibleTrails, recentDaily],
  );
  const baselineLabels = teamInScope ? TEAM_LABELS : OWN_LABELS;
  const from = useMemo(() => rangeFrom(win, dev?.windows), [win, dev?.windows]);

  // Floored to local midnight: the server caches stories per (member, from),
  // so a start that churns every render would miss the cache every time.
  const storyFrom = useMemo(() => {
    if (!from || from <= 0) return undefined;
    const d = new Date(from);
    d.setHours(0, 0, 0, 0);
    return d.toISOString();
  }, [from]);

  // Sessions with no startedAt are left out rather than shown in every window
  // — an undated row can't honestly claim to belong to "Yesterday".
  const { sessions, undated } = useMemo(() => {
    const all = dev?.sessions || [];
    const inRange = (iso) => {
      const t = iso ? Date.parse(iso) : NaN;
      return Number.isFinite(t) && t >= from;
    };
    return {
      sessions: all.filter((s) => inRange(s.startedAt)),
      undated: all.filter((s) => !s.startedAt).length,
    };
  }, [dev, from]);

  // Buffer full AND its oldest kept row starts after the window opens — so an
  // empty list here means "not kept", not "didn't happen".
  const truncated = useMemo(() => {
    const all = dev?.sessions || [];
    if (all.length < SESSION_CAP) return false;
    const stamps = all.map((s) => (s.startedAt ? Date.parse(s.startedAt) : NaN)).filter(Number.isFinite);
    if (stamps.length === 0) return false;
    return Math.min(...stamps) > from;
  }, [dev, from]);

  // The hourly trail only spans the last ~7 days, so any window ≥ a month
  // would just re-show that same slice — Month and wider read the daily twin,
  // which reaches back over the member's full local history.
  const usesDailyTrail = win === 'month' || win === 'quarter' || win === 'year' || win === 'all';
  const trail = useMemo(() => {
    const src = usesDailyTrail ? (dev?.dailyTrail || []) : (dev?.trail || []);
    return src
      .filter((p) => {
        const t = p.t ? Date.parse(p.t) : NaN;
        return Number.isFinite(t) && t >= from;
      })
      .map((p) => {
        const ts = new Date(p.t).getTime();
        return { ts, bucket: bucketLabel(ts, win), cost: p.cost, tokens: p.tok || 0, words: p.words, requests: 0 };
      })
      .sort((a, b) => a.ts - b.ts);
  }, [dev, from, usesDailyTrail, win]);

  // cost/words only ride the trail once the member's app syncs them — hide the
  // panel rather than draw a chart that's silently all zeroes on an old build.
  const trailHasCost = trail.some((p) => typeof p.cost === 'number');
  const trailHasWords = trail.some((p) => typeof p.words === 'number');
  const trailHasTokens = trail.some((p) => p.tokens > 0);

  // Grouped from this window's sessions — the fallback for clients that
  // predate the windowed per-project rollup below.
  const fallbackProjects = useMemo(() => {
    const by = new Map();
    for (const s of sessions) {
      const key = s.project || 'Unknown';
      const cur = by.get(key) || { cost: 0, tokens: 0, sessions: 0 };
      cur.cost += s.costUsd || 0;
      cur.tokens += s.tokens?.total || 0;
      cur.sessions += 1;
      by.set(key, cur);
    }
    return [...by.entries()]
      .map(([n, v]) => ({ name: n, cost: v.cost, tokens: v.tokens, sessions: v.sessions }))
      // Ranked by the column the reader can actually see.
      .sort((a, b) => (showCost ? b.cost - a.cost : b.tokens - a.tokens))
      .slice(0, 12);
  }, [sessions, showCost]);

  const subTasks = useMemo(
    () => sessions.flatMap((s) => s.subTasks || []).sort((a, b) => (b.costUsd || 0) - (a.costUsd || 0)).slice(0, 8),
    [sessions],
  );

  const checkins = dev?.checkins || [];
  const visibleCheckins = showAllCheckins ? checkins : checkins.slice(0, FEED_LIMIT);

  // Grouped by calendar day so a run from one sitting reads as one cluster
  // instead of blending into a continuous list.
  const checkinGroups = useMemo(() => {
    const dayLabel = (iso) => {
      const d = new Date(iso);
      const today = new Date();
      const yesterday = new Date(today);
      yesterday.setDate(yesterday.getDate() - 1);
      if (d.toDateString() === today.toDateString()) return 'Today';
      if (d.toDateString() === yesterday.toDateString()) return 'Yesterday';
      return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
    };
    const groups = [];
    for (const c of visibleCheckins) {
      const label = dayLabel(c.ts);
      const last = groups[groups.length - 1];
      if (last?.label === label) last.entries.push(c);
      else groups.push({ label, entries: [c] });
    }
    return groups;
  }, [visibleCheckins]);

  // ---- "Recent" — who is this, right now. Deliberately unwindowed: recent
  // means latest known, whatever tab the tiles are on. ----
  const recentStatus = useMemo(() => {
    if (!dev) return 'idle';
    if (belayStatus(dev).blocked) return 'blocked';
    if (dev.status === 'active') return 'on-track';
    const today = new Date().toDateString();
    if ((dev.checkins || []).some((c) => c.ts && new Date(c.ts).toDateString() === today)) return 'checked-in';
    return 'idle';
  }, [dev]);

  const recentCheckins = useMemo(
    () => [...(dev?.checkins || [])].sort((a, b) => (b.ts || '').localeCompare(a.ts || '')).slice(0, 4),
    [dev],
  );

  const recentSessions = useMemo(
    () => [...(dev?.sessions || [])].sort((a, b) => (b.startedAt || '').localeCompare(a.startedAt || '')).slice(0, 3),
    [dev],
  );

  const recentProjects = useMemo(() => {
    const set = new Set();
    if (dev?.live?.project) set.add(dev.live.project);
    for (const s of dev?.sessions || []) if (s.project) set.add(s.project);
    return [...set].slice(0, 6);
  }, [dev]);

  // Latest build shot per synced session — the report rows join on these.
  const shotsBySession = useMemo(() => {
    const m = new Map();
    for (const s of dev?.sessions || []) if (s.shot) m.set(s.sessionId, { ...s.shot, sessionId: s.sessionId });
    return m;
  }, [dev]);

  const lastCall = useMemo(
    () => [...(dev?.checkinCalls || [])].sort((a, b) => (b.ts || '').localeCompare(a.ts || ''))[0],
    [dev],
  );

  const refreshedStr = refreshedAt ? new Date(refreshedAt).toLocaleTimeString() : '—';

  if (!dev) {
    return (
      <div className="single-col">
        <WinHeader
          title={isSelf ? 'My work' : 'Analytics'}
          subtitle={isSelf ? 'Your report, story and activity' : 'Manager view'}
          live={false}
          updatedStr={loading ? 'Loading…' : 'Not synced yet'}
          onRefresh={reload}
        />
        {/* Back to wherever they drilled in from; Overview (the fallback) is
            manager-only. */}
        {(backTo ? BACK_LABELS[backTo] : isManager) && (
          <nav className="tabs">
            <button className="tab" onClick={() => goto(BACK_LABELS[backTo] ? backTo : 'overview')}>
              ← {BACK_LABELS[backTo] || 'Overview'}
            </button>
          </nav>
        )}
        <main className="content">
          <div className="ma-empty-page">
            <p>{loading ? 'Loading…' : 'Nothing to show yet.'}</p>
            <p className="ma-empty-sub">
              {error ||
                (isSelf
                  ? 'Your work appears here as you use Claude Code on this machine. Nothing is estimated in the meantime.'
                  : 'Their analytics appear here once they start working. Nothing is estimated in the meantime.')}
            </p>
          </div>
        </main>
      </div>
    );
  }

  const w = windowFor(dev.windows, win);
  const todayWin = dev.windows?.today;
  const todayHasWork = Boolean(todayWin && (todayWin.cost > 0 || todayWin.prompts > 0 || todayWin.tokens > 0));
  const meta = RECENT_META[recentStatus];
  const live = dev.status === 'away' ? null : dev.live;

  // Real per-project Requests/Input/Output/Cache-read/Cost, windowed the same
  // way the tiles are. Older clients fall back to the session-grouped table.
  const richProjects = w?.projects;
  const hasRichProjects = Boolean(richProjects && richProjects.length > 0);

  // Windowed model rollup, replacing the flat all-time field once the member's
  // app syncs it — so this respects the selected tab like everything else.
  const windowedModels = w?.models && w.models.length > 0;
  const models = windowedModels ? w.models : (dev.models || []);

  const tokenTypeData = [
    { name: 'Input', value: w?.inputTokens, key: 'input' },
    { name: 'Output', value: w?.outputTokens, key: 'output' },
    { name: 'Cache write', value: w?.cacheWriteTokens, key: 'cacheWrite' },
    { name: 'Cache read', value: w?.cacheReadTokens, key: 'cacheRead' },
  ].filter((d) => (d.value ?? 0) > 0);

  const leverage = w?.words ? Math.round(w.tokens / w.words) : 0;
  const chartBucket = usesDailyTrail ? 'bucketed daily' : 'bucketed hourly';

  return (
    <div className="single-col">
      <WinHeader
        title={`Analytics · ${name}`}
        subtitle="Manager view · this member's usage"
        updatedStr={refreshedStr}
        onRefresh={reload}
        actions={(dev.sessions?.length || 0) > 0 ? (
          <button
            type="button" className="refresh-btn" title="Sessions behind these numbers"
            style={{ display: 'flex', alignItems: 'center', gap: 6 }}
            onClick={() => setActivitiesOpen(true)}
          >
            <ListChecks size={13} /> Activities
          </button>
        ) : null}
      />
      <nav className="tabs">
        {/* No router in Ropeteam (single nav shell) — a tab back to wherever
            they drilled in from stands in for the web's breadcrumb link. */}
        {(backTo ? BACK_LABELS[backTo] : isManager) && (
          <button className="tab" onClick={() => goto(BACK_LABELS[backTo] ? backTo : 'overview')}>
            ← {BACK_LABELS[backTo] || 'Overview'}
          </button>
        )}
        {WINDOWS.map((o) => (
          <button key={o.key} className={'tab' + (o.key === win ? ' active' : '')} onClick={() => setWin(o.key)}>{o.label}</button>
        ))}
      </nav>

      {/* Work vs Cost, across the top — twin of the web. Both read the
          timeframe chosen above. */}
      <nav className="tabs section-tabs">
        <button className={'tab' + (section === 'work' ? ' active' : '')} onClick={() => setSection('work')}>Work</button>
        {/* Same tab either way — with money off it carries the token
            equivalents, so naming it Cost would promise figures it won't show. */}
        <button className={'tab' + (section === 'cost' ? ' active' : '')} onClick={() => setSection('cost')}>
          {showCost ? 'Cost' : 'Usage'}
        </button>
      </nav>

      <main className="content">
        {section === 'work' && (
        <>
        {/* The report leads: what was produced, what is stuck, whether the
            effort was worth it. The story and the numbers are its evidence. */}
        <WorkReport
          memberId={memberId}
          from={storyFrom}
          windowLabel={winLabel}
          canAdjust={!!isAdmin}
          onOpenSessions={() => setActivitiesOpen(true)}
          shots={shotsBySession}
        />

        {/* Only for someone else's page — you don't prep a 1:1 with yourself. */}
        {isAdmin && memberId !== myId && (
          <OneOnOne memberId={memberId} memberName={name} from={storyFrom} windowLabel={winLabel} />
        )}

        <ProgressStory dev={dev} hostWindow={{ from: storyFrom, label: winLabel }} />

        {!w ? (
          <p className="panel-sub" style={{ margin: 0 }}>
            Not synced yet for this range — their app hasn’t sent {winLabel.toLowerCase()} totals.
          </p>
        ) : (
          <section className="kpis">
            {/* The lead tile measures the window in tokens; the same window in
                dollars is what the setting adds. Never a hole. */}
            {showCost ? (
              <KPICard label="Total cost" value={fmtUSD(w.cost)} sub={`${fmtInt(w.requests)} requests`} color="var(--green)" />
            ) : (
              <KPICard label="Total tokens" value={fmtTokens(w.tokens)} sub={`${fmtInt(w.requests)} requests`} color="var(--green)" />
            )}
            <KPICard
              label={showCost ? 'AI tokens out' : 'Output tokens'}
              value={showCost ? fmtTokens(w.tokens) : fmtTokens(w.outputTokens || 0)}
              color="var(--accent)"
              sub={showCost
                ? (typeof w.outputTokens === 'number' ? `Output ${fmtTokens(w.outputTokens)}` : undefined)
                : (typeof w.inputTokens === 'number' ? `Input ${fmtTokens(w.inputTokens)}` : undefined)}
            />
            <KPICard label="Words typed" value={fmtInt(w.words)} sub={`${fmtInt(w.prompts)} prompts`} color="var(--text-dim)" />
            <KPICard label="Leverage" value={leverage ? `${fmtInt(leverage)}×` : '—'} sub="AI tokens per word typed" color="var(--accent2)" />
          </section>
        )}

        {/* Recent — current status, today's work, latest check-ins and
            sessions. All off the snapshot already loaded, nothing extra. */}
        <section className="card">
          <div className="md-sec-title">Recent</div>
          <p className="ma-status">
            <span className="ma-status-dot" style={{ background: meta.color }} />
            <span className="ma-status-label">{meta.label}</span>
            <span className="ma-status-when">· last active {timeAgo(dev.lastActivity)}</span>
          </p>
          {live ? (
            <p className="ma-status-line">
              Right now — {live.text}
              {live.project && <span style={{ color: 'var(--text-faint)' }}> ({live.project})</span>}
            </p>
          ) : todayHasWork ? (
            <p className="ma-status-line">
              Today — {fmtTokens(todayWin.tokens)} tokens · {fmtInt(todayWin.prompts)} prompts
              {showCost ? ` · ${fmtUSD(todayWin.cost)}` : ''}
            </p>
          ) : null}

          <div className="ma-recent-cols">
            <div>
              <div className="md-sec-title">Check-ins</div>
              {recentCheckins.length === 0 ? (
                <p className="ma-dim">No check-ins yet.</p>
              ) : recentCheckins.map((c, i) => (
                <div className="md-checkin" key={c.ts + i}>
                  <span className={'md-checkin-type ' + c.type}>{CHECKIN_LABEL[c.type] || c.type}</span>
                  <span className="md-checkin-text">{c.text}</span>
                  <span className="md-when">{timeAgo(c.ts)}</span>
                </div>
              ))}
              {lastCall && (
                <p className="ma-dim" style={{ marginTop: 8 }}>
                  Last check-in call · {timeAgo(lastCall.ts)}{lastCall.summary ? ` — ${lastCall.summary}` : ''}
                </p>
              )}
            </div>

            <div>
              <div className="md-sec-title">Sessions</div>
              {recentSessions.length === 0 ? (
                <p className="ma-dim">No sessions synced yet.</p>
              ) : recentSessions.map((s) => (
                <div className="ds-row" key={s.sessionId}>
                  <span className="ds-title">{s.private ? 'Private session' : (s.title || 'Untitled session')}</span>
                  {s.project && <span className="ds-proj">{s.project}</span>}
                  <span className="md-when">{sessionWhen(s.startedAt || s.endedAt)}</span>
                  <span className="ds-cost">
                    {showCost ? fmtUSD(s.costUsd || 0) : `${fmtTokens(s.tokens?.total || 0)} tok`}
                  </span>
                </div>
              ))}
              {recentProjects.length > 0 && (
                <div className="md-projects" style={{ marginTop: 8 }}>
                  {recentProjects.map((p) => <span className="md-project-pill" key={p}>{p}</span>)}
                </div>
              )}
            </div>
          </div>

          {/* Newest build screenshot — visible even before a report cites it,
              so this page never shows less than the Overview drill-down. */}
          {dev.lastShot && (dev.lastShot.url || dev.lastShot.dataUrl) && (
            <div style={{ marginTop: 12 }}>
              <div className="md-sec-title">Latest build</div>
              <ShotStrip shots={[dev.lastShot]} />
            </div>
          )}
        </section>

        </>
        )}

        {/* One panel per tab now — cost on Cost, words on Work — so this is a
            single column. Left as `panels-2` it kept the second 1fr column
            reserved and the chart sat in half the window. */}
        <section className="panels-1">
          {section === 'cost' && (
          <Panel
            title={showCost ? 'Cost over time' : 'Tokens over time'}
            sub={showCost
              ? `${winLabel} · ${chartBucket} · ${fmtUSD(w?.cost || 0)} total`
              : `${winLabel} · ${chartBucket} · ${fmtTokens(w?.tokens || 0)} total`}
          >
            {(showCost ? !trailHasCost : !trailHasTokens) ? (
              <div className="empty">No {showCost ? 'cost' : 'token'} data synced yet for this range.</div>
            ) : (
              <ResponsiveContainer width="100%" height={260}>
                <AreaChart data={trail} margin={{ top: 6, right: 60, left: 0, bottom: 0 }}>
                  <defs>
                    <linearGradient id="gCostM" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#adadad" stopOpacity={0.55} />
                      <stop offset="100%" stopColor="#adadad" stopOpacity={0.03} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid stroke={CT.grid} vertical={false} />
                  <XAxis
                    dataKey="ts" type="number" scale="time" domain={['dataMin', 'dataMax']}
                    tickFormatter={(v) => bucketLabel(v, win)}
                    tick={{ fill: CT.tick, fontSize: 11 }} tickLine={false} axisLine={{ stroke: CT.axisLine }} minTickGap={42}
                  />
                  <YAxis
                    tickFormatter={(v) => (showCost ? '$' + (v >= 1 ? v.toFixed(0) : v.toFixed(2)) : fmtTokens(v))}
                    tick={{ fill: CT.tick, fontSize: 11 }} tickLine={false} axisLine={false} width={52}
                  />
                  <Tooltip content={showCost ? <CostTooltip /> : <TokenTooltip />} />
                  {/* Pooled across the visible team — the metric on screen. */}
                  {BaselineLines({ base: showCost ? costBaseline : tokensBaseline, labels: baselineLabels, ReferenceLine, stroke: 'var(--text-faint)' })}
                  <Area type="monotone" dataKey={showCost ? 'cost' : 'tokens'} stroke="#adadad" strokeWidth={1.6} dot={false} fill="url(#gCostM)" />
                </AreaChart>
              </ResponsiveContainer>
            )}
          </Panel>
          )}

          {/* Words typed is effort, not spend — it stays on the Work side. */}
          {section === 'work' && (
          <Panel
            title={<>Input over time <span style={{ color: 'var(--text-dim)', fontWeight: 400 }}>· words typed</span></>}
            sub={`${winLabel} · ${chartBucket}`}
          >
            {!trailHasWords ? <div className="empty">No typed input synced yet for this range.</div> : (
              <ResponsiveContainer width="100%" height={260}>
                <BarChart data={trail} margin={{ top: 6, right: 60, left: 0, bottom: 0 }}>
                  <CartesianGrid stroke={CT.grid} vertical={false} />
                  <XAxis
                    dataKey="ts" type="number" scale="time" domain={['dataMin', 'dataMax']}
                    tickFormatter={(v) => bucketLabel(v, win)}
                    tick={{ fill: CT.tick, fontSize: 11 }} tickLine={false} axisLine={{ stroke: CT.axisLine }} minTickGap={42}
                  />
                  <YAxis tickFormatter={(v) => fmtInt(v)} tick={{ fill: CT.tick, fontSize: 11 }} tickLine={false} axisLine={false} width={44} />
                  <Tooltip
                    cursor={<CappedBarCursor fill={CT.cursorFill} max={22} />}
                    content={({ active, payload }) => {
                    if (!active || !payload?.length) return null;
                    const p = payload[0].payload;
                    return (
                      <div className="tooltip">
                        <div className="tt-b">{p.bucket}</div>
                        <div className="tt-row">Words typed: {fmtInt(p.words)}</div>
                        <div className="tt-row">AI tokens: {fmtTokens(p.tokens)}</div>
                      </div>
                    );
                  }} />
                  {BaselineLines({ base: wordsBaseline, labels: baselineLabels, ReferenceLine, stroke: 'var(--text-faint)' })}
                  <Bar dataKey="words" fill="#8a8a8a" radius={[2, 2, 0, 0]} maxBarSize={22} />
                </BarChart>
              </ResponsiveContainer>
            )}
          </Panel>
          )}
        </section>

        <Panel title="Top projects" sub={`Where the tokens went · ${winLabel}`}>
          {hasRichProjects ? (
            <table>
              <thead><tr><th>Project</th><th className="num">Requests</th><th className="num">Input</th><th className="num">Output</th><th className="num">Cache read</th><th className="num">{showCost ? 'Cost' : 'Tokens'}</th></tr></thead>
              <tbody>
                {richProjects.slice(0, 12).map((p) => (
                  <tr key={p.name}>
                    <td className="mono">{p.name}</td>
                    <td className="num">{fmtInt(p.requests)}</td>
                    <td className="num">{fmtTokens(p.inputTokens || 0)}</td>
                    <td className="num">{fmtTokens(p.outputTokens || 0)}</td>
                    <td className="num">{fmtTokens(p.cacheReadTokens || 0)}</td>
                    <td className="num cost-strong">{showCost ? fmtUSD(p.cost) : fmtTokens(p.tokens || 0)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : fallbackProjects.length === 0 ? (
            <div className="empty">No project data yet for this range.</div>
          ) : (
            <table>
              <thead><tr><th>Project</th><th className="num">Sessions</th><th className="num">Tokens</th>{showCost && <th className="num">Cost</th>}</tr></thead>
              <tbody>
                {fallbackProjects.map((p) => (
                  <tr key={p.name}>
                    <td className="mono">{p.name}</td>
                    <td className="num">{fmtInt(p.sessions)}</td>
                    <td className={showCost ? 'num' : 'num cost-strong'}>{fmtTokens(p.tokens)}</td>
                    {showCost && <td className="num cost-strong">{fmtUSD(p.cost)}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Panel>

        {section === 'cost' && models.length > 0 && (
          <section className="panels-2">
            <Panel
              title={<>{showCost ? 'Cost by model' : 'Tokens by model'}{!windowedModels && <span style={{ color: 'var(--text-dim)', fontWeight: 400, fontSize: 11 }}> · all-time</span>}</>}
              sub={windowedModels
                ? `${showCost ? 'Share of spend' : 'Share of tokens'} · ${winLabel}`
                : 'Not windowed — their app only syncs a lifetime model rollup.'}
            >
              <ResponsiveContainer width="100%" height={190}>
                <PieChart>
                  <Pie data={models} dataKey={showCost ? 'cost' : 'tokens'} nameKey="name" cx="50%" cy="50%" innerRadius={52} outerRadius={82} paddingAngle={2} stroke="none">
                    {models.map((m, i) => <Cell key={m.name} fill={MODEL_COLORS[i % MODEL_COLORS.length]} />)}
                  </Pie>
                  <Tooltip formatter={(v, n) => [showCost ? fmtUSD(v) : fmtTokens(v), n]} contentStyle={{ background: CT.tooltipBg, border: `1px solid ${CT.tooltipBorder}`, borderRadius: 10 }} />
                </PieChart>
              </ResponsiveContainer>
              <div className="legend">
                {models.map((m, i) => (
                  <div className="legend-row" key={m.name}>
                    <span className="dot" style={{ background: MODEL_COLORS[i % MODEL_COLORS.length] }} />
                    <span className="lg-name">{m.name}</span>
                    <span className="lg-val">{showCost ? fmtUSD(m.cost) : fmtTokens(m.tokens)}</span>
                  </div>
                ))}
              </div>
            </Panel>

            <Panel
              title="Model breakdown"
              sub={`${showCost ? 'Cost, requests, and tokens' : 'Requests and tokens'} per model${windowedModels ? ` · ${winLabel}` : ''}`}
            >
              <table>
                <thead><tr><th>Model</th><th className="num">Requests</th><th className="num">Tokens</th>{showCost && <th className="num">Cost</th>}</tr></thead>
                <tbody>
                  {models.map((m, i) => (
                    <tr key={m.name}>
                      <td><span className="model-pill"><span className="dot" style={{ background: MODEL_COLORS[i % MODEL_COLORS.length] }} />{m.name}</span></td>
                      <td className="num">{fmtInt(m.requests)}</td>
                      <td className={showCost ? 'num' : 'num cost-strong'}>{fmtTokens(m.tokens)}</td>
                      {showCost && <td className="num cost-strong">{fmtUSD(m.cost)}</td>}
                    </tr>
                  ))}
                </tbody>
              </table>
            </Panel>
          </section>
        )}

        {section === 'work' && (
        <section className="panels-2">
          {tokenTypeData.length > 0 && (
            <Panel title="Tokens by type" sub="Input · output · cache write · cache read">
              <ResponsiveContainer width="100%" height={220}>
                <BarChart data={tokenTypeData} layout="vertical" margin={{ left: 20, right: 20 }}>
                  <CartesianGrid stroke={CT.grid} horizontal={false} />
                  <XAxis type="number" tickFormatter={fmtTokens} tick={{ fill: CT.tick, fontSize: 11 }} axisLine={false} tickLine={false} />
                  <YAxis type="category" dataKey="name" tick={{ fill: CT.tickStrong, fontSize: 12 }} axisLine={false} tickLine={false} width={90} />
                  <Tooltip formatter={(v) => fmtInt(v) + ' tokens'} contentStyle={{ background: CT.tooltipBg, border: `1px solid ${CT.tooltipBorder}`, borderRadius: 10 }} cursor={{ fill: CT.cursorFill }} />
                  <Bar dataKey="value" radius={[0, 6, 6, 0]}>
                    {tokenTypeData.map((d) => <Cell key={d.key} fill={TOKEN_COLORS[d.key]} />)}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </Panel>
          )}

          <Panel title="Signals" sub="States, never a score to chase" fitContent>
            <div className="ma-tiles">
              <StatTile label="Climb stage" value={dev.signals?.climbStage || '—'} color="var(--amber)" />
              <StatTile
                label="Closure rate"
                value={typeof dev.signals?.closureRate === 'number' ? `${closurePct(dev)}%` : '—'}
                color="var(--green)"
              />
              <StatTile
                label="Leverage ratio"
                value={typeof dev.signals?.leverageRatio === 'number' ? `${fmtInt(Math.round(dev.signals.leverageRatio))}×` : '—'}
                color="var(--pink)"
              />
              {/* A count of anchors teammates reused — not a rate. As a
                  percentage it ranked 1 anchor (100%) above 4 (4%). */}
              <StatTile
                label="Anchors adopted"
                value={typeof dev.signals?.anchorAdoption === 'number' ? String(dev.signals.anchorAdoption) : '—'}
                color="var(--accent)"
              />
            </div>
          </Panel>
        </section>
        )}

        {section === 'work' && (
        <Panel title="Check-ins" sub="What they’ve logged, straight from their synced device">
          {checkins.length === 0 ? <div className="empty">No check-ins yet.</div> : (
            <>
              {checkinGroups.map((group) => (
                <div className="ma-checkin-group" key={group.label}>
                  <div className="md-sec-title">{group.label}</div>
                  {group.entries.map((c, i) => (
                    <div className="md-checkin" key={c.ts + i}>
                      <span className={'md-checkin-type ' + (isResolvedBlocker(dev, c) ? 'note' : c.type)}>
                        {CHECKIN_LABEL[c.type] || c.type}{isResolvedBlocker(dev, c) ? ' · resolved' : ''}
                      </span>
                      <span className="md-checkin-text">{c.text}</span>
                      <span className="md-when">{new Date(c.ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</span>
                    </div>
                  ))}
                </div>
              ))}
              {checkins.length > FEED_LIMIT && (
                <button type="button" className="ma-more" onClick={() => setShowAllCheckins((v) => !v)}>
                  {showAllCheckins ? 'Show less' : `Show ${checkins.length - FEED_LIMIT} more`}
                </button>
              )}
            </>
          )}
        </Panel>
        )}

        {/* Sub-tasks sync a summary and a cost, no token figure, so with money
            off this ranks them and prints nothing rather than a number we
            don't hold. */}
        {section === 'cost' && subTasks.length > 0 && (
          <Panel
            title={showCost ? 'Costliest sub-tasks' : 'Heaviest sub-tasks'}
            sub={showCost ? 'Per-task spend — resolved vs still circling' : 'Heaviest first — resolved vs still circling'}
          >
            {subTasks.map((t, i) => (
              <div className="ma-subtask" key={i}>
                <span className="ma-subtask-dot" style={{ background: t.resolved ? 'var(--green)' : 'var(--coral)' }} />
                <span className="ma-subtask-text">{t.summary}</span>
                {showCost && <span className="ma-subtask-cost">{fmtUSD(t.costUsd || 0)}</span>}
              </div>
            ))}
          </Panel>
        )}
      </main>

      {activitiesOpen && (
        <ActivitiesDialog
          name={name}
          windowLabel={winLabel}
          sessions={sessions}
          undated={undated}
          truncated={truncated}
          onClose={() => setActivitiesOpen(false)}
        />
      )}
    </div>
  );
}

// The sessions feed as a popup — the same rows the Sessions column lists,
// reachable from the header without scrolling the page.
function ActivitiesDialog({ name, windowLabel, sessions, undated, truncated, onClose }) {
  const showCost = useShowCost();
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="ma-modal" onClick={onClose} role="presentation">
      <div className="ma-modal-card glass-overlay" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label={`${name} activities`}>
        <div className="ma-modal-head">
          <div>
            <div className="md-sec-title" style={{ marginBottom: 4 }}>Activities</div>
            <p className="ma-dim" style={{ margin: 0 }}>{name} · {windowLabel} · {sessions.length} session{sessions.length === 1 ? '' : 's'}</p>
          </div>
          <button type="button" className="sp-icon" onClick={onClose} aria-label="Close"><X size={16} /></button>
        </div>
        <div className="ma-modal-body">
          {sessions.length === 0 ? (
            <div className="empty">No sessions in this range.</div>
          ) : sessions.map((s) => (
            <div className="ma-session" key={s.sessionId}>
              <div className="ma-session-top">
                <span className="ma-session-title">{s.private ? 'Private session' : (s.title || 'Untitled session')}</span>
                <span className="ds-cost">
                  {showCost ? fmtUSD(s.costUsd || 0) : `${fmtTokens(s.tokens?.total || 0)} tok`}
                </span>
              </div>
              <div className="ma-session-meta">
                {s.project && <span className="chip">{s.project}</span>}
                <span>{sessionWhen(s.startedAt || s.endedAt)}</span>
                {showCost && s.tokens?.total ? <span>{fmtTokens(s.tokens.total)} tok</span> : null}
              </div>
              {s.description && <p className="ma-session-desc">{s.description}</p>}
            </div>
          ))}
          {(undated > 0 || truncated) && (
            <p className="ma-dim" style={{ marginTop: 10 }}>
              {undated > 0 && `${undated} session${undated === 1 ? '' : 's'} with no start time aren’t placed in any window. `}
              {truncated && 'Older activity in this range has already aged out of the synced buffer.'}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
