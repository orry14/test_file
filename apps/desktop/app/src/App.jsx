import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ResponsiveContainer, AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip,
  PieChart, Pie, Cell, BarChart, Bar, ReferenceLine,
} from 'recharts';
import { WINDOWS, windowStart, aggregate, aggregateTrail, bucketLabel, granularityMs, fmtUSD, fmtTokens, fmtInt, fmtDuration } from './lib/aggregate.js';
import { REFRESH_MS, useTeamSnapshot } from './lib/use-team-snapshot.js';
import { primeShowCost, useShowCost } from './lib/cost.js';
import { displayIdentity, toDevCardShape, devClock, devWhen, timeAgo, belayStatus, closurePct, headlineFor } from './lib/devshape.js';
import { useAppIcon } from './lib/brand.js';
import Feed from './components/Feed.jsx';
import SidePanel from './components/SidePanel.jsx';
import Settings from './components/Settings.jsx';
import Home from './components/Home.jsx';
import EdoBot from './components/EdoBot.jsx';
import Onboarding from './components/Onboarding.jsx';
import ProgressStory from './components/ProgressStory.jsx';
import ClimbView from './components/ClimbView.jsx';
import TeamFeed from './components/TeamFeed.jsx';
import People from './components/People.jsx';
import TeamStory from './components/TeamStory.jsx';
import WorkReport from './components/WorkReport.jsx';
import OneOnOne from './components/OneOnOne.jsx';
import MemberAnalytics from './components/MemberAnalytics.jsx';
import Workbench from './components/Workbench.jsx';
import Chat from './components/Chat.jsx';
import { WinHeader, KPICard, MODEL_COLORS, TOKEN_COLORS } from './components/WinChrome.jsx';
import ClaudeConnect from './components/ClaudeConnect.jsx';
import { setTheme } from './lib/theme.js';
import useTheme from './lib/use-theme.js';
import { subscribeChat, closeChatSocket } from './lib/chatSocket.js';
import { chime } from './lib/chime.js';

/**
 * A native macOS notification for an arriving message.
 *
 * The renderer may post these directly — Electron grants permission by default,
 * so there is no prompt to handle. Kept out of the component so the failure
 * modes (no permission, no notification centre) stay in one place and stay
 * silent: a missing banner must never break chat.
 */
function notify(message) {
  try {
    if (typeof Notification === 'undefined') return;
    if (Notification.permission === 'denied') return;
    const body = String(message.text || '').slice(0, 140);
    // The sender's NAME is not on the message — only ids travel on the stream.
    // "New message" is honest; naming the wrong person would not be.
    const n = new Notification('Ropeteam', { body, silent: true });
    n.onclick = () => window.focus();
  } catch {
    /* notification centre unavailable */
  }
}
import { chartTheme, CappedBarCursor } from './lib/chart-theme.js';
import {
  Activity as ActivityIcon, BarChart3, Rss, Users,
  Settings as SettingsIcon, Info, LayoutDashboard, ChevronRight, UserMinus,
  Mountain, Sun, Moon, LogOut, Lock, FileText, Users2, ShieldCheck, Terminal, MessageSquare,
  MoreHorizontal, ChevronDown, Check, Loader2,
} from 'lucide-react';

// Accounts that own/operate the check-in companion — the floating check-in bot
// is hidden for them (they don't check in against their own avatar). Named
// accounts, not a role: other admins and managers still check in like anyone.
const CHECKIN_HIDDEN_EMAILS = new Set([
  'abhi@bmuse.com',
  'edo@napster.com',
  'edo@touchcast.com',
  'edosegal@gmail.com',
]);

// Fails CLOSED: an unknown account does not get the bot.
//
// This read `!HIDDEN.has(email || '')`, so a blank email — a device enrolled
// before the server returned one, or whose enroll-time lookup quietly failed —
// matched nothing and the bot appeared for exactly the people it exists to skip.
// Waiting until we actually know who this is costs a frame on startup; guessing
// costs showing someone their own check-in companion.
const showCheckinBot = (email) => {
  const e = (email || '').trim().toLowerCase();
  return !!e && !CHECKIN_HIDDEN_EMAILS.has(e);
};

// Synced sessions carry `tokens: { total }`; the local hub shape carries a plain
// number. Both reach the same rows, so read either.
const sessionTokens = (s) => (typeof s.tokens === 'number' ? s.tokens : s.tokens?.total || 0);

// Reference lines on THIS page stay the member's own trailing history. My usage
// is local-only — it reads `getUsage()` off this machine and never mounts a team
// snapshot, so there is no team here to pool without adding a request, and a
// "team" line drawn from one person is that person's own line mislabelled. The
// pooled-team band belongs on the team-scoped surfaces (MemberAnalytics.jsx, the
// web's effortBaseline.ts). Hence the "your …" labels below.
const BASELINE_DAYS = 90;
// Records older than this are stored as 12h/daily aggregates (dataReader's
// compressOldRecords), so a fine bucket must not reach past them: one collapsed
// day landing in a 5-minute bucket would set the "top" line on its own.
const RAW_RECORD_DAYS = 45;

function effortBaseline(values) {
  const active = values.filter((v) => typeof v === 'number' && v > 0).sort((a, b) => a - b);
  if (active.length < 5) return null; // percentiles on 4 points are noise
  const at = (q) => active[Math.min(active.length - 1, Math.floor(q * active.length))];
  return {
    p10: at(0.1),
    p50: at(0.5),
    mean: active.reduce((s, v) => s + v, 0) / active.length,
    p90: at(0.9),
  };
}

// Bucketed exactly like the chart it sits behind: a per-day median drawn over
// 5-minute bars would sit far off the top of the plot and squash the data.
// The member cards plot per-hour buckets inside ONE day, so the band pools
// the SAME series across members — "a typical hour on this team". Pooling whole
// days here would sit an order of magnitude above the plot and never cross it.
// Under two contributing members it draws nothing: a "team" line from one
// person is that person's own line wearing a team label.
function teamTrailBaseline(devs, day) {
  const perMember = (devs || [])
    .map((d) => (d.trail || []).filter((pt) => dayKeyOf(pt.t) === day).map((pt) => pt.tok || 0))
    .filter((vals) => vals.some((v) => v > 0));
  if (perMember.length < 2) return null;
  return effortBaseline(perMember.flat());
}

function ownBaseline(rows, step, valueOf) {
  const days = step >= 12 * 3600e3 ? BASELINE_DAYS : RAW_RECORD_DAYS;
  const since = Date.now() - days * 86400e3;
  const buckets = new Map();
  for (const r of rows || []) {
    if (!r.timestamp) continue;
    const ms = new Date(r.timestamp).getTime();
    if (!(ms >= since)) continue;
    const bt = Math.floor(ms / step) * step;
    buckets.set(bt, (buckets.get(bt) || 0) + (valueOf(r) || 0));
  }
  return effortBaseline([...buckets.values()]);
}

// Recharts matches chart children by component type, so these are returned as a
// plain array — wrapped in a component of our own they would never be drawn.
function baselineLines(base, stroke) {
  if (!base) return null;
  const line = (y, dash, opacity, label) => (
    <ReferenceLine
      key={label} y={y} stroke={stroke} strokeDasharray={dash} strokeOpacity={opacity}
      label={{ value: label, position: 'right', fill: stroke, fontSize: 9 }}
    />
  );
  // Named "your …" because the same four lines are the TEAM's on the member
  // page — an unqualified "median" beside them would read as the wrong one.
  return [
    line(base.p90, '4 4', 0.5, 'your top'),
    line(base.mean, '2 3', 0.45, 'your avg'),
    line(base.p50, '6 3', 0.45, 'your median'),
    line(base.p10, '4 4', 0.35, 'your low'),
  ];
}

// Bucket tooltip for the usage charts. Tokens lead; the dollar row only exists
// when the setting is on.
function UsageTooltip({ active, payload, showCost }) {
  if (!active || !payload?.length) return null;
  const p = payload[0].payload;
  return (
    <div className="tooltip">
      <div className="tt-b">{p.bucket}</div>
      <div className="tt-row">Tokens: {fmtTokens(p.tokens)}</div>
      <div className="tt-row">Requests: {fmtInt(p.requests)}</div>
      {showCost && <div className="tt-row">Cost: {fmtUSD(p.cost)}</div>}
    </div>
  );
}

function useUsage() {
  const [payload, setPayload] = useState(null);
  const [err, setErr] = useState(null);
  const [loading, setLoading] = useState(true);
  const load = async () => {
    try {
      const p = await window.tokenAPI.getUsage();
      setPayload(p); setErr(null); return p;
    } catch (e) { setErr(String(e)); return null; }
    finally { setLoading(false); }
  };
  return { payload, err, loading, reload: load };
}

// ---------- Analytics window ----------
function AnalyticsWindow({ payload, reload }) {
  // Subscribing re-renders on a theme flip, which is what re-reads the
  // chart tokens below — Recharts props can't track a CSS variable.
  useTheme();
  const showCost = useShowCost();
  const CT = chartTheme();
  const records = payload?.records || [];
  const inputs = payload?.inputs || [];
  const [win, setWin] = useState('today'); // land on today's numbers; tabs switch ranges
  const [chartWin, setChartWin] = useState('week');
  const agg = useMemo(() => aggregate(records, win, undefined, inputs), [records, inputs, win]);
  const chartAgg = useMemo(() => aggregate(records, chartWin, undefined, inputs), [records, inputs, chartWin]);
  // My own trailing 90 days on the chart's own bucket size — see ownBaseline.
  const chartStep = granularityMs(chartWin);
  const effortBase = useMemo(
    () => ownBaseline(records, chartStep, (r) => (showCost ? r.cost : r.totalTokens)),
    [records, chartStep, showCost],
  );
  const wordsBase = useMemo(() => ownBaseline(inputs, chartStep, (r) => r.words), [inputs, chartStep]);
  const t = agg.totals;
  const inp = agg.input;
  const leverage = inp.words > 0 ? Math.round(t.totalTokens / inp.words) : 0;
  const tokenTypeData = [
    { name: 'Input', value: t.input, key: 'input' },
    { name: 'Output', value: t.output, key: 'output' },
    { name: 'Cache write', value: t.cacheWrite, key: 'cacheWrite' },
    { name: 'Cache read', value: t.cacheRead, key: 'cacheRead' },
  ].filter((d) => d.value > 0);
  // Ranked by what is on screen: a model list ordered by spend while showing
  // tokens reads as broken.
  const models = showCost ? agg.models : [...agg.models].sort((a, b) => b.totalTokens - a.totalTokens);
  const projects = showCost ? agg.projects : [...agg.projects].sort((a, b) => b.totalTokens - a.totalTokens);
  const updatedStr = payload?.generatedAt ? new Date(payload.generatedAt).toLocaleTimeString() : '—';

  return (
    <div className="single-col">
      <WinHeader title="My usage" subtitle="Human input & AI output, over time — on this machine" updatedStr={updatedStr} onRefresh={reload} />
      <nav className="tabs">
        {WINDOWS.map((w) => (
          <button key={w.key} className={'tab' + (w.key === win ? ' active' : '')} onClick={() => setWin(w.key)}>{w.label}</button>
        ))}
      </nav>
      <main className="content">
        <section className="kpis">
          {/* Effort is the headline. The dollar tile only exists when the
              setting is on, and tokens take its place when it is not. */}
          {showCost
            ? <KPICard label="Total cost" value={fmtUSD(t.cost)} sub={`${fmtInt(t.requests)} requests`} color="var(--green)" />
            : <KPICard label="Total tokens" value={fmtTokens(t.totalTokens)} sub={`${fmtInt(t.requests)} requests`} color="var(--green)" />}
          <KPICard
            label={showCost ? 'AI tokens out' : 'Output tokens'}
            value={fmtTokens(showCost ? t.totalTokens : t.output)}
            sub={showCost ? `Output ${fmtTokens(t.output)}` : `Input ${fmtTokens(t.input)}`}
            color="var(--accent)"
          />
          <KPICard label="Words you typed" value={fmtInt(inp.words)} sub={`${fmtInt(inp.prompts)} prompts`} color="var(--text-dim)" />
          <KPICard label="Leverage" value={leverage ? `${fmtInt(leverage)}×` : '—'} sub="AI tokens per word typed" color="var(--accent2)" />
        </section>

        <section className="panels">
          <div className="card">
            <div className="panel-head">
              <p className="panel-title">{showCost ? 'Cost over time' : 'Tokens over time'}</p>
              <div className="chart-tabs">
                {WINDOWS.map((w) => (
                  <button key={w.key} className={'chart-tab' + (w.key === chartWin ? ' active' : '')} onClick={() => setChartWin(w.key)}>{w.label}</button>
                ))}
              </div>
            </div>
            <p className="panel-sub">
              {WINDOWS.find((w) => w.key === chartWin)?.label} · bucketed by {chartAgg.gran} ·{' '}
              {showCost ? `${fmtUSD(chartAgg.totals.cost)} total` : `${fmtTokens(chartAgg.totals.totalTokens)} tokens`}
              {effortBase && <> · dashed: your own low/median/avg/top {chartAgg.gran}</>}
            </p>
            {chartAgg.series.length === 0 ? <div className="empty">No usage in this range.</div> : (
              <ResponsiveContainer width="100%" height={260}>
                <AreaChart data={chartAgg.series} margin={{ top: 6, right: 60, left: 0, bottom: 0 }}>
                  <defs>
                    <linearGradient id="gCost" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#adadad" stopOpacity={0.55} />
                      <stop offset="100%" stopColor="#adadad" stopOpacity={0.03} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid stroke={CT.grid} vertical={false} />
                  <XAxis
                    dataKey="ts" type="number" scale="time" domain={['dataMin', 'dataMax']}
                    tickFormatter={(v) => bucketLabel(v, chartWin)}
                    tick={{ fill: CT.tick, fontSize: 11 }} tickLine={false} axisLine={{ stroke: CT.axisLine }} minTickGap={42}
                  />
                  <YAxis
                    tickFormatter={showCost ? (v) => '$' + (v >= 1 ? v.toFixed(0) : v.toFixed(2)) : (v) => fmtTokens(v)}
                    tick={{ fill: CT.tick, fontSize: 11 }} tickLine={false} axisLine={false} width={52}
                  />
                  <Tooltip content={<UsageTooltip showCost={showCost} />} />
                  {baselineLines(effortBase, CT.tick)}
                  <Area type="monotone" dataKey={showCost ? 'cost' : 'tokens'} stroke="#adadad" strokeWidth={1.6} dot={false} fill="url(#gCost)" />
                </AreaChart>
              </ResponsiveContainer>
            )}
          </div>

          <div className="card">
            <p className="panel-title">Your input over time <span style={{ color: 'var(--text-dim)', fontWeight: 400 }}>· words you typed</span></p>
            <p className="panel-sub">
              {WINDOWS.find((w) => w.key === chartWin)?.label} · bucketed by {chartAgg.gran} · {fmtInt(chartAgg.input.words)} words · {fmtInt(chartAgg.input.prompts)} prompts
              {wordsBase && <> · dashed: your own low/median/avg/top {chartAgg.gran}</>}
            </p>
            {chartAgg.input.words === 0 ? <div className="empty">No typed input in this range.</div> : (
              <ResponsiveContainer width="100%" height={200}>
                <BarChart data={chartAgg.series} margin={{ top: 6, right: 60, left: 0, bottom: 0 }}>
                  <CartesianGrid stroke={CT.grid} vertical={false} />
                  <XAxis
                    dataKey="ts" type="number" scale="time" domain={['dataMin', 'dataMax']}
                    tickFormatter={(v) => bucketLabel(v, chartWin)}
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
                        <div className="tt-row">Prompts: {fmtInt(p.prompts)}</div>
                        <div className="tt-row">AI tokens: {fmtTokens(p.tokens)}</div>
                      </div>
                    );
                  }} />
                  {baselineLines(wordsBase, CT.tick)}
                  <Bar dataKey="words" fill="#8a8a8a" radius={[2, 2, 0, 0]} maxBarSize={22} />
                </BarChart>
              </ResponsiveContainer>
            )}
          </div>

          <div className="card">
            <p className="panel-title">{showCost ? 'Cost by model' : 'Tokens by model'}</p>
            <p className="panel-sub">{showCost ? 'Share of spend' : 'Share of tokens'} · {WINDOWS.find((w) => w.key === win)?.label}</p>
            {models.length === 0 ? <div className="empty">No usage in this window.</div> : (
              <>
                <ResponsiveContainer width="100%" height={190}>
                  <PieChart>
                    <Pie data={models} dataKey={showCost ? 'cost' : 'totalTokens'} nameKey="name" cx="50%" cy="50%" innerRadius={52} outerRadius={82} paddingAngle={2} stroke="none">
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
                      <span className="lg-val">{showCost ? fmtUSD(m.cost) : fmtTokens(m.totalTokens)}</span>
                    </div>
                  ))}
                </div>
              </>
            )}
          </div>
        </section>

        <section className="panels-2">
          <div className="card">
            <p className="panel-title">Tokens by type</p>
            <p className="panel-sub">Input · output · cache write · cache read</p>
            {tokenTypeData.length === 0 ? <div className="empty">No usage in this window.</div> : (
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
            )}
          </div>

          <div className="card">
            <p className="panel-title">Model breakdown</p>
            <p className="panel-sub">{showCost ? 'Requests, tokens, and cost per model' : 'Requests and tokens per model'}</p>
            <table>
              <thead><tr><th>Model</th><th className="num">Requests</th><th className="num">Tokens</th>{showCost && <th className="num">Cost</th>}</tr></thead>
              <tbody>
                {models.length === 0 && <tr><td colSpan={showCost ? 4 : 3} className="empty">No usage in this window.</td></tr>}
                {models.map((m, i) => (
                  <tr key={m.name}>
                    <td><span className="model-pill"><span className="dot" style={{ background: MODEL_COLORS[i % MODEL_COLORS.length] }} />{m.name}</span></td>
                    <td className="num">{fmtInt(m.requests)}</td>
                    <td className="num">{fmtTokens(m.totalTokens)}</td>
                    {showCost && <td className="num cost-strong">{fmtUSD(m.cost)}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section className="card">
          <p className="panel-title">Top projects</p>
          <p className="panel-sub">Where the tokens went · {WINDOWS.find((w) => w.key === win)?.label}</p>
          <table>
            <thead><tr><th>Project</th><th className="num">Requests</th><th className="num">Input</th><th className="num">Output</th><th className="num">Cache read</th>{showCost && <th className="num">Cost</th>}</tr></thead>
            <tbody>
              {projects.length === 0 && <tr><td colSpan={showCost ? 6 : 5} className="empty">No usage in this window.</td></tr>}
              {projects.slice(0, 12).map((p) => (
                <tr key={p.name}>
                  <td className="mono">{p.name}</td>
                  <td className="num">{fmtInt(p.requests)}</td>
                  <td className="num">{fmtTokens(p.input)}</td>
                  <td className="num">{fmtTokens(p.output)}</td>
                  <td className="num">{fmtTokens(p.cacheRead)}</td>
                  {showCost && <td className="num cost-strong">{fmtUSD(p.cost)}</td>}
                </tr>
              ))}
            </tbody>
          </table>
        </section>

        <footer className="footer">
          <span>Source: {payload?.sourceDir || '~/.claude/projects'}</span>
          {showCost && <span>Costs use Anthropic published pricing (cache write 1.25×/2×, cache read 0.1×)</span>}
          {payload?.titlingOverhead?.calls > 0 && (
            <span>
              AI overhead: {fmtTokens(payload.titlingOverhead.inputTokens + payload.titlingOverhead.outputTokens)} tok
              {showCost ? ` · ${fmtUSD(payload.titlingOverhead.costUsd)}` : ''} — excluded from totals
            </span>
          )}
        </footer>
      </main>
    </div>
  );
}

// ---------- Team feed tab ----------
// The web's Feed page, on the desktop. Reads the shared team snapshot, so it
// costs no extra request — the Climb and Team analytics already poll it.
function TeamFeedTab({ goto }) {
  const { team, loading, error } = useTeamSnapshot();
  if (loading && !Object.keys(team || {}).length) return <div className="empty">Loading your team…</div>;
  if (error) return <div className="empty">{error}</div>;
  return <TeamFeed team={team} onOpenMember={(id) => goto && goto('dashboard', id, 'feed')} />;
}

// ---------- Feed window ----------
function FeedWindow({ payload, reload, initialSession, isManager, goto }) {
  const sessions = payload?.sessions || [];
  // One destination, two tabs. A deep link carries a local session id, so pin to mine.
  const [tab, setTab] = useState('mine');
  useEffect(() => { if (initialSession) setTab('mine'); }, [initialSession]);
  const [selected, setSelected] = useState(initialSession || null);
  // Re-sync whenever navigation hands Feed a (possibly new) session id —
  // replaces the old cross-window 'select-session' IPC channel now that
  // Feed is just one view within the single window, not its own BrowserWindow.
  useEffect(() => { setSelected(initialSession || null); }, [initialSession]);
  // Private marks live in main (settings.json). Seeded from the polled payload so
  // a session marked in an earlier run reads back as private on first paint, then
  // replaced by the list the toggle returns so the row flips at once instead of
  // waiting for the next 30s poll.
  const [privateIds, setPrivateIds] = useState(() => new Set(payload?.privateSessionIds || []));
  const syncedPrivate = (payload?.privateSessionIds || []).join(',');
  useEffect(() => {
    setPrivateIds(new Set(syncedPrivate ? syncedPrivate.split(',') : []));
  }, [syncedPrivate]);
  const setPrivate = (id, next) => {
    window.tokenAPI.setSessionPrivate(id, next)
      .then((r) => setPrivateIds(new Set((r && r.privateSessionIds) || [])))
      .catch(() => {}); // write failed — leave the row as it was, which is the truth
  };
  const updatedStr = payload?.generatedAt ? new Date(payload.generatedAt).toLocaleTimeString() : '—';
  const who = payload?.developerName || 'Developer';
  return (
    <div className="single-col">
      <WinHeader
        title={tab === 'mine' ? `${who} — my feed` : 'Team feed'}
        subtitle={
          tab === 'mine'
            ? 'Every session on THIS machine, newest first: summary, token curve, stages, and build screenshots'
            : 'Everything your team shipped, blocked on and checked in — newest first'
        }
        updatedStr={updatedStr}
        onRefresh={reload}
      />
      <main className="content">
        {isManager && (
          <div className="feed-tabs" role="tablist" aria-label="Feed">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'mine'}
              className={'feed-tab' + (tab === 'mine' ? ' on' : '')}
              onClick={() => setTab('mine')}
            >
              My feed
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'team'}
              className={'feed-tab' + (tab === 'team' ? ' on' : '')}
              onClick={() => setTab('team')}
            >
              Team feed
            </button>
          </div>
        )}
        {isManager && tab === 'team' && <TeamFeedTab goto={goto} />}
        {tab === 'team' ? null : (<>
        {/* Local-only: raw prompts, never synced. */}
        <p className="local-only-note">
          <Lock size={12} aria-hidden />
          <span>
            <strong>On this machine only.</strong> Your prompts and full history live here and
            are never shared — your team sees titles, AI summaries and totals, never this.
          </span>
        </p>
        <Feed
          sessions={sessions}
          selectedId={selected}
          onBack={() => setSelected(null)}
          onSelect={(id) => setSelected(id)}
          aiAvailable={!!payload?.aiAvailable}
          screenPermission={payload?.screenPermission}
          privateIds={privateIds}
          onSetPrivate={setPrivate}
        />
        </>)}
      </main>
    </div>
  );
}


// ---------- Manager view (Team window) ----------
// A pure WebSocket viewer: no local data access. The Manager Hub streams the
// whole team's snapshots + live narration; the same UI works unchanged when
// remote agents publish over the Rope Team Protocol.
const HUB_URL = 'ws://127.0.0.1:4877';

function useTeamSocket() {
  const [team, setTeam] = useState({});
  const [liveText, setLiveText] = useState({});
  const [connected, setConnected] = useState(false);
  useEffect(() => {
    let ws = null, dead = false, timer = null;
    const connect = () => {
      try { ws = new WebSocket(HUB_URL); } catch { timer = setTimeout(connect, 2500); return; }
      ws.onopen = () => setConnected(true);
      ws.onmessage = (e) => {
        let m; try { m = JSON.parse(e.data); } catch { return; }
        if (m.type === 'hello') setTeam(m.team || {});
        else if (m.type === 'dev') setTeam((t) => ({ ...t, [m.dev.id]: m.dev }));
        else if (m.type === 'live') setLiveText((lt) => ({ ...lt, [m.devId]: m.text }));
      };
      ws.onclose = () => { setConnected(false); if (!dead) timer = setTimeout(connect, 2500); };
      ws.onerror = () => { try { ws.close(); } catch {} };
    };
    connect();
    return () => { dead = true; clearTimeout(timer); try { ws && ws.close(); } catch {} };
  }, []);
  return { team, liveText, connected };
}

// The one member avatar for every card / check-in / analytics surface: the
// member's synced profile photo when there is one, otherwise the initials chip
// we've always shown. `avatarDataUrl` rides along on every team-snapshot dev
// (the same field the manager web app renders off the User record) — it just
// wasn't being drawn anywhere until now. `className`/`style` let each surface
// size and ring it exactly like the initials span it replaces.
function DevAvatar({ dev, className = 'dev-avatar', style }) {
  if (dev.avatarDataUrl) {
    return (
      <img className={className} src={dev.avatarDataUrl} alt="" style={{ objectFit: 'cover', ...style }} />
    );
  }
  return (
    <span className={className} style={style}>{displayIdentity(dev).name[0].toUpperCase()}</span>
  );
}

/** Local calendar-day key, e.g. "2026-07-15" — buckets trail points per day. */
const dayKeyOf = (d) => new Date(d).toLocaleDateString('en-CA');

// Uniform summary card mirroring the web's TeamAnalytics DevCard: header,
// narrative (clamped), session meta row, activity panel (fixed slot —
// placeholder until enough trail accumulates), window tiles, Full-analytics
// button. Everything variable-height (live crumbs, session list, screenshot)
// lives on the member's analytics page the card clicks through to, so every
// card in the grid is the same size.
function DevCard({ dev, liveText, onSelect, peers }) {
  const showCost = useShowCost();
  // A stale live sitting (member's app stopped syncing mid-session) must not
  // read as "working on X" long after they've actually stopped.
  const live = dev.status === 'away' ? null : dev.live;
  const headline = headlineFor(dev, liveText);

  // Per-day graph: the synced trail carries up to 7 days of hourly points, so
  // the card offers a day picker (defaults to today) scoping the chart.
  const todayKey = dayKeyOf(new Date());
  const [day, setDay] = useState(todayKey);
  // Pooled across everyone on screen, for the day this card is showing — so the
  // band moves with the day picker instead of describing a different one.
  const teamBand = useMemo(() => teamTrailBaseline(peers, day), [peers, day]);
  const days = useMemo(() => {
    const keys = new Set((dev.trail || []).map((p) => dayKeyOf(p.t)));
    keys.add(todayKey); // today is always offered, even before any data
    // Back to the team-wide historyFrom start date (only days with data
    // appear, so the config date is the natural lower bound of the picker).
    return [...keys].sort().reverse().slice(0, 31);
  }, [dev.trail, todayKey]);
  const dayLabel = (k) => {
    if (k === todayKey) return 'Today';
    if (k === dayKeyOf(Date.now() - 24 * 3600e3)) return 'Yesterday';
    return new Date(`${k}T12:00:00`).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
  };

  const chart = useMemo(() => {
    const trail = (dev.trail || []).filter((p) => dayKeyOf(p.t) === day);
    if (trail.length === 0) return null;
    const t0 = new Date(trail[0].t).getTime();
    const t1 = new Date(trail[trail.length - 1].t).getTime();
    const step = Math.max(15 * 60e3, Math.ceil((t1 - t0) / 56) || 1);
    const m = new Map();
    for (const p of trail) {
      const bt = Math.floor(new Date(p.t).getTime() / step) * step;
      const b = m.get(bt) || { ts: bt, tok: 0, top: null };
      b.tok += p.tok;
      if (!b.top || p.tok > b.top.tok) b.top = p;
      m.set(bt, b);
    }
    const points = [...m.values()].sort((a, b) => a.ts - b.ts);
    // A single bucket (e.g. just after midnight) can't draw an area — pad a
    // flat hour-long segment so early-morning activity is visible, not blank.
    if (points.length === 1) points.push({ ...points[0], ts: points[0].ts + 3600e3, pad: true });
    return points;
  }, [dev.trail, day]);

  const W = dev.windows || {};
  const tiles = [['Today', W.today], ['Yesterday', W.yesterday], ['7 days', W.week], ['30 days', W.month]];

  return (
    <div
      className={'dev-card ' + dev.status + (onSelect ? ' clickable' : '')}
      onClick={onSelect}
      role={onSelect ? 'button' : undefined}
      title={onSelect ? 'Open this member’s analytics — report, story, sessions' : undefined}
    >
      <div className="dev-head">
        <DevAvatar dev={dev} />
        <div className="dev-id">
          <div className="dev-name">{displayIdentity(dev).name}</div>
          <div className="dev-sub">
            {live?.project ? <>working in <b>{live.project}</b> · </> : null}
            updated {timeAgo(dev.updatedAt)}
          </div>
        </div>
        <span className={'dev-dot ' + dev.status} title={dev.status} />
      </div>

      <div className="dev-now">{headline}</div>

      <div className="dev-livemeta">
        {live
          ? <>session {fmtDuration(live.startTs, live.endTs) || '—'} · {fmtTokens(live.tokens)} tok{showCost ? ` · ${fmtUSD(live.cost)}` : ''}</>
          : ' ' /* keep the row so every card lines up */}
      </div>
      <div className="dev-inputrow">
        <span>✍ <b>{fmtInt(W.today?.words || 0)}</b> words typed today</span>
        <span><b>{fmtInt(W.today?.prompts || 0)}</b> prompts</span>
      </div>

      <div className="dev-trail">
        <div className="dev-chart-head" onClick={(e) => e.stopPropagation()}>
          <span className="dc-title">Activity</span>
          <select value={day} onChange={(e) => setDay(e.target.value)} aria-label="Graph day">
            {days.map((k) => <option key={k} value={k}>{dayLabel(k)}</option>)}
          </select>
        </div>
        <div className="dev-chart">
          {!chart ? (
            <div className="dev-chart-empty">
              {day === todayKey
                ? 'No activity yet today — the graph fills in as they work.'
                : 'No recorded activity on this day.'}
            </div>
          ) : (
            <ResponsiveContainer width="100%" height="100%">
              {/* The right margin holds the band labels — clipped, a dashed team
                  line reads as this person's own range. */}
              <AreaChart data={chart} margin={{ top: 4, right: 52, left: 4, bottom: 0 }}>
                <defs>
                  <linearGradient id="gDevTrail" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" style={{ stopColor: 'var(--accent)', stopOpacity: 0.35 }} />
                    <stop offset="100%" style={{ stopColor: 'var(--accent)', stopOpacity: 0 }} />
                  </linearGradient>
                </defs>
                <XAxis dataKey="ts" type="number" scale="time" domain={['dataMin', 'dataMax']} hide />
                <Tooltip content={({ active, payload }) => {
                  if (!active || !payload?.length) return null;
                  const p = payload[0].payload;
                  return (
                    <div className="tooltip" style={{ maxWidth: 260 }}>
                      <div className="tt-b">{devClock(p.ts)} · {fmtTokens(p.tok)} tok</div>
                      {p.top?.label && <div className="tt-row">“{p.top.label}”</div>}
                    </div>
                  );
                }} />
                {teamBand && [
                  { y: teamBand.p90, label: 'team top', op: 0.5 },
                  { y: teamBand.p50, label: 'team median', op: 0.45 },
                  { y: teamBand.p10, label: 'team low', op: 0.3 },
                ].map((l) => (
                  <ReferenceLine
                    key={l.label}
                    y={l.y}
                    // Recharts discards a line above the plotted day's max, which
                    // drops the band from exactly the quiet days it explains.
                    ifOverflow="extendDomain"
                    stroke="var(--text-faint)"
                    strokeDasharray="4 4"
                    strokeOpacity={l.op}
                    label={{ value: l.label, position: 'right', fill: 'var(--text-faint)', fontSize: 8 }}
                  />
                ))}
                <Area
                  type="monotone" dataKey="tok" stroke="var(--accent)" strokeWidth={1.5}
                  // Sparse days: draw visible dots so one or two buckets read as
                  // activity rather than an invisible speck.
                  dot={chart.length <= 4 ? { r: 2.5, fill: 'var(--accent)', strokeWidth: 0 } : false}
                  fill="url(#gDevTrail)"
                />
              </AreaChart>
            </ResponsiveContainer>
          )}
        </div>
        {chart && (
          <div className="dev-trail-times">
            <span>{devClock(chart[0].ts)}</span>
            <span>{devClock(chart[chart.length - 1].ts)}</span>
          </div>
        )}
      </div>

      <div className="dev-tiles">
        {tiles.map(([k, w]) => (
          <div className="dev-tile" key={k}>
            <div className="dt-v">{fmtTokens(w?.tokens || 0)}</div>
            <div className="dt-t">tok{showCost ? ` · ${fmtUSD(w?.cost || 0)}` : ''}</div>
            <div className="dt-w">✍ {fmtInt(w?.words || 0)}</div>
            <div className="dt-k">{k}</div>
          </div>
        ))}
      </div>

      {onSelect && (
        <button
          type="button"
          className="dev-analytics-btn"
          onClick={(e) => { e.stopPropagation(); onSelect(); }}
        >
          <BarChart3 size={13} />
          Full analytics
        </button>
      )}
    </div>
  );
}

// Overview-only — the web's actual MemberDetailContent.tsx layout (header +
// Analytics button, status badges, working on, summary, activity sparkline,
// check-ins, collapsible usage detail; Tasks intentionally skipped), mapped
// onto Ropeteam's synced fields. Used exclusively by OverviewWindow's
// leaf/personal-snapshot cards — landing there already *is* the destination,
// so there's no backdrop and no close button.
function OverviewMemberContent({ dev, goto }) {
  const showCost = useShowCost();
  const [showUsage, setShowUsage] = useState(true);
  const belay = belayStatus(dev);
  // A stale live sitting (their app stopped syncing mid-session) must not
  // read as "working on X" long after they've actually stopped — same guard
  // DevCard uses.
  const live = dev.status === 'away' ? null : dev.live;
  const sessions = dev.sessions || [];
  const checkins = (dev.checkins || []).slice(0, 8);
  // Web computes a server-side summary blurb; Ropeteam has no equivalent
  // field, so this falls back to the live narration (what DevCard already
  // shows as "what they're doing now") or, failing that, their latest
  // check-in — both real, honest substitutes rather than an invented one.
  const summary = live?.text || checkins[0]?.text || null;
  // Web's activity sparkline is literally dev.trail mapped to {t, value: tok}
  // — same field, direct port.
  const activity = (dev.trail || []).map((p) => ({ ts: new Date(p.t).getTime(), value: p.tok }));
  const W = dev.windows || {};
  const projects = [...new Set(sessions.map((s) => s.project).filter(Boolean))];
  // Presigned url (R2) → inline bytes (unconfigured deploy) → the local file
  // path, which only ever exists on the member's own machine.
  const shotSrc = dev.lastShot ? (dev.lastShot.url || dev.lastShot.dataUrl || (dev.lastShot.path ? 'file://' + dev.lastShot.path : '')) : '';
  const when = (iso) => (iso ? new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '');
  const CHECKIN_LABEL = { doing: 'Working on', blocker: 'Blocker', win: 'Win', note: 'Done' };

  return (
    <>
      {/* .md-head/.md-body split matters beyond styling: the overlay
          placement (`.member-detail`) is a height-constrained flex column —
          .md-body's overflow-y:auto is what makes IT scroll instead of the
          content just clipping past the dialog's max-height. The inline
          placement (a plain, unconstrained .card) doesn't need that, but the
          same classes are harmless there — no height constraint, no visible
          scrollbar, content just flows. */}
      <div className="md-head">
        <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12, width: '100%' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 14, minWidth: 0 }}>
            <DevAvatar dev={dev} style={{ width: 52, height: 52, fontSize: 19, flexShrink: 0 }} />
            <div style={{ minWidth: 0 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 17, fontWeight: 700 }}>
                {displayIdentity(dev).name}
                <span className={'dev-dot ' + dev.status} title={dev.status} />
              </div>
              <div style={{ color: 'var(--text-dim)', fontSize: 12, marginTop: 3 }}>
                {dev.team ? `${dev.team} · ` : ''}
                {dev.status === 'active' ? 'recently active' : 'last active'} {dev.updatedAt ? devWhen(dev.updatedAt) : 'never'}
              </div>
            </div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
            {goto && (
              <button
                type="button" className="refresh-btn" title="View this member's full analytics"
                style={{ display: 'flex', alignItems: 'center', gap: 6 }}
                onClick={() => goto('dashboard', dev.id, 'overview')}
              >
                <BarChart3 size={13} /> Analytics
              </button>
            )}
          </div>
        </div>
      </div>

      <div className="md-body">

      {/* Status — climb stage + belay reason. Web also has a "needs input"
          pill; Ropeteam's checkin model is a deliberately reduced 3-state one
          (no such signal exists in the synced data), so it's omitted. */}
      {(dev.signals?.climbStage || belay.blocked) && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 14 }}>
          {dev.signals?.climbStage && <span className="chip">climb: {dev.signals.climbStage}</span>}
          {belay.blocked && (
            <span className="chip" style={{ background: 'color-mix(in srgb, var(--coral) 12%, transparent)', borderColor: 'color-mix(in srgb, var(--coral) 35%, transparent)', color: 'var(--coral)' }}>
              needs help{belay.reason ? ` — ${belay.reason}` : ''}
            </span>
          )}
        </div>
      )}

      {/* Working on — current project. Web also shows a repo chip; Ropeteam
          doesn't sync a repository field, so it's omitted. The live crumbs
          are Ropeteam-specific extra detail the web has no equivalent of. */}
      {live?.project && (
        <div style={{ marginTop: 14, border: '1px solid var(--border)', borderRadius: 10, padding: '10px 12px', background: 'var(--bg-elev)' }}>
          <div style={{ fontSize: 11, color: 'var(--accent)' }}>Working on</div>
          <div style={{ fontWeight: 600, fontSize: 13, marginTop: 2 }}>{live.project}</div>
          {live.trail?.length > 0 && (
            <div className="sp-trail" style={{ margin: '6px 0 0' }}>
              {live.trail.map((t) => (
                <div className="sp-crumb" key={t.at}>
                  <span className="sp-crumb-time">{devClock(t.at)}</span>
                  <span className="sp-crumb-text">{t.text}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Progress story — Overview's personal-snapshot/leaf placement. Owns
          its own timeframe filter here (this view has no time control). */}
      <ProgressStory dev={dev} />

      <div className="md-sec-title" style={{ marginTop: 16 }}>Summary</div>
      <p style={{ fontSize: 12.5, color: 'var(--text-dim)', marginTop: 6, lineHeight: 1.5 }}>
        {summary || 'No summary yet — nothing synced this session.'}
      </p>

      {activity.length > 0 && (
        <>
          <div className="md-sec-title" style={{ marginTop: 16 }}>Activity</div>
          <div style={{ marginTop: 6, border: '1px solid rgba(255,255,255,0.06)', borderRadius: 10, padding: '8px 4px', background: 'rgba(255,255,255,0.02)' }}>
            <ResponsiveContainer width="100%" height={52}>
              <AreaChart data={activity} margin={{ top: 2, right: 2, left: 2, bottom: 0 }}>
                <Area type="monotone" dataKey="value" stroke="#adadad" strokeWidth={1.5} fill="#adadad22" dot={false} isAnimationActive={false} />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </>
      )}

      <div className="md-sec-title" style={{ marginTop: 16 }}>Check-ins ({checkins.length})</div>
      {checkins.length === 0 ? (
        <p style={{ fontSize: 12, color: 'var(--text-faint)', marginTop: 6 }}>No check-ins yet.</p>
      ) : (
        <div style={{ marginTop: 6 }}>
          {checkins.map((c, i) => (
            <div className="md-checkin" key={c.ts + i}>
              <span className={'md-checkin-type ' + c.type}>{CHECKIN_LABEL[c.type] || c.type}</span>
              <span className="md-checkin-text">{c.text}</span>
              <span className="md-when">{when(c.ts)}</span>
            </div>
          ))}
        </div>
      )}

      <div style={{ marginTop: 16, borderTop: '1px solid var(--border)', paddingTop: 12 }}>
        <button
          type="button" onClick={() => setShowUsage((v) => !v)}
          style={{ display: 'flex', alignItems: 'center', gap: 6, background: 'none', border: 'none', color: 'var(--text-dim)', fontSize: 11, textTransform: 'uppercase', letterSpacing: 0.5, cursor: 'pointer', padding: 0, fontWeight: 600 }}
        >
          {showUsage ? '▾' : '▸'} Usage detail
        </button>
        {showUsage && (
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginTop: 8 }}>
            {[['Today', W.today], ['Yesterday', W.yesterday], ['This week', W.week], ['This month', W.month]].map(([label, w]) => (
              <div key={label} style={{ border: '1px solid rgba(255,255,255,0.06)', borderRadius: 8, padding: '8px 10px', background: 'var(--bg-elev)' }}>
                <div style={{ fontSize: 11, color: 'var(--text-dim)' }}>{label}</div>
                <div style={{ fontSize: 13, fontWeight: 600, marginTop: 2 }}>{fmtTokens(w?.tokens || 0)} tok</div>
                <div style={{ fontSize: 11, color: 'var(--text-faint)', marginTop: 1 }}>
                  {showCost ? `${fmtUSD(w?.cost || 0)} · ` : ''}{fmtInt(w?.prompts || 0)} prompts
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Below this line: Ropeteam-specific detail the web's MemberDetailContent
          has no equivalent section for (it doesn't sync raw session lists or
          screenshots for other members) — kept as trailing extras rather than
          dropped, since the data is real and genuinely useful. */}
      {projects.length > 0 && (
        <section className="md-sec" style={{ marginTop: 16 }}>
          <div className="md-sec-title">Projects</div>
          <div className="md-projects">
            {projects.map((p) => <span className="md-project-pill" key={p}>{p}</span>)}
          </div>
        </section>
      )}

      <section className="md-sec" style={{ marginTop: 16 }}>
        <div className="md-sec-title">Recent sessions</div>
        {sessions.length === 0 ? (
          <div className="empty" style={{ padding: '14px 0' }}>No session summaries synced yet.</div>
        ) : (
          sessions.slice(0, 5).map((s) => (
            <div className="ds-row" key={s.sessionId || s.title}>
              <span className="ds-title" title={s.description || s.title}>{s.title || 'Session'}</span>
              {s.source === 'cowork' && <span className="chip chip-cowork">Cowork</span>}
              <span className="ds-proj">{s.project}</span>
              <span className="md-when">{when(s.startedAt)}</span>
              <span className="ds-cost">
                {showCost ? fmtUSD(s.costUsd ?? s.cost ?? 0) : `${fmtTokens(sessionTokens(s))} tok`}
              </span>
            </div>
          ))
        )}
      </section>

      {shotSrc && (
        <section className="md-sec" style={{ marginTop: 16 }}>
          <div className="md-sec-title">Latest build</div>
          <figure className="dev-shot" title={dev.lastShot.caption}>
            <img src={shotSrc} alt="latest build" loading="lazy" />
            <figcaption>{dev.lastShot.caption}</figcaption>
          </figure>
        </section>
      )}
      </div>
    </>
  );
}

const TEAM_STATUS_FILTERS = [
  { key: 'all', label: 'All' },
  { key: 'active', label: 'Active' },
  { key: 'idle', label: 'Idle' },
  { key: 'away', label: 'Away' },
];

// Ranking sorts are a manager's tool (`metric`), and spend additionally needs
// the money setting on (`cost`): once the reader has opted into dollars the
// figure is already on every card, and ordering by what is visibly there hides
// nothing. Same rules as the web wall — the two must not drift.
const TEAM_SORTS = [
  { key: 'tokens', label: 'Busiest today (high→low)', metric: true },
  { key: 'spend', label: 'Spend today (high→low)', cost: true, metric: true },
  { key: 'name', label: 'Name (A→Z)' },
  { key: 'recent', label: 'Recently active' },
];

// The ranking sorts used to pull active people to the front, which made the
// order contradict its own label (someone on 134M above someone on 2.23B) and
// reshuffled the wall every time a live sitting aged out at ten minutes. Who is
// working now is already the dot, the green card, and the status filter.
function sortDevs(devs, sortKey) {
  const byName = (a, b) => (a.name || '').localeCompare(b.name || '');
  if (sortKey === 'name') return [...devs].sort(byName);
  if (sortKey === 'recent') {
    return [...devs].sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
  }
  if (sortKey === 'spend') {
    return [...devs].sort((a, b) => (b.windows?.today?.cost || 0) - (a.windows?.today?.cost || 0) || byName(a, b));
  }
  return [...devs].sort((a, b) => (b.windows?.today?.tokens || 0) - (a.windows?.today?.tokens || 0) || byName(a, b));
}

// Everyone gets this tab; what it shows depends on the role the backend
// verdict came back with — an admin sees the whole org (real backend data),
// anyone else sees just their own card (entirely local — same computation
// that already feeds the local test hub, no backend call, no permission
// needed since it's only their own data).
// The teams this member can switch between (each stamped with myRole in that
// team) — null while loading. Fetched once per Team-tab mount.
function useMyTeams() {
  const [teams, setTeams] = useState(null);
  useEffect(() => {
    let cancelled = false;
    window.tokenAPI.syncMyTeams?.()
      .then((r) => { if (!cancelled) setTeams(Array.isArray(r?.teams) ? r.teams : []); })
      .catch(() => { if (!cancelled) setTeams([]); });
    return () => { cancelled = true; };
  }, []);
  return teams;
}

function hasCheckedInToday(dev) {
  const today = new Date().toDateString();
  return (dev.checkins || []).some((c) => c.ts && new Date(c.ts).toDateString() === today);
}

// The web's CheckinStatus has 5 states (blocked/needs-input/in-progress/
// checked-in/idle) — 'needs-input' and 'in-progress' come from a twin-flagged
// decision signal Ropeteam doesn't have. Three real states instead of five
// invented ones: blocked (belayStatus), checked-in (any check-in today), idle.
const CHECKIN_STATUS_ORDER = ['blocked', 'checked-in', 'idle'];
const CHECKIN_STATUS_META = {
  blocked: { color: 'var(--coral)', label: 'Blocked' },
  'checked-in': { color: 'var(--green)', label: 'Checked in' },
  idle: { color: 'var(--text-dim)', label: 'No check-in' },
};
function checkinStatusOf(dev, blocked) {
  if (blocked) return 'blocked';
  return hasCheckedInToday(dev) ? 'checked-in' : 'idle';
}

// Team color — Ropeteam's own 6-color accent palette (no invented hex), a
// stable hash per team name so the same team reads the same color everywhere,
// same strategy as the web's teamColor() fallback.
const TEAM_COLOR_PALETTE = [
  'var(--green)', 'var(--amber)', 'var(--accent2)',
  'var(--accent)', 'var(--pink)', 'var(--cyan)',
];
function teamColorFor(name) {
  if (!name) return 'var(--text-dim)';
  let hash = 0;
  for (let i = 0; i < name.length; i++) hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
  return TEAM_COLOR_PALETTE[hash % TEAM_COLOR_PALETTE.length];
}

// Segmented toggle — mirrors the web's <Segmented>, built from Ropeteam's own
// `.tab` button convention (already used by the Team tab's status filters)
// rather than a new component.
function Segmented({ value, onChange, options }) {
  return (
    <div style={{ display: 'flex', gap: 4 }}>
      {options.map((o) => (
        <button
          key={o.key}
          type="button"
          className={'tab' + (o.key === value ? ' active' : '')}
          onClick={() => onChange(o.key)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

// One vertical bar — sqrt-scaled height with an 8% floor for real usage and a
// hollow outline stub for zero, exactly mirroring TeamOverviewGraph.tsx's own
// bars (see that file's render section for the reasoning this was ported
// from: a linear scale flattened everyone against the heaviest consumer).
//
// `matched`/`isHovered` drive the Find-search highlight, also ported from
// TeamOverviewGraph.tsx: a search doesn't filter bars away, it dims everyone
// else and brightens + labels the match(es) — the same visual treatment
// hovering already gets, so a name search reads as "which one is that" rather
// than "everyone else disappears".
function OverviewBar({ m, maxMetric, height, onHover, onLeave, matched, isHovered, hasQuery }) {
  const raw = height === 'tokens' ? m.metricTokens : m.closure;
  const isEmpty = raw <= 0;
  const frac = maxMetric > 0 ? raw / maxMetric : 0;
  const scaled = height === 'tokens' ? Math.sqrt(frac) : frac;
  const pct = isEmpty ? 4 : Math.max(8, scaled * 100);
  const barColor = m.blocked ? 'var(--coral)' : 'var(--accent)';
  const emphasize = isHovered || matched;
  const dimmed = hasQuery && !emphasize;
  const namesVisible = matched;
  return (
    <div
      onMouseEnter={(e) => onHover(m, e.currentTarget)}
      onMouseLeave={onLeave}
      style={{
        position: 'relative', display: 'flex', flexDirection: 'column',
        justifyContent: 'flex-end', alignItems: 'center',
        height: '100%', minWidth: 7, flex: '1 1 0', maxWidth: namesVisible ? 72 : 44, cursor: 'pointer',
        zIndex: emphasize ? 20 : undefined,
      }}
    >
      {m.blocked && (
        <span
          aria-hidden
          style={{
            position: 'absolute', bottom: `${pct}%`, width: 10, height: 10,
            borderRadius: '50%', background: 'var(--coral)', transform: 'translateY(-14px)',
          }}
        />
      )}
      {namesVisible && (
        <span
          style={{
            position: 'absolute', insetInline: 0, bottom: `calc(${pct}% + ${m.blocked ? 16 : 4}px)`,
            textAlign: 'center', fontSize: 10, fontWeight: 500, lineHeight: 1.2,
            overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', pointerEvents: 'none',
            color: m.blocked ? 'var(--coral)' : 'var(--accent)',
          }}
        >
          {m.displayName}
        </span>
      )}
      <div
        style={{
          width: '100%', height: `${pct}%`, borderRadius: '3px 3px 0 0',
          transition: 'height 150ms, opacity 150ms',
          background: isEmpty ? 'transparent' : barColor,
          border: isEmpty ? `1.5px solid ${barColor}` : 'none',
          borderBottom: isEmpty ? `1.5px solid ${barColor}` : `3px solid ${matched ? 'var(--accent)' : teamColorFor(m.team)}`,
          opacity: dimmed ? 0.25 : emphasize ? 1 : isEmpty ? 0.9 : m.blocked ? 1 : 0.85,
          filter: emphasize ? 'brightness(1.25) saturate(1.05)' : 'none',
        }}
      />
    </div>
  );
}

// ---------- Overview window (manager-only) ----------
// A faithful port of the web's Team Overview page (Overview.tsx +
// TeamOverviewGraph.tsx + MemberCheckinTable.tsx + UnassignedPanel.tsx +
// DirectReportsList.tsx), restyled to Ropeteam's own theme tokens and CSS
// classes instead of Tailwind. The backend already scopes `team` to the
// actor's role before it reaches here (admin: everyone; manager: their
// managed teams + self — see getTeamSnapshot), so this renders the whole set
// it receives rather than re-deriving that scope.
//
// One structural adaptation, not a simplification: the web's Direct Reports
// list drills into a clicked person's OWN subtree via react-router (a
// multi-page app). Ropeteam has no router — it's a single nav-tab shell — so
// the same drill-down is done via `scopeId` (nav.arg), re-rendering this same
// component scoped to that person's subtree instead of navigating to a new
// page (see `subtreeIds`/`ancestors`/`directReportsHere` below). Behaviorally
// it's the same feature: breadcrumb back, personal-snapshot card, a leaf page
// for someone with no reports — just reached through Ropeteam's existing
// nav-arg mechanism (the same one Feed's deep-links already use) rather than
// a URL. Everything else — the bar chart's scaling math and Find-search
// highlight, the controls, the belay list, the check-in table, the editable
// Unassigned panel, the per-row unassign button — is a full port, including
// the write path (new /set-manager device-signed endpoint, admin-only,
// reusing the exact same UsersService validation the web's
// PATCH /users/:id/manager uses) and the admin-vs-manager gating on it
// (`isAdmin`, from the also-new isAdmin field on /me/role).
//
// One genuine, unported gap: the web's "dotted line" reports (someone whose
// SOLID report is elsewhere but who's also shown under a second lead for a
// specific project) have no equivalent in Ropeteam's synced DevSnapshot —
// there's no dotted-line field in the sync payload at all. Not fixable
// without a new data source, so it's simply absent rather than faked.
function OverviewWindow({ goto, scopeId, isAdmin, myName }) {
  const { team, loading, error } = useTeamSnapshot();
  const teams = useMyTeams();

  const [teamFilter, setTeamFilter] = useState('All');
  const [search, setSearch] = useState('');
  const [show, setShow] = useState('all');       // 'all' | 'blocked'
  const [height, setHeight] = useState('tokens'); // 'tokens' | 'closure'
  const [win, setWin] = useState('week'); // time window — same WINDOWS set as the individual-analytics view; default This Week
  const [order, setOrder] = useState('dist');     // 'dist' | 'az'
  const [hovered, setHovered] = useState(null);
  const [anchor, setAnchor] = useState(null);
  const [assignError, setAssignError] = useState(null);
  const [assigning, setAssigning] = useState(null); // member id currently saving

  // Web's Overview resets window scroll on every currentNode change so
  // drilling into someone doesn't leave you scrolled to wherever the last
  // person's page happened to be. Ropeteam's scroll container is `.content`
  // (`window` itself never scrolls — see .single-col .content in index.css),
  // so this scrolls that element instead of the window.
  const contentRef = useRef(null);
  useEffect(() => {
    contentRef.current?.scrollTo({ top: 0, left: 0, behavior: 'auto' });
  }, [scopeId]);

  // The hover card now has a clickable Analytics button, so leaving the bar
  // gives a short grace period to cross the gap into the card — otherwise it'd
  // vanish the moment the cursor left the bar and the button would be
  // unclickable. Mirrors TeamOverviewGraph.tsx's own dismissRef/cancelDismiss.
  const dismissRef = useRef(null);
  const cancelDismiss = () => {
    if (dismissRef.current) clearTimeout(dismissRef.current);
    dismissRef.current = null;
  };
  const scheduleDismiss = () => {
    cancelDismiss();
    dismissRef.current = setTimeout(() => setHovered(null), 200);
  };

  const teamOf = useMemo(() => {
    const m = new Map();
    for (const t of teams || []) for (const id of t.memberIds) if (!m.has(id)) m.set(id, t.name);
    return m;
  }, [teams]);

  const devs = useMemo(() => {
    return Object.values(team).map((raw) => {
      const d = toDevCardShape(raw);
      const belay = belayStatus(d);
      return {
        ...d,
        displayName: displayIdentity(d).name || '?',
        team: teamOf.get(d.id) || '',
        blocked: belay.blocked,
        reason: belay.reason,
        closure: closurePct(d),
        checkinStatus: checkinStatusOf(d, belay.blocked),
        // Same windowed aggregation the individual-analytics view uses, so a
        // report's tokens here match what you see when you drill into them.
        metricTokens: aggregateTrail(d.trail, d.dailyTrail, win).totals.totalTokens,
        work: (d.checkins || [])[0]?.text || '',
      };
    });
  }, [team, teamOf, win]);

  const unassigned = useMemo(() => devs.filter((d) => !d.managerId), [devs]);
  const byId = useMemo(() => new Map(devs.map((d) => [d.id, d])), [devs]);
  // managerId -> their direct reports, restricted to people actually visible
  // here (a dangling managerId pointing outside this actor's scope doesn't
  // count as a real edge for drill-down purposes).
  const childrenOf = useMemo(() => {
    const m = new Map();
    for (const d of devs) {
      if (!d.managerId || !byId.has(d.managerId)) continue;
      if (!m.has(d.managerId)) m.set(d.managerId, []);
      m.get(d.managerId).push(d);
    }
    return m;
  }, [devs, byId]);

  const scopeDev = scopeId ? byId.get(scopeId) : null;

  // Root → ... → scopeDev's parent, for the breadcrumb. Web's getAncestorChain,
  // adapted to stop at whoever this actor can actually see (their own manager
  // may be real but invisible to them — that's not a broken chain, just the
  // edge of what's synced to them).
  const ancestors = useMemo(() => {
    if (!scopeDev) return [];
    const chain = [];
    const seen = new Set([scopeDev.id]);
    let cursor = scopeDev.managerId;
    while (cursor && byId.has(cursor) && !seen.has(cursor)) {
      const node = byId.get(cursor);
      chain.unshift(node);
      seen.add(cursor);
      cursor = node.managerId;
    }
    return chain;
  }, [byId, scopeDev]);

  // Everyone at or below scopeDev — the graph and check-in table scope to the
  // subtree, same as web's subtreeIds, so a lead sees their own people rather
  // than the whole org. No scope = no restriction (today's whole-roster view).
  const subtreeIds = useMemo(() => {
    if (!scopeDev) return null;
    const ids = new Set();
    const walk = (id) => {
      if (ids.has(id)) return; // a cycle would otherwise spin here forever
      ids.add(id);
      for (const child of childrenOf.get(id) ?? []) walk(child.id);
    };
    walk(scopeDev.id);
    return ids;
  }, [childrenOf, scopeDev]);

  const subtreeScoped = useMemo(
    () => (subtreeIds ? devs.filter((d) => subtreeIds.has(d.id)) : devs),
    [devs, subtreeIds],
  );

  // People with no visible manager — the top(s) of what this actor can see.
  const rootIds = useMemo(
    () => devs.filter((d) => !d.managerId || !byId.has(d.managerId)).map((d) => d.id),
    [devs, byId],
  );

  // What "Direct reports" shows: children of scopeDev when drilled in. At the
  // top level, the web always has a single implicit root and shows THAT
  // person's direct reports immediately — replicate that when there's exactly
  // one root here too (the common case: one admin/lead nobody reports to), so
  // landing on Overview shows real people, not a single self-referential row.
  // With zero or several roots there's no one default to pick, so fall back to
  // listing the roots themselves as entry points.
  const directReportsHere = useMemo(() => {
    if (scopeDev) return childrenOf.get(scopeDev.id) ?? [];
    if (rootIds.length === 1) return childrenOf.get(rootIds[0]) ?? [];
    return rootIds.map((id) => byId.get(id)).filter(Boolean);
  }, [scopeDev, childrenOf, rootIds, byId]);
  const isLeaf = Boolean(scopeDev) && directReportsHere.length === 0;

  const scoped = useMemo(
    () => (teamFilter === 'All' ? subtreeScoped : subtreeScoped.filter((d) => d.team === teamFilter)),
    [subtreeScoped, teamFilter],
  );
  const teamNames = useMemo(
    () => [...new Set(subtreeScoped.map((d) => d.team).filter(Boolean))].sort(),
    [subtreeScoped],
  );
  const belayList = useMemo(() => scoped.filter((d) => d.blocked), [scoped]);
  const totalTokens = scoped.reduce((s, d) => s + d.metricTokens, 0);

  const q = search.trim().toLowerCase();
  const isMatch = (d) => q.length > 0 && d.displayName.toLowerCase().includes(q);

  const bars = useMemo(() => {
    const base = show === 'blocked' ? scoped.filter((d) => d.blocked) : scoped;
    const metricOf = (d) => (height === 'tokens' ? d.metricTokens : d.closure);
    return [...base].sort((a, b) =>
      order === 'az' ? a.displayName.localeCompare(b.displayName) : metricOf(b) - metricOf(a),
    );
  }, [scoped, show, order, height]);
  const matchCount = useMemo(() => (q ? bars.filter(isMatch).length : 0), [bars, q]);
  const maxMetric = Math.max(1, ...scoped.map((d) => (height === 'tokens' ? d.metricTokens : d.closure)));

  // Subtree size + how many need help, for a Direct Reports row — web's
  // getSubtreeSummary, but counting the REAL blocked signal Ropeteam already
  // computes (belayStatus) rather than the demo helper's `status !== 'active'`
  // proxy, since real data is what's available here.
  const subtreeSummary = (id) => {
    let count = 0;
    let belay = 0;
    const walk = (cur) => {
      for (const c of childrenOf.get(cur) ?? []) {
        count += 1;
        if (c.blocked) belay += 1;
        walk(c.id);
      }
    };
    walk(id);
    return { count, belay };
  };

  const assignManager = async (personId, managerId) => {
    if (assigning) return;
    setAssigning(personId);
    setAssignError(null);
    try {
      const r = await window.tokenAPI.syncSetManager(personId, managerId || null);
      if (!r.ok) throw new Error(r.error || 'Could not set the manager.');
    } catch (e) {
      setAssignError(String(e.message || e));
    } finally {
      setAssigning(null);
    }
  };

  const hour = new Date().getHours();
  const greeting = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
  const firstName = (myName || '').trim().split(/\s+/)[0] || '';

  return (
    <div className="single-col">
      {/* Greeting header, same as the web's Overview — an eyebrow, who you are
          and what time it is, then what the page is showing. */}
      <WinHeader
        eyebrow="Team overview"
        title={scopeDev ? `Overview · ${scopeDev.displayName}` : `${greeting}${firstName ? `, ${firstName}` : ''}.`}
        subtitle={
          scopeDev
            ? (isLeaf ? 'Manager view · individual' : "Manager view · this person's team")
            : "Here's the whole team at a glance — each bar is one member, coral means someone needs help."
        }
        updatedStr={loading ? 'loading…' : error ? 'error' : 'synced'}
      />
      {/* Explicit base size: unlike the rest of this app, nothing here sets a
          default font-size globally (html/body/#root/.content all skip it),
          so raw text falls back to the browser default (16px) unless every
          element sets its own size. One base here matches the 13px this app
          uses everywhere else; more specific rules below (pills, labels,
          the stat numbers) still override it as needed. */}
      <main className="content" ref={contentRef} style={{ fontSize: 13 }}>
        {/* The digest leads the page at every scope, matching the web Overview.
            Renders nothing for a non-manager — that read resolves null. */}
        <div style={{ marginBottom: 14 }}>
          <TeamStory />
        </div>
        {devs.length === 0 ? (
          <div className="empty">{loading ? 'Loading your team…' : error || 'No team data yet.'}</div>
        ) : scopeDev == null && scopeId && !loading ? (
          <div className="empty">That member isn’t visible in your team.</div>
        ) : (
          <>
            {/* Path back to the top — web's OrgBreadcrumb, each crumb jumping
                straight to that person's own scoped Overview. Shown whenever
                ANY scope is active, not just when there's an ancestor chain
                above it — someone at the top of what this actor can see (no
                visible manager) still needs a way back to "All teams". */}
            {scopeDev && (
              <nav style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--text-dim)' }}>
                <button className="refresh-btn" style={{ padding: '3px 10px' }} onClick={() => goto('overview')}>All teams</button>
                <span>›</span>
                {ancestors.map((a) => (
                  <React.Fragment key={a.id}>
                    <button className="refresh-btn" style={{ padding: '3px 10px' }} onClick={() => goto('overview', a.id)}>{a.displayName}</button>
                    <span>›</span>
                  </React.Fragment>
                ))}
                <span style={{ color: 'var(--text)', fontWeight: 600 }}>{scopeDev.displayName}</span>
              </nav>
            )}

            {/* Leaf: scopeDev has no one reporting to them — nothing to put in a
                bar graph or a reports list, so their drilled-in page is just
                their own snapshot, same content the Team tab's overlay shows,
                rendered inline since landing here already IS the destination. */}
            {isLeaf ? (
              <div className="card">
                <OverviewMemberContent dev={scopeDev} goto={goto} />
                {ancestors.length > 0 && (
                  <div style={{ marginTop: 14, paddingTop: 14, borderTop: '1px solid var(--border)', display: 'flex', justifyContent: 'space-between', fontSize: 12, color: 'var(--text-dim)' }}>
                    <span>Reports to</span>
                    <span style={{ color: 'var(--text)' }}>{ancestors[ancestors.length - 1].displayName}</span>
                  </div>
                )}
              </div>
            ) : (
              <>
            {/* Managing people doesn't mean you stop doing work yourself —
                skipped at the top level, where the page is the whole-org view. */}
            {scopeDev && (
              <div className="card">
                <p className="eyebrow">Personal snapshot</p>
                <OverviewMemberContent dev={scopeDev} goto={goto} />
              </div>
            )}

            <div className="card">
              <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12 }}>
                <div>
                  <p className="panel-title">
                    {scopeDev ? `${scopeDev.displayName}'s team` : 'Team overview'}{' '}
                    <span style={{ color: 'var(--text-dim)', fontWeight: 400 }}>
                      · {teamHeaderLabel(teamFilter, teamNames.length)}
                    </span>
                  </p>
                  <p className="panel-sub">each bar is one member</p>
                </div>
              </div>

              {/* Stat tiles */}
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 10, marginTop: 14 }}>
                <div className="card" style={{ margin: 0, padding: '10px 14px' }}>
                  <p className="set-note">Members</p>
                  <p style={{ fontSize: 17, fontWeight: 750, marginTop: 2 }}>{scoped.length}</p>
                </div>
                <div className="card" style={{ margin: 0, padding: '10px 14px', borderColor: 'color-mix(in srgb, var(--coral) 35%, transparent)', background: 'color-mix(in srgb, var(--coral) 8%, transparent)' }}>
                  <p className="set-note" style={{ color: 'var(--coral)' }}>Needs help</p>
                  <p style={{ fontSize: 17, fontWeight: 750, marginTop: 2, color: 'var(--coral)' }}>{belayList.length}</p>
                </div>
                <div className="card" style={{ margin: 0, padding: '10px 14px' }}>
                  <p className="set-note">Tokens (context)</p>
                  <p style={{ fontSize: 17, fontWeight: 750, marginTop: 2 }}>{fmtTokens(totalTokens)}</p>
                </div>
              </div>

              {/* Controls */}
              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'flex-end', gap: 16, marginTop: 16 }}>
                <div>
                  <p className="set-note" style={{ marginBottom: 4 }}>Team</p>
                  <select
                    className="fd-search" style={{ width: 160 }} value={teamFilter}
                    onChange={(e) => setTeamFilter(e.target.value)}
                    aria-label="Filter by team"
                  >
                    <option value="All">All teams</option>
                    {teamNames.map((t) => <option key={t} value={t}>{t}</option>)}
                  </select>
                </div>
                <div>
                  <p className="set-note" style={{ marginBottom: 4 }}>Find</p>
                  <input
                    type="search" className="fd-search" style={{ width: 190 }}
                    placeholder="Find a member…" aria-label="Find a member"
                    value={search} onChange={(e) => setSearch(e.target.value)}
                  />
                </div>
                <div>
                  <p className="set-note" style={{ marginBottom: 4 }}>Show</p>
                  <Segmented value={show} onChange={setShow} options={[
                    { key: 'all', label: 'All members' }, { key: 'blocked', label: 'Blocked only' },
                  ]} />
                </div>
                <div>
                  <p className="set-note" style={{ marginBottom: 4 }}>Height shows</p>
                  <Segmented value={height} onChange={setHeight} options={[
                    { key: 'tokens', label: 'Tokens' }, { key: 'closure', label: 'Closure rate' },
                  ]} />
                </div>
                <div>
                  <p className="set-note" style={{ marginBottom: 4 }}>Window</p>
                  <Segmented value={win} onChange={setWin} options={WINDOWS} />
                </div>
                <div>
                  <p className="set-note" style={{ marginBottom: 4 }}>Order</p>
                  <Segmented value={order} onChange={setOrder} options={[
                    { key: 'dist', label: 'Distribution' }, { key: 'az', label: 'A–Z' },
                  ]} />
                </div>
                <div style={{ marginLeft: 'auto', maxWidth: 260, fontSize: 11.5, lineHeight: 1.4, color: 'var(--text-dim)', border: '1px solid var(--border)', borderRadius: 8, padding: '8px 10px' }}>
                  <div>Tokens — effort burned · Closure — % of work closed (vs reopened)</div>
                  <div style={{ color: 'var(--coral)', marginTop: 2 }}>coral — needs help (high effort, low closure)</div>
                </div>
              </div>

              {/* Bar chart */}
              <div style={{ marginTop: 18 }}>
                <div style={{ display: 'flex', alignItems: 'flex-end', gap: 3, height: bars.length < 3 ? 112 : 200, paddingTop: 28, overflowX: 'auto' }}>
                  {bars.map((m) => (
                    <OverviewBar
                      key={m.id} m={m} maxMetric={maxMetric} height={height}
                      matched={isMatch(m)} isHovered={hovered?.id === m.id} hasQuery={q.length > 0}
                      onHover={(member, el) => {
                        cancelDismiss();
                        const r = el.getBoundingClientRect();
                        setAnchor({ cx: r.left + r.width / 2, top: r.top });
                        setHovered(member);
                      }}
                      onLeave={scheduleDismiss}
                    />
                  ))}
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, color: 'var(--text-dim)', marginTop: 4 }}>
                  <span>← higher consumption</span>
                  <span>lower consumption →</span>
                </div>
                {/* Find-search feedback — ported from TeamOverviewGraph.tsx: the
                    search doesn't filter bars, it highlights matches (see
                    OverviewBar), so this caption is the only place the count
                    of what matched actually shows up. */}
                {q.length > 0 && (
                  matchCount === 0 ? (
                    <p style={{ fontSize: 11, color: 'var(--text-dim)', marginTop: 4 }}>No one matches "{search.trim()}" in this view.</p>
                  ) : (
                    <p style={{ fontSize: 11, color: 'var(--accent)', marginTop: 4 }}>{matchCount} {matchCount === 1 ? 'match' : 'matches'} highlighted</p>
                  )
                )}
              </div>

              {/* Hover detail card */}
              {hovered && anchor && (
                <div
                  className="tooltip"
                  style={{
                    position: 'fixed', zIndex: 50, width: 220,
                    left: Math.max(8, Math.min(anchor.cx - 110, window.innerWidth - 228)),
                    top: Math.max(8, anchor.top - 150),
                  }}
                  onMouseEnter={cancelDismiss}
                  onMouseLeave={scheduleDismiss}
                >
                  <div className="tt-b" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <DevAvatar dev={hovered} className="" style={{
                      display: 'flex', alignItems: 'center', justifyContent: 'center',
                      width: 22, height: 22, borderRadius: '50%', flexShrink: 0, fontSize: 10, fontWeight: 700,
                      background: 'var(--surface)', border: '1px solid var(--border)', color: 'var(--accent)',
                    }} />
                    {hovered.displayName}
                    {hovered.team && (
                      <span style={{ fontSize: 10, padding: '1px 6px', borderRadius: 5, background: `color-mix(in srgb, ${teamColorFor(hovered.team)} 20%, transparent)`, color: teamColorFor(hovered.team) }}>
                        {hovered.team}
                      </span>
                    )}
                  </div>
                  <div className="tt-row">Consumption: {fmtTokens(hovered.metricTokens)} tokens</div>
                  <div className="tt-row">Closure rate: {hovered.closure}%</div>
                  <div
                    style={{
                      marginTop: 6, borderRadius: 8, padding: '5px 8px', fontSize: 12,
                      background: hovered.blocked ? 'color-mix(in srgb, var(--coral) 12%, transparent)' : 'color-mix(in srgb, var(--green) 12%, transparent)',
                      color: hovered.blocked ? 'var(--coral)' : 'var(--green)',
                    }}
                  >
                    {hovered.blocked ? `Needs help — ${hovered.reason}` : 'On track'}
                  </div>
                  {/* Straight into this person's analytics — mirrors the web's
                      hover-card button, which navigates to /analytics/:id. */}
                  <button
                    type="button"
                    className="refresh-btn"
                    style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6, width: '100%', marginTop: 8 }}
                    onClick={() => goto('dashboard', hovered.id, 'overview')}
                  >
                    <BarChart3 size={13} />
                    Analytics
                  </button>
                </div>
              )}

              {/* Needs help list */}
              <div style={{ marginTop: 18 }}>
                <p className="panel-title" style={{ color: 'var(--coral)' }}>Needs help</p>
                <p className="panel-sub">Reach out privately, never public.</p>
                {belayList.length === 0 ? (
                  <div className="empty">Nobody needs help in this view.</div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 8 }}>
                    {belayList.map((m) => (
                      <div
                        key={m.id}
                        style={{
                          display: 'grid', gridTemplateColumns: '11rem 6rem 1fr auto', alignItems: 'center', gap: 12,
                          borderRadius: 10, border: '1px solid var(--border)', borderLeft: '3px solid var(--coral)',
                          background: 'var(--bg-elev)', padding: '10px 14px',
                        }}
                      >
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, minWidth: 0, fontWeight: 600 }}>
                          <DevAvatar dev={m} className="" style={{
                            display: 'flex', alignItems: 'center', justifyContent: 'center',
                            width: 24, height: 24, borderRadius: '50%', flexShrink: 0, fontSize: 10, fontWeight: 700,
                            background: 'var(--surface)', border: '1px solid var(--border)', color: 'var(--accent)',
                          }} />
                          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{m.displayName}</span>
                        </span>
                        {m.team ? (
                          <span style={{ fontSize: 11, padding: '1px 6px', borderRadius: 5, justifySelf: 'start', background: `color-mix(in srgb, ${teamColorFor(m.team)} 20%, transparent)`, color: teamColorFor(m.team) }}>
                            {m.team}
                          </span>
                        ) : <span />}
                        <span style={{ color: 'var(--coral)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{m.reason}</span>
                        <span style={{ color: 'var(--text-dim)', fontSize: 12, justifySelf: 'end' }}>{m.closure}% closure</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            <OverviewCheckinTable devs={scoped} />

            {directReportsHere.length > 0 && (
              <div className="card">
                <p className="eyebrow">Reports</p>
                <p className="panel-title" style={{ marginTop: 2 }}>Direct reports</p>
                <p className="panel-sub">
                  {scopeDev ? 'Click anyone to see their team.' : 'The top of the tree — click anyone to see their team.'}
                </p>
                {assignError && <p className="onboarding-error" style={{ marginTop: 6 }}>{assignError}</p>}
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 8 }}>
                  {directReportsHere.map((d) => {
                    const sub = subtreeSummary(d.id);
                    return (
                      <div
                        key={d.id}
                        style={{
                          display: 'flex', alignItems: 'stretch', width: '100%',
                          border: '1px solid var(--border)', borderRadius: 10,
                        }}
                      >
                        <button
                          type="button" onClick={() => goto('overview', d.id)}
                          style={{
                            display: 'flex', alignItems: 'center', justifyContent: 'space-between', flex: 1, minWidth: 0,
                            padding: '10px 14px', border: 'none', background: 'transparent', color: 'inherit', font: 'inherit',
                            textAlign: 'left', cursor: 'pointer',
                          }}
                        >
                          <span style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                            <DevAvatar dev={d} className="" style={{
                              display: 'flex', alignItems: 'center', justifyContent: 'center',
                              width: 24, height: 24, borderRadius: '50%', flexShrink: 0, fontSize: 10, fontWeight: 700,
                              background: 'var(--surface)', border: '1px solid var(--border)', color: 'var(--accent)',
                            }} />
                            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{d.displayName}</span>
                            {d.blocked && <span style={{ width: 7, height: 7, borderRadius: '50%', background: 'var(--coral)', flexShrink: 0 }} title="Needs help" />}
                          </span>
                          <span style={{ display: 'flex', alignItems: 'center', gap: 8, color: 'var(--text-dim)', fontSize: 12 }}>
                            {sub.count > 0 && (
                              <span>
                                {sub.count} {sub.count === 1 ? 'person' : 'people'}
                                {sub.belay > 0 && <span style={{ color: 'var(--coral)' }}> · {sub.belay} need{sub.belay === 1 ? 's' : ''} help</span>}
                              </span>
                            )}
                            <ChevronRight size={14} />
                          </span>
                        </button>
                        {/* Admin-only: clear this person's manager, moving them to
                            Unassigned — mirrors DirectReportsList.tsx's per-row
                            UserMinus button. Not offered for the top-of-tree
                            fallback rows (no scopeDev) since those already have
                            no manager to clear. */}
                        {isAdmin && scopeDev && (
                          <button
                            type="button"
                            title={`Remove ${d.displayName} from this manager`}
                            aria-label={`Remove ${d.displayName} from this manager`}
                            disabled={assigning === d.id}
                            onClick={(e) => { e.stopPropagation(); void assignManager(d.id, null); }}
                            style={{
                              display: 'flex', alignItems: 'center', justifyContent: 'center', width: 38,
                              border: 'none', borderLeft: '1px solid var(--border)', background: 'transparent',
                              color: 'var(--text-dim)', cursor: assigning === d.id ? 'default' : 'pointer',
                            }}
                          >
                            <UserMinus size={14} />
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Only at the top, and only when there's a gap worth showing: the
                people nobody has placed. Matches web's isRoot gate — a scoped
                subtree view isn't the place to fix org-wide gaps. */}
            {/* Reporting lines used to sit here. They moved out for the same
                reason as on the web: this page answers "what is happening", and
                assigning a manager is a setup task done once. It lives with the
                roster on the Team tab instead. */}
              </>
            )}
          </>
        )}
      </main>
    </div>
  );
}

// ---------- Climb window (manager-only) ----------
// The web's Climb (Climb.tsx + ClimbField.tsx) on this app's own data: the
// same team snapshot Overview and Team already poll, mapped once into the node
// shape ClimbView draws. No new IPC, no second endpoint — the derivation reuses
// the very helpers Overview's bars are built from (toDevCardShape, belayStatus,
// checkinStatusOf, teamColorFor), so the two views can never disagree on who's
// stuck or which team someone is on.
function ClimbWindow({ goto }) {
  const { team, loading, error } = useTeamSnapshot();
  const teams = useMyTeams();

  // The same cached This-Week digest the Overview's Team story reads — one
  // fetch, no new generation. Null (no digest yet, or not a manager) leaves
  // the wall on activity sizing with an honest note in the rail.
  const [digest, setDigest] = useState(null);
  useEffect(() => {
    let cancelled = false;
    Promise.resolve(window.tokenAPI?.teamDigest?.({}))
      .catch(() => null)
      .then((d) => {
        if (!cancelled && d && (d.headline || (d.items || []).length)) setDigest(d);
      });
    return () => { cancelled = true; };
  }, []);

  // Digest findings reshaped for the field: per-member work-item facts (impact
  // = Σ rubric.impact of shipped items), insights pinned to their people, and
  // who-worked-with-whom pairs — digest projects unioned with live synced
  // sessions so the wiring stays current between digests.
  const signals = useMemo(() => {
    if (!digest) return null;
    const facts = new Map();
    for (const it of digest.items || []) {
      const f = facts.get(it.memberId) || { shipped: 0, doing: 0, blocked: 0, impact: 0 };
      if (it.status === 'shipped') { f.shipped += 1; f.impact += it.rubric?.impact || 0; }
      else if (it.status === 'blocked') f.blocked += 1;
      else f.doing += 1;
      facts.set(it.memberId, f);
    }
    const insightsBy = new Map();
    for (const ins of digest.insights || []) {
      for (const id of ins.memberIds || []) {
        if (!insightsBy.has(id)) insightsBy.set(id, []);
        insightsBy.get(id).push(ins);
      }
    }
    const byProject = new Map();
    for (const p of digest.projects || []) {
      byProject.set(p.name, { ids: new Set(p.memberIds || []), churn: p.trend === 'churning' });
    }
    const weekAgo = Date.now() - 7 * 86400e3;
    for (const raw of Object.values(team)) {
      for (const s of raw.sessions || []) {
        if (!s.project || !s.startedAt || Date.parse(s.startedAt) < weekAgo) continue;
        const entry = byProject.get(s.project) || { ids: new Set(), churn: false };
        entry.ids.add(raw.id);
        byProject.set(s.project, entry);
      }
    }
    const pairs = new Map();
    for (const [name, entry] of byProject) {
      const ids = [...entry.ids].sort();
      for (let i = 0; i < ids.length; i++) {
        for (let j = i + 1; j < ids.length; j++) {
          const key = `${ids[i]}:${ids[j]}`;
          const pair = pairs.get(key) || { a: ids[i], b: ids[j], projects: [], churn: false };
          pair.projects.push(name);
          pair.churn = pair.churn || entry.churn;
          pairs.set(key, pair);
        }
      }
    }
    let maxImpact = 0;
    for (const f of facts.values()) maxImpact = Math.max(maxImpact, f.impact);
    return {
      facts,
      insightsBy,
      insights: digest.insights || [],
      workPairs: [...pairs.values()],
      covered: new Set(digest.coveredMemberIds || []),
      maxImpact,
      windowLabel: digest.windowLabel || 'This Week',
      windowFrom: digest.windowFrom,
      allClear: !!digest.allClear,
    };
  }, [digest, team]);

  // Every team a member belongs to, not just the first — the wall's "same
  // team" wiring is per-team, so someone on two teams threads into both.
  const teamsOf = useMemo(() => {
    const m = new Map();
    for (const t of teams || []) {
      for (const id of t.memberIds) {
        if (!m.has(id)) m.set(id, []);
        if (!m.get(id).includes(t.name)) m.get(id).push(t.name);
      }
    }
    return m;
  }, [teams]);

  // Dominant shared project this week — what the wall ropes by when the org
  // chart is a single bucket. Tokens decide; private sessions never place anyone.
  const projectOf = (d) => {
    const weekAgo = Date.now() - 7 * 86400e3;
    const totals = new Map();
    for (const s of d.sessions || []) {
      if (s.private || !s.project) continue;
      const ts = Date.parse(s.endedAt || s.startedAt || '');
      if (!Number.isFinite(ts) || ts < weekAgo) continue;
      totals.set(s.project, (totals.get(s.project) || 0) + (s.tokens?.total || 0) + 1);
    }
    let best = '';
    let bestV = -1;
    for (const [name, v] of [...totals.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
      if (v > bestV) { best = name; bestV = v; }
    }
    return best || 'No project';
  };

  const members = useMemo(() => Object.values(team).map((raw) => {
    const d = toDevCardShape(raw);
    const belay = belayStatus(d);
    const memberTeams = teamsOf.get(d.id) || [];
    const primary = memberTeams[0] || '';
    const status = checkinStatusOf(d, belay.blocked);
    return {
      id: d.id,
      name: displayIdentity(d).name || '?',
      avatarUrl: d.avatarDataUrl || null,
      team: primary,
      teams: memberTeams,
      teamColor: teamColorFor(primary),
      project: projectOf(d),
      managerId: d.managerId || null,
      blocked: belay.blocked,
      reason: belay.reason || '',
      work: (d.checkins || [])[0]?.text || '',
      // What their card would narrate: the live sitting, then newest shared
      // sessions — the tooltip's answer to "what are they climbing on".
      now: d.status !== 'away' && d.live?.text ? String(d.live.text).trim() : '',
      recent: [...(d.sessions || [])]
        .filter((s) => !s.private && (s.title || s.description))
        .sort((a, b) => String(b.endedAt || '').localeCompare(String(a.endedAt || '')))
        .slice(0, 2)
        .map((s) => ({
          id: s.sessionId,
          title: s.title || s.description,
          project: s.project || '',
          endedAt: s.endedAt || '',
        })),
      statusLabel: CHECKIN_STATUS_META[status].label,
      statusColor: CHECKIN_STATUS_META[status].color,
      tokensToday: d.windows?.today?.tokens ?? 0,
      costToday: d.windows?.today?.cost ?? 0,
      active: d.status === 'active',
      // A live sitting on a laptop that stopped syncing isn't a live session —
      // same guard DevCard applies before it narrates one.
      inSession: d.status !== 'away' && !!d.live,
    };
  }), [team, teamsOf]);

  return (
    <div className="single-col">
      <WinHeader
        title="The Climb"
        subtitle={
          'Manager view · where attention is needed' +
          (signals ? ` · sized by shipped impact · ${signals.windowLabel}` : '')
        }
        updatedStr={loading ? 'loading…' : error ? 'error' : 'synced'}
      />
      <main className="content" style={{ fontSize: 13 }}>
        <ClimbView
          members={members}
          loading={loading}
          error={error}
          signals={signals}
          colorFor={teamColorFor}
          onSelect={(m) => goto('dashboard', m.id, 'brain')}
        />
      </main>
    </div>
  );
}

function teamHeaderLabel(teamFilter, count) {
  return teamFilter === 'All' ? `all ${count} team${count === 1 ? '' : 's'}` : teamFilter;
}

// Check-in table — a faithful port of MemberCheckinTable.tsx: search + status
// filter chips (counts reflect the search), sorted most-attention-first.
function OverviewCheckinTable({ devs }) {
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');

  const rows = useMemo(
    () => [...devs].sort((a, b) =>
      CHECKIN_STATUS_ORDER.indexOf(a.checkinStatus) - CHECKIN_STATUS_ORDER.indexOf(b.checkinStatus)
      || a.displayName.localeCompare(b.displayName)),
    [devs],
  );
  const q = search.trim().toLowerCase();
  const searched = useMemo(
    () => (!q ? rows : rows.filter((d) => d.displayName.toLowerCase().includes(q) || d.team.toLowerCase().includes(q))),
    [rows, q],
  );
  const counts = useMemo(() => {
    const c = {};
    for (const d of searched) c[d.checkinStatus] = (c[d.checkinStatus] || 0) + 1;
    return c;
  }, [searched]);
  const filtered = statusFilter === 'all' ? searched : searched.filter((d) => d.checkinStatus === statusFilter);

  return (
    <div className="card">
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
        <div>
          <p className="panel-title">Today's check-ins</p>
          <p className="panel-sub">{rows.length} member{rows.length === 1 ? '' : 's'}, sorted by who needs a look first</p>
        </div>
        <input
          type="search" className="fd-search" style={{ width: 220 }}
          placeholder="Search members…" aria-label="Search members"
          value={search} onChange={(e) => setSearch(e.target.value)}
        />
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 10 }}>
        <button
          type="button" className={'tab' + (statusFilter === 'all' ? ' active' : '')}
          onClick={() => setStatusFilter('all')}
        >
          All {searched.length}
        </button>
        {CHECKIN_STATUS_ORDER.map((s) => (
          <button
            key={s} type="button" className={'tab' + (statusFilter === s ? ' active' : '')}
            onClick={() => setStatusFilter((cur) => (cur === s ? 'all' : s))}
            style={statusFilter === s ? { borderColor: CHECKIN_STATUS_META[s].color, color: CHECKIN_STATUS_META[s].color } : undefined}
          >
            {CHECKIN_STATUS_META[s].label} {counts[s] || 0}
          </button>
        ))}
      </div>

      <table style={{ marginTop: 10 }}>
        <thead><tr><th>Member</th><th>Check-in</th><th>Working on</th></tr></thead>
        <tbody>
          {filtered.length === 0 && (
            <tr><td colSpan={3} className="empty">No members match your search or filter.</td></tr>
          )}
          {filtered.map((d) => {
            const meta = CHECKIN_STATUS_META[d.checkinStatus];
            const working = d.checkinStatus === 'blocked' ? (d.reason || '') : d.work;
            return (
              <tr key={d.id}>
                <td>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 10 }}>
                    <DevAvatar dev={d} className="" style={{
                      display: 'flex', alignItems: 'center', justifyContent: 'center',
                      width: 26, height: 26, borderRadius: '50%', flexShrink: 0, fontSize: 11, fontWeight: 700,
                      background: `color-mix(in srgb, ${teamColorFor(d.team)} 15%, transparent)`,
                      border: `1.5px solid ${teamColorFor(d.team)}`,
                    }} />
                    {d.displayName}
                    {d.team && (
                      <span style={{ fontSize: 10, padding: '1px 6px', borderRadius: 5, flexShrink: 0, background: `color-mix(in srgb, ${teamColorFor(d.team)} 20%, transparent)`, color: teamColorFor(d.team) }}>
                        {d.team}
                      </span>
                    )}
                  </span>
                </td>
                <td>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '2px 8px', borderRadius: 999, fontSize: 11, background: `color-mix(in srgb, ${meta.color} 18%, transparent)`, color: meta.color }}>
                    <span style={{ width: 6, height: 6, borderRadius: '50%', background: meta.color }} />
                    {meta.label}
                  </span>
                </td>
                <td style={d.checkinStatus === 'blocked' ? { color: 'var(--coral)' } : undefined} title={working}>
                  {working}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function TeamWindow({ isManager, mySnapshot, myId, goto }) {
  const teams = useMyTeams();
  // Verdicts still pending — show a loading beat rather than wrongly implying
  // "you only get your own card" and then flipping a moment later.
  if (isManager === null || teams === null) {
    return (
      <div className="single-col">
        <WinHeader title="Team analytics" subtitle="Checking your team access…" updatedStr="connecting…" />
        <main className="content"><div className="empty">Loading your team…</div></main>
      </div>
    );
  }
  // Everyone gets the browser now — teammates see each other, so the server
  // already returns every colleague a member shares a team with. Gating this on
  // isManager threw that away and showed them a single card.
  //
  // What still differs by role is inside: ranking sorts are manager-only, so a
  // peer gets name and recency. Someone with nobody else in scope simply sees a
  // wall of one, which needs no separate view.
  return <ManagerTeamView teams={teams} isManager={isManager} myId={myId} goto={goto} />;
}

// Your own card goes to your own analytics page, same as a manager's card goes
// to that member's — one destination for "tell me more about this person",
// instead of a card that opens a summary overlay and a card that navigates.
function ManagerTeamView({ teams, isManager, myId, goto }) {
  const { team, loading, error } = useTeamSnapshot();
  const showCost = useShowCost();
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [sortKey, setSortKey] = useState('tokens');

  // Team switcher — the same teams managed on the web admin. 'all' = whatever
  // the server let this person see (admin: whole org; manager: their managed
  // teams' members + self; plain member: just their own card). Selecting a
  // team narrows within that — a member-role team naturally shows only them.
  const [teamFilter, setTeamFilter] = useState('all');

  // Your own card is in the list, same as the web's team analytics. It used to
  // be dropped unless you found a hidden Cmd+Shift+M — which made the app's
  // headcount and team-spend numbers disagree with the web's for the same team.
  const devs = useMemo(() => {
    let all = Object.values(team).map(toDevCardShape);
    if (teamFilter !== 'all') {
      const t = teams.find((x) => x.id === teamFilter);
      if (t) all = all.filter((d) => t.memberIds.includes(d.id));
    }
    return all;
  }, [team, teamFilter, teams]);
  const active = devs.filter((d) => d.status === 'active').length;
  const todayCost = devs.reduce((s, d) => s + (d.windows?.today?.cost || 0), 0);
  const todayTok = devs.reduce((s, d) => s + (d.windows?.today?.tokens || 0), 0);

  // Turning the money setting off mid-session must not leave the grid sorted by
  // something nobody can see any more.
  //
  // Teammates can browse each other, and a peer-facing list ordered by a metric
  // is a leaderboard however it is labelled — so ranking sorts are a manager's
  // tool only. Everyone else gets name and recency.
  const sortOptions = TEAM_SORTS.filter((s) => (showCost || !s.cost) && (isManager || !s.metric));
  const fallback = isManager ? 'tokens' : 'name';
  const sort = sortOptions.some((s) => s.key === sortKey) ? sortKey : fallback;

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    let base = devs;
    if (statusFilter !== 'all') base = base.filter((d) => d.status === statusFilter);
    if (q) base = base.filter((d) => (d.name || '').toLowerCase().includes(q));
    return sortDevs(base, sort);
  }, [devs, query, statusFilter, sort]);

  return (
    <div className="single-col">
      <WinHeader
        title="Team analytics"
        subtitle={isManager ? 'Manager view · real team data' : 'Your teams · your activity'}
        updatedStr={loading ? 'loading…' : error ? 'error' : 'synced'}
      />
      <main className="content">
        <div className="team-band">
          <div className="tb-item"><b>{devs.length}</b> developer{devs.length !== 1 ? 's' : ''}</div>
          <div className="tb-item"><b className="tb-green">{active}</b> active now</div>
          <div className="tb-item"><b>{fmtTokens(todayTok)}</b> tokens today</div>
          {showCost && <div className="tb-item"><b>{fmtUSD(todayCost)}</b> team spend today</div>}
        </div>

        <div className="fd-controls">
          <div className="fd-filters">
            {teams.length > 0 && (
              <select
                className="fd-search"
                style={{ width: 170 }}
                value={teamFilter}
                onChange={(e) => setTeamFilter(e.target.value)}
                aria-label="Filter by team"
              >
                <option value="all">All teams</option>
                {teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
              </select>
            )}
            {TEAM_STATUS_FILTERS.map((f) => (
              <button
                key={f.key}
                type="button"
                className={'tab' + (f.key === statusFilter ? ' active' : '')}
                onClick={() => setStatusFilter(f.key)}
              >{f.label}</button>
            ))}
            <select
              className="fd-search"
              style={{ width: 190 }}
              value={sort}
              onChange={(e) => setSortKey(e.target.value)}
              aria-label="Sort team by"
            >
              {sortOptions.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
            </select>
          </div>
          <input
            type="search"
            className="fd-search"
            placeholder="Search by name…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>

        {devs.length === 0 && (
          <div className="empty">{loading ? 'Loading your team…' : error || 'No team data yet.'}</div>
        )}
        {devs.length > 0 && shown.length === 0 && (
          <div className="empty">No one matches this search or filter.</div>
        )}
        <div className="team-grid">
          {shown.map((d) => <DevCard key={d.id} dev={d} peers={devs} onSelect={() => goto('dashboard', d.id, 'team')} />)}
        </div>
      </main>
    </div>
  );
}

// ---------- Settings window ----------
function SettingsWindow({ onLoggedOut, aiAvailable }) {
  return (
    <div className="single-col">
      {/* Settings renders its OWN header so Save can sit on the title line —
          the state that decides Save's label and enabled-ness lives in there,
          and lifting it up here just to hand it back would be plumbing for
          nothing. */}
      <Settings onLoggedOut={onLoggedOut} aiAvailable={aiAvailable} />
    </div>
  );
}

// ---------- About / landing window ----------
function HomeWindow({ payload }) {
  return (
    <div className="single-col">
      <div className="win-dragbar" />
      <main className="content" style={{ paddingTop: 8 }}>
        <Home records={payload?.records || []} sessions={payload?.sessions || []} inputs={payload?.inputs || []} />
      </main>
    </div>
  );
}

// ---------- Activity window (the main one) ----------
function ActivityWindow({ payload, reload, err, loading, focusTick }) {
  const records = payload?.records || [];
  const inputs = payload?.inputs || [];
  const sessions = payload?.sessions || [];
  const [checkins, setCheckins] = useState([]);
  const [cycleId, setCycleId] = useState(0);
  const [pulses, setPulses] = useState([]);
  const seenReqIds = useRef(null);

  const refreshCheckins = async () => setCheckins(await window.tokenAPI.listCheckins());

  const doRefresh = async () => {
    const [p] = await Promise.all([reload(), refreshCheckins()]);
    if (p && p.records) {
      if (seenReqIds.current === null) {
        seenReqIds.current = new Set(p.records.map((r) => r.requestId).filter(Boolean));
      } else {
        const fresh = p.records.filter((r) => r.requestId && !seenReqIds.current.has(r.requestId));
        for (const r of fresh) seenReqIds.current.add(r.requestId);
        if (fresh.length) {
          setPulses((prev) => [...prev, {
            id: 'p' + Date.now(), ts: new Date().toISOString(),
            tokens: fresh.reduce((s, r) => s + r.totalTokens, 0),
            cost: fresh.reduce((s, r) => s + r.cost, 0),
            requests: fresh.length,
            models: [...new Set(fresh.map((r) => r.modelName))],
            projects: [...new Set(fresh.map((r) => r.project))],
          }].slice(-20));
        }
      }
    }
    setCycleId((c) => c + 1);
  };

  useEffect(() => {
    doRefresh();
    const id = setInterval(doRefresh, REFRESH_MS);
    return () => clearInterval(id);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="activity-window">
      <SidePanel
        sessions={sessions}
        checkins={checkins}
        records={records}
        inputs={inputs}
        pulses={pulses}
        cycleId={cycleId}
        refreshMs={REFRESH_MS}
        loading={loading}
        err={err}
        aiAvailable={!!payload?.aiAvailable}
        claudeCodeDetected={payload?.claudeCodeDetected}
        onManualRefresh={doRefresh}
        onRefreshCheckins={refreshCheckins}
        onOpenDetailed={(id) => window.tokenAPI.openWindow('feed', id || undefined)}
        onOpenWindow={(mode) => window.tokenAPI.openWindow(mode)}
        focusTick={focusTick}
      />
    </div>
  );
}

// Every page this shell can render. Which of them reach a given person's top
// bar is decided by MANAGER_NAV / MEMBER_NAV below — a key staying in this list
// while off someone's bar is deliberate: it keeps the page a real, reachable
// destination (a deep-linked #feed hash, the tray's Open Activity / Open Feed,
// Cmd+Shift+K's activity/checkin goto), exactly how the web keeps its
// off-the-rail routes reachable by URL.
// Names match the web's rail wherever the two do the same job. "My usage" is
// deliberately NOT "Analytics": on the web that word means a member's work
// page, and this tab is your own token spend. "Team analytics" is the web's
// name for the same browse-people-then-open-one job this tab does.
const NAV_ITEMS = [
  { key: 'activity', label: 'Activity', Icon: ActivityIcon },
  { key: 'dashboard', label: 'My usage', Icon: BarChart3 },
  { key: 'feed', label: 'My feed', managerLabel: 'Feed', Icon: Rss },
  { key: 'team', label: 'Team analytics', Icon: Users },
  { key: 'teams2', label: 'Teams', Icon: Users2 },
  { key: 'roles', label: 'Roles', Icon: ShieldCheck },
  // A plain member's own work page. Team analytics used to be their only way
  // in — it scoped server-side to a "team" of one, which was a confusing
  // door to your own report. Managers keep Team analytics and reach their own
  // page the same way they reach anyone's.
  { key: 'mywork', label: 'My work', Icon: FileText },
  { key: 'workbench', label: 'Workbench', Icon: Terminal },
  { key: 'chat', label: 'Chat', Icon: MessageSquare },
  { key: 'overview', label: 'Overview', Icon: LayoutDashboard },
  // The org as a wall of team ropes — Overview's data, spatial.
  { key: 'brain', label: 'The Climb', Icon: Mountain },
  { key: 'settings', label: 'Settings', Icon: SettingsIcon },
  { key: 'home', label: 'About', Icon: Info },
];

// The two bars, in the order each audience gets them. Managers/admins get the
// staff surface the web app now shows (Overview, the Climb, Team, Analytics) plus
// Settings/About; everyone else keeps the personal surface they have today.
// Overview and the Climb appear in neither member list, so nothing manager-only
// can leak onto a plain member's bar.
//
// Managers keep Activity and Feed too: they write code on this machine like
// anyone else, and leaving them off meant that opening Overview stranded them —
// the bar dropped the tab they arrived on and offered no way back.
const MANAGER_NAV = ['overview', 'team', 'feed', 'brain', 'teams2', 'roles', 'workbench', 'chat', 'activity', 'dashboard', 'settings', 'home'];
const MEMBER_NAV = ['activity', 'dashboard', 'feed', 'mywork', 'workbench', 'chat', 'team', 'settings', 'home'];
// Pages only a manager/admin may see at all — the render gates below refuse to
// draw them otherwise, and no bar ever shows them to a plain member.
//
// 'team' is deliberately NOT here: teammates browse each other. The server
// decides who is in scope (TeamsService.listTeammateIds), so a member sees the
// people they share a team with and nobody else — and every write on that
// surface is still refused to them.
const MANAGER_PAGES = new Set(['overview', 'brain', 'teams2', 'roles']);

// Real device signature, not a login — the app has no auth of its own, so
// this asks the backend "is this device's account an admin" the same way
// every ingestion call proves identity. Polled occasionally (not just once)
// so flipping sync on/enrolling/losing admin doesn't need an app restart to
// take effect.
const ROLE_POLL_MS = 60000;
const ROLE_RETRY_MS = 5000;
// Three-state manager verdict: null = still checking (Team tab shows a
// loading state, NOT "just your card"), then true/false once the backend
// answers. While the verdict is unknown (backend cold, network blip) retry
// every few seconds instead of waiting out the whole poll interval — this is
// what used to make the Team tab show only your own card for up to a minute
// after launch. After a few misses we stop blocking (fall back to the own-card
// view) but keep retrying, and a later success upgrades the view in place.
// `isAdmin` is separate from `isManager` — the web's Overview gates
// reporting-line WRITES (Unassigned's dropdown, Direct Reports' remove
// button) on admin specifically, not "any manager". Both come off the same
// poll/retry loop as isManager since they're answered by the same call.
function useMyRole() {
  const [isManager, setIsManager] = useState(null);
  // The org brands the top bar. It rides on the role poll rather than a
  // second call — this already runs, and a logo changes about once a year.
  const [org, setOrg] = useState({ name: '', logo: null });
  const [isAdmin, setIsAdmin] = useState(null);
  useEffect(() => {
    let cancelled = false;
    let timer = null;
    let failures = 0;
    const poll = async () => {
      let verdict = null;
      let adminVerdict = null;
      try {
        const r = await window.tokenAPI.syncMyRole();
        if (r && !r.error) {
          verdict = !!r.isManager; adminVerdict = !!r.isAdmin;
          setOrg({ name: r.orgName || '', logo: r.orgLogoDataUrl || null });
        }
      } catch { /* transport failure — treat as unknown */ }
      if (cancelled) return;
      if (verdict === null) {
        failures += 1;
        if (failures >= 3) {
          setIsManager((prev) => (prev === null ? false : prev));
          setIsAdmin((prev) => (prev === null ? false : prev));
        }
        timer = setTimeout(poll, ROLE_RETRY_MS);
      } else {
        failures = 0;
        setIsManager(verdict);
        setIsAdmin(adminVerdict);
        timer = setTimeout(poll, ROLE_POLL_MS);
      }
    };
    poll();
    return () => { cancelled = true; clearTimeout(timer); };
  }, []);
  return { isManager, isAdmin, org };
}

// Left icon rail — the web app's Sidebar, same shape: brand mark on top, then
// one icon tile per page with its label underneath. The rail is the window's
// drag region (the traffic lights sit in the padding above the mark) and the
// buttons opt out so they stay clickable. It scrolls once the list outgrows a
// short screen, rather than clipping the last items with nothing to hint at
// them.
// A primary nav rail must never scroll — a tab you have to find by scrolling is
// a tab nobody clicks, and on a short window the last items were simply gone.
// Slack and VS Code both answer this the same way: show what fits, fold the
// rest behind one "More" control. We measure rather than hard-code a count,
// because the number that fits depends on the window height.
function SideNav({ active, onSelect, items, unread = 0 }) {
  const appIcon = useAppIcon();
  const navRef = useRef(null);
  const moreRef = useRef(null);
  const [fits, setFits] = useState(items.length);
  const [moreOpen, setMoreOpen] = useState(false);

  useEffect(() => {
    const el = navRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const measure = () => {
      // Before first layout the box is 0 tall; measuring then would collapse
      // the rail to one item and nothing would ask it to grow back.
      if (!el.clientHeight) return;
      const row = el.querySelector('.side-nav-item');
      if (!row) return;
      const style = window.getComputedStyle(el);
      const gap = parseFloat(style.rowGap || style.gap) || 0;
      const unit = row.getBoundingClientRect().height + gap;
      if (unit <= 0) return;
      const room = Math.max(1, Math.floor((el.clientHeight + gap) / unit));
      // Room for everything, or room for (room - 1) plus the More button.
      setFits(room >= items.length ? items.length : Math.max(1, room - 1));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [items.length]);

  // The page you are ON is always on the rail. Without this, deep-linking to an
  // overflowed page highlights nothing and the rail looks broken.
  const { shown, hidden } = useMemo(() => {
    if (fits >= items.length) return { shown: items, hidden: [] };
    const head = items.slice(0, fits);
    const tail = items.slice(fits);
    const activeIdx = tail.findIndex((n) => n.key === active);
    if (activeIdx < 0) return { shown: head, hidden: tail };
    const promoted = tail[activeIdx];
    return {
      shown: [...head.slice(0, fits - 1), promoted],
      hidden: [head[fits - 1], ...tail.filter((_, i) => i !== activeIdx)],
    };
  }, [items, fits, active]);

  useEffect(() => {
    if (!moreOpen) return undefined;
    const onDown = (e) => {
      if (!moreRef.current?.contains(e.target)) setMoreOpen(false);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') setMoreOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [moreOpen]);

  const item = ({ key, label, Icon }) => (
    <button
      key={key}
      type="button"
      title={label}
      aria-label={label}
      className={'side-nav-item' + (key === active ? ' active' : '')}
      onClick={() => onSelect(key)}
    >
      <span className="side-nav-icon">
        <Icon size={19} strokeWidth={1.9} />
        {/* Unread lives on the rail, so it is visible from every screen — which
            is the only place it is any use. */}
        {key === 'chat' && unread > 0 ? (
          <span className="side-nav-badge">{unread > 99 ? '99+' : unread}</span>
        ) : null}
      </span>
      <span className="side-nav-label">{label}</span>
    </button>
  );

  return (
    <aside className="side-rail">
      <img className="side-rail-mark" src={appIcon} alt="Ropeteam" />
      <nav className="side-nav" ref={navRef}>
        {shown.map(item)}
        {hidden.length ? (
          <div className="side-nav-more" ref={moreRef}>
            <button
              type="button"
              title={`More — ${hidden.map((n) => n.label).join(', ')}`}
              aria-label="More"
              aria-expanded={moreOpen}
              className={'side-nav-item' + (moreOpen ? ' active' : '')}
              onClick={() => setMoreOpen((v) => !v)}
            >
              <span className="side-nav-icon"><MoreHorizontal size={19} strokeWidth={1.9} /></span>
              <span className="side-nav-label">More</span>
            </button>
            {moreOpen ? (
              <div className="side-nav-pop glass-overlay">
                {hidden.map(({ key, label, Icon }) => (
                  <button
                    key={key}
                    type="button"
                    className={'side-nav-poprow' + (key === active ? ' active' : '')}
                    onClick={() => {
                      setMoreOpen(false);
                      onSelect(key);
                    }}
                  >
                    <Icon size={15} strokeWidth={1.9} />
                    {label}
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}
      </nav>
    </aside>
  );
}

// Minute-level display, so a 30s tick is plenty — at most half a minute of lag,
// at a fraction of the wakeups. Same cadence and format as the web's TopBar.
function useClock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(id);
  }, []);
  return {
    time: now.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }),
    date: `${now.toLocaleDateString('en-GB', { weekday: 'short', day: '2-digit', month: 'short' })} · ${now.getFullYear()}`,
  };
}

// The org this device is bound to, worn as the top bar's brand. With a single
// membership it stays the plain wordmark; with more it becomes a switcher chip,
// same UX as the web's OrgSwitcher — picking another org re-binds the device
// (sync.cjs switchOrg) and reloads the renderer, so every poll, socket and
// cache in this window restarts scoped to the new org and nothing leaks across.
function OrgSwitcher({ org }) {
  const [orgs, setOrgs] = useState([]);
  const [open, setOpen] = useState(false);
  const [switchingTo, setSwitchingTo] = useState(null);
  const rootRef = useRef(null);

  const refresh = () => {
    window.tokenAPI.syncMyOrgs()
      .then((r) => { if (Array.isArray(r?.orgs)) setOrgs(r.orgs); })
      .catch(() => { /* list unavailable — the brand just stays a wordmark */ });
  };
  useEffect(() => { refresh(); }, []);

  useEffect(() => {
    if (!open) return undefined;
    const onDown = (e) => {
      if (!rootRef.current?.contains(e.target)) setOpen(false);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const currentId = orgs.find((o) => o.current)?.orgId ?? null;

  const switchTo = async (target) => {
    if (target.orgId === currentId || switchingTo) return;
    setSwitchingTo(target.orgId);
    const res = await window.tokenAPI.syncSwitchOrg(target.orgId).catch(() => null);
    if (res?.ok) {
      window.location.reload();
      return;
    }
    // Switch refused (network / membership revoked mid-flight) — stay put.
    setSwitchingTo(null);
  };

  const brand = (
    <>
      {org?.logo && <img className="tb-orglogo" src={org.logo} alt="" />}
      {org?.name || 'ropeteam'}
      {!org?.name && <span className="tb-dot">.</span>}
    </>
  );

  if (orgs.length < 2) return <span className="tb-brand">{brand}</span>;

  return (
    <div className="tb-orgswitch" ref={rootRef}>
      <button
        type="button"
        className="tb-brand tb-org-chip"
        onClick={() => { if (!open) refresh(); setOpen(!open); }}
        aria-haspopup="listbox"
        aria-expanded={open}
        title="Switch organization"
      >
        {brand}
        <ChevronDown size={14} className={`tb-org-chev${open ? ' open' : ''}`} />
      </button>
      {open && (
        <div className="tb-org-menu glass-overlay" role="listbox">
          <p className="tb-org-menuhead">Your organizations</p>
          {orgs.map((o) => (
            <button
              key={o.orgId}
              type="button"
              role="option"
              aria-selected={o.orgId === currentId}
              className={`tb-org-row${o.orgId === currentId ? ' active' : ''}`}
              disabled={switchingTo !== null}
              onClick={() => switchTo(o)}
            >
              <span className="tb-org-rowmain">
                {o.logoDataUrl ? (
                  <img className="tb-org-rowlogo" src={o.logoDataUrl} alt="" />
                ) : (
                  <span className="tb-org-rowinitial" aria-hidden="true">
                    {(o.name || '?').charAt(0).toUpperCase()}
                  </span>
                )}
                <span className="tb-org-col">
                  <span className="tb-org-rowname">{o.name}</span>
                  <span className="tb-org-role">{o.role}</span>
                </span>
              </span>
              {switchingTo === o.orgId
                ? <Loader2 size={15} className="tms-spin" />
                : o.orgId === currentId && <Check size={15} />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// The web's TopBar, org switcher included — the brand doubles as the chip.
function TopBar({ onLoggedOut, org }) {
  const { time, date } = useClock();
  const theme = useTheme();
  const dark = theme === 'dark';
  // Signing out here un-enrolls the device, so it asks first — same guard the
  // web puts on its sign-out, and the stakes are higher on this side.
  const [confirmOut, setConfirmOut] = useState(false);
  const [busy, setBusy] = useState(false);

  const signOut = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await window.tokenAPI.syncLogout();
      setConfirmOut(false);
      onLoggedOut?.();
    } finally {
      setBusy(false);
    }
  };

  return (
    <header className="app-topbar">
      <OrgSwitcher org={org} />
      <div className="tb-right">
        <ClaudeConnect />
        <div className="tb-clock">
          <div className="tb-time">{time}</div>
          <div className="tb-date">{date}</div>
        </div>
        <button
          type="button"
          className="tb-icon"
          onClick={() => setTheme(dark ? 'light' : 'dark')}
          title={dark ? 'Light mode' : 'Dark mode'}
          aria-label={dark ? 'Switch to light mode' : 'Switch to dark mode'}
        >
          {dark ? <Sun size={16} /> : <Moon size={16} />}
        </button>
        <button
          type="button"
          className="tb-icon"
          onClick={() => setConfirmOut(true)}
          title="Sign out"
          aria-label="Sign out"
        >
          <LogOut size={16} />
        </button>
      </div>

      {confirmOut && (
        <div className="ma-modal" onClick={() => setConfirmOut(false)} role="presentation">
          <div
            className="ma-modal-card glass-overlay tb-confirm"
            onClick={(e) => e.stopPropagation()}
            role="dialog" aria-modal="true" aria-label="Sign out"
          >
            <div className="ma-modal-head">
              <div>
                <div className="md-sec-title" style={{ marginBottom: 4 }}>Sign out</div>
                <p className="ma-dim" style={{ margin: 0 }}>
                  This un-enrolls the device. Syncing stops and you'll need a fresh code to link it again.
                </p>
              </div>
            </div>
            <div className="tb-confirm-actions">
              <button type="button" className="refresh-btn" onClick={() => setConfirmOut(false)}>Cancel</button>
              <button type="button" className="refresh-btn tb-danger" onClick={signOut} disabled={busy}>
                {busy ? 'Signing out…' : 'Sign out'}
              </button>
            </div>
          </div>
        </div>
      )}
    </header>
  );
}

// Bundles what used to be six separate BrowserWindows (Activity, Analytics,
// Feed, Settings, Team, About) into one window with a persistent nav rail.
// `nav` is the single source of truth for which view is showing; it starts
// from the URL hash (so `openWindow('feed', id)`-style deep links still work
// on first load) but is otherwise driven entirely by in-app nav-rail clicks
// or the main process's 'goto' event (tray menu, Cmd+Shift+K, etc.).
// Mandatory onboarding: the app shell only renders once this device is
// enrolled with the backend. null = still checking (blank beat, no
// flicker), false = show Onboarding, true = normal app.
// Polls rather than checking once: a background sync can clear the local
// identity on its own now (DeviceSignatureGuard rejecting a removed member —
// see sync.cjs's post(), which calls the same logout() this Settings button
// does), with nothing telling this renderer it happened. Same interval as
// useMyRole's own poll, so a removed member's app returns to Onboarding
// within a minute instead of endlessly retrying failed syncs in the background.
function useEnrollment() {
  const [enrolled, setEnrolled] = useState(null);
  useEffect(() => {
    let cancelled = false;
    const check = () => {
      window.tokenAPI.syncStatus()
        .then((s) => { if (!cancelled) setEnrolled(!!s?.enrolled); })
        .catch(() => { if (!cancelled) setEnrolled(false); });
    };
    check();
    const id = setInterval(check, ROLE_POLL_MS);
    return () => { cancelled = true; clearInterval(id); };
  }, []);
  return [enrolled, () => setEnrolled(true), () => setEnrolled(false)];
}

export default function App() {
  const [enrolled, markEnrolled, markLoggedOut] = useEnrollment();

  // The chat connection lives here, for as long as the app does.
  //
  // It used to be opened by the Chat screen and closed when that screen
  // unmounted, so presence meant "is looking at Chat" — and nobody sits on
  // Chat while they work in Workbench. Holding an empty subscription from the
  // shell keeps one connection alive; Chat subscribes to the same one for its
  // own events. Only sign-out closes it.
  // Unread, for the rail badge. Also drives the dock badge, the chime and the
  // native notification — all of which used to live inside the Chat screen and
  // therefore only fired while you were already looking at chat, which is the
  // one moment a notification is pointless.
  const [unread, setUnread] = useState(0);
  const meIdRef = useRef('');
  useEffect(() => {
    window.tokenAPI
      ?.chatDirectory?.()
      .then((d) => {
        if (d?.me?.userId) meIdRef.current = d.me.userId;
      })
      .catch(() => {});
  }, [enrolled]);

  useEffect(() => {
    if (!enrolled) return undefined;

    // The badge is a SET of unread threads kept in step by the stream — a
    // message adds its thread, a read (from any of my clients) removes it.
    // The directory is fetched once to seed it, on reconnect (missed events),
    // and on a slow timer as the safety net; it no longer rides every event.
    const unreadKeys = new Set();
    // Bumped on every stream mutation; a directory answer that raced one is
    // stale the moment it lands, so it is dropped instead of clobbering the
    // set — the next reseed (reconnect or timer) trues it up.
    let gen = 0;
    const applyBadge = () => {
      setUnread(unreadKeys.size);
      window.tokenAPI?.chatBadge?.(unreadKeys.size);
    };
    const refreshUnread = () => {
      const genAtSend = gen;
      window.tokenAPI
        ?.chatDirectory?.()
        .then((d) => {
          if (!d || !Array.isArray(d.channels)) return;
          // The directory read doubles as identity self-heal: the one-shot
          // fetch above can fail and my own messages would chime forever.
          if (d.me?.userId) meIdRef.current = d.me.userId;
          if (gen !== genAtSend) return;
          unreadKeys.clear();
          for (const c of d.channels) if (c.unread) unreadKeys.add(c.threadKey);
          if (Array.isArray(d.people)) {
            for (const p of d.people) if (p.unread) unreadKeys.add(p.threadKey);
          }
          applyBadge();
        })
        .catch(() => {});
    };

    const unsubscribe = subscribeChat({
      onReady: refreshUnread,
      onMessage: (threadKey, message) => {
        // `fromId` is absent on older servers — fall back to the full count
        // and stay quiet, announcing my own message is worse than no chime.
        if (!message || !message.fromId) {
          refreshUnread();
          return;
        }
        // Edits and delete-tombstones are not new activity — the server never
        // moves the thread header for them, so neither badge nor chime should.
        if (message.editedAt || message.deletedAt) return;
        if (message.fromId === meIdRef.current) {
          // My message from another client marks the thread read server-side.
          gen += 1;
          if (unreadKeys.delete(threadKey)) applyBadge();
          return;
        }
        gen += 1;
        unreadKeys.add(threadKey);
        applyBadge();
        chime();
        notify(message);
      },
      onRead: (threadKey) => {
        gen += 1;
        if (unreadKeys.delete(threadKey)) applyBadge();
      },
    });

    refreshUnread();
    // Chat clears a thread locally the moment it is opened; this is how the
    // dock and rail badges learn about it without a round-trip.
    const onRead = (e) => {
      const threadKey = e?.detail?.threadKey;
      if (!threadKey) return refreshUnread();
      gen += 1;
      if (unreadKeys.delete(threadKey)) applyBadge();
    };
    window.addEventListener('ropeteam:chat-read', onRead);
    const timer = setInterval(refreshUnread, 300000);
    return () => {
      window.removeEventListener('ropeteam:chat-read', onRead);
      clearInterval(timer);
      unsubscribe();
      closeChatSocket();
    };
  }, [enrolled]);

  const { payload, err, loading, reload } = useUsage();
  // Everyone gets the Team tab — it's just scoped by what TeamWindow shows
  // them (their own card vs. the whole org), not whether the tab exists.
  // Overview and the Climb are different: they're manager-only, hidden entirely
  // otherwise, same as on the web. `isManager === null` (role still loading)
  // falls to the member bar, so there's no flash of a staff tab before the role
  // check resolves.
  const { isManager, isAdmin, org } = useMyRole();

  const [nav, setNav] = useState(() => {
    const raw = (window.location.hash || '').replace(/^#/, '');
    const [modeRaw, hashArg] = raw.split('/');
    const mode = NAV_ITEMS.some((n) => n.key === modeRaw) ? modeRaw : 'activity';
    return { mode, arg: hashArg };
  });
  const [focusTick, setFocusTick] = useState(0);

  // The bar also always carries wherever you actually are: the window opens on
  // #activity and the tray can send anyone to Activity or Feed, so a manager
  // sent to a page that's off their bar still gets a highlighted tab instead of
  // a top bar highlighting nothing. Manager-only keys are never injected this
  // way — a member deep-linked to #overview still doesn't get the tab.
  const visibleNavItems = useMemo(() => {
    const keys = isManager ? MANAGER_NAV : MEMBER_NAV;
    const current = keys.includes(nav.mode) || MANAGER_PAGES.has(nav.mode) ? [] : [nav.mode];
    return [...current, ...keys]
      .map((key) => NAV_ITEMS.find((n) => n.key === key))
      .filter(Boolean)
      // Feed holds both tabs for a manager.
      .map((n) => (isManager && n.managerLabel ? { ...n, label: n.managerLabel } : n));
  }, [isManager, nav.mode]);

  // Non-staff sent to a staff page land on their own work, not a blank screen.
  useEffect(() => {
    if (isManager === false && MANAGER_PAGES.has(nav.mode)) setNav({ mode: 'mywork', arg: null });
  }, [isManager, nav.mode]);

  // One source of truth for whether dollars render at all. Polled with the
  // usage tick so flipping the setting reaches every open window.
  useEffect(() => {
    const read = () => window.tokenAPI.getSettings().then((s) => primeShowCost(s?.showCost)).catch(() => {});
    read();
    const id = setInterval(read, REFRESH_MS);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    const off = window.tokenAPI.onGoto?.((data) => {
      if (!data || !data.mode) return;
      setNav({ mode: data.mode, arg: data.arg });
    });
    return off;
  }, []);

  // A goto to activity/checkin means "focus the check-in composer" —
  // replaces the old dedicated 'navigate' IPC channel.
  useEffect(() => {
    if (nav.mode === 'activity' && nav.arg === 'checkin') setFocusTick((t) => t + 1);
  }, [nav]);

  // Every non-activity view polls on its own cadence when it becomes active.
  useEffect(() => {
    if (nav.mode === 'activity') return; // activity drives its own refresh cycle
    reload();
    const id = setInterval(reload, REFRESH_MS);
    return () => clearInterval(id);
  }, [nav.mode]); // eslint-disable-line react-hooks/exhaustive-deps

  // `from` remembers which tab a member drill-down was opened from, so the
  // detail view can offer a way back there instead of a hardcoded Overview.
  const goto = (mode, arg, from) => setNav({ mode, arg, from });

  // Gate: no app until the device is enrolled (see useEnrollment above).
  if (enrolled === null) return <div className="app-shell" />;
  if (enrolled === false) return <Onboarding onEnrolled={markEnrolled} />;

  return (
    <div className="app-shell">
      {/* A member's analytics rides the 'dashboard' key with an arg, so it
          would otherwise light up "My usage" while showing someone else.
          Point it at the tab you got there from instead. */}
      <SideNav
        active={nav.mode === 'dashboard' && nav.arg ? (nav.from || (isManager ? 'team' : 'mywork')) : nav.mode}
        onSelect={(mode) => goto(mode)}
        items={visibleNavItems}
        unread={unread}
      />
      {/* Rail on the left, bar across the content beside it — the web's
          MainLayout shape, so the two shells read the same. */}
      <div className="app-main">
      <TopBar onLoggedOut={markLoggedOut} org={org} />
      <div className="app-content">
        {nav.mode === 'activity' && (
          <ActivityWindow payload={payload} reload={reload} err={err} loading={loading} focusTick={focusTick} />
        )}
        {nav.mode === 'dashboard' && (
          nav.arg
            ? <MemberAnalytics
                memberId={nav.arg}
                goto={goto}
                backTo={nav.from}
                isAdmin={isAdmin}
                isManager={isManager}
                myId={payload?.memberId}
                fallbackSnapshot={payload?.mySnapshot}
              />
            : <AnalyticsWindow payload={payload} reload={reload} />
        )}
        {nav.mode === 'feed' && <FeedWindow payload={payload} reload={reload} initialSession={nav.arg} isManager={isManager} goto={goto} />}
        {nav.mode === 'settings' && <SettingsWindow onLoggedOut={markLoggedOut} aiAvailable={!!payload?.aiAvailable} />}
        {nav.mode === 'workbench' && <Workbench initialArg={nav.arg} />}
        {nav.mode === 'chat' && <Chat initialArg={nav.arg} />}
        {nav.mode === 'home' && <HomeWindow payload={payload} />}
        {nav.mode === 'mywork' && (
          <MemberAnalytics
            memberId={payload?.memberId || payload?.mySnapshot?.id || ''}
            goto={goto}
            isAdmin={isAdmin}
            isManager={isManager}
            myId={payload?.memberId}
            // Their own card is computed locally and needs no enrolment, which
            // is what makes this page work for a member who is not in the
            // synced team snapshot.
            fallbackSnapshot={payload?.mySnapshot}
          />
        )}
        {nav.mode === 'roles' && isManager && <People mode="roles" goto={goto} isAdmin={isAdmin} myId={payload?.memberId} />}
        {nav.mode === 'teams2' && isManager && <People mode="teams" goto={goto} isAdmin={isAdmin} myId={payload?.memberId} />}
        {nav.mode === 'team' && <TeamWindow isManager={isManager} mySnapshot={payload?.mySnapshot} myId={payload?.memberId} goto={goto} />}
        {nav.mode === 'overview' && isManager && <OverviewWindow goto={goto} scopeId={nav.arg} isAdmin={isAdmin} myName={payload?.developerName} />}
        {nav.mode === 'brain' && isManager && <ClimbWindow goto={goto} />}
      </div>
      </div>
      {/* Edo — the check-in bot, floating over every view. Members only: see
          showCheckinBot for who it's hidden from and why. */}
      {showCheckinBot(payload?.userEmail) && <EdoBot />}
    </div>
  );
}
