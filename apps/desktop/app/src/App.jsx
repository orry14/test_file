import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ResponsiveContainer, AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip,
  PieChart, Pie, Cell, BarChart, Bar,
} from 'recharts';
import { WINDOWS, windowStart, aggregate, aggregateTrail, bucketLabel, fmtUSD, fmtTokens, fmtInt, fmtDuration } from './lib/aggregate.js';
import appIcon from './assets/landing/appicon.png';
import Feed from './components/Feed.jsx';
import SidePanel, { useTypedText } from './components/SidePanel.jsx';
import Settings from './components/Settings.jsx';
import Home from './components/Home.jsx';
import EdoBot from './components/EdoBot.jsx';
import Onboarding from './components/Onboarding.jsx';
import ProgressStory from './components/ProgressStory.jsx';
import BrainView from './components/BrainView.jsx';
import {
  Activity as ActivityIcon, BarChart3, Rss, Users,
  Settings as SettingsIcon, Info, LayoutDashboard, ChevronRight, UserMinus,
  Brain as BrainIcon,
} from 'lucide-react';

const REFRESH_MS = 30000;
const MODEL_COLORS = ['#4E6BFF', '#7C90FF', '#6FB5D8', '#7FD1AE', '#D9B96C', '#9D8CFF', '#FF6B6B'];
const TOKEN_COLORS = { input: '#4E6BFF', output: '#7C90FF', cacheWrite: '#6FB5D8', cacheRead: '#3E4666' };

// Accounts that own/operate the check-in companion — the floating check-in bot
// is hidden for them (they don't check in against their own avatar). Named
// accounts, not a role: other admins and managers still check in like anyone.
const CHECKIN_HIDDEN_EMAILS = new Set([
  'abhi@bmuse.com',
  'edo@napster.com',
  'edo@touchcast.com',
  'edosegal@gmail.com',
]);

const showCheckinBot = (email) => !CHECKIN_HIDDEN_EMAILS.has((email || '').trim().toLowerCase());

// Hidden toggle for the Team view: Cmd/Ctrl+Shift+M reveals the manager's own
// card (dropped by default). A manager can flip it on to see their own numbers.
const SELF_CARD_HOTKEY = (e) =>
  (e.metaKey || e.ctrlKey) && e.shiftKey && (e.key === 'm' || e.key === 'M');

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

function CostTooltip({ active, payload }) {
  if (!active || !payload || !payload.length) return null;
  const p = payload[0].payload;
  return (
    <div className="tooltip">
      <div className="tt-b">{p.bucket}</div>
      <div className="tt-row">Cost: {fmtUSD(p.cost)}</div>
      <div className="tt-row">Tokens: {fmtTokens(p.tokens)}</div>
      <div className="tt-row">Requests: {fmtInt(p.requests)}</div>
    </div>
  );
}

function KPICard({ label, value, sub, color, flash }) {
  return (
    <div className={'card kpi' + (flash ? ' flash' : '')}>
      <div className="k-label">{color && <span className="k-badge" style={{ background: color }} />}{label}</div>
      <div className="k-value">{value}</div>
      {sub && <div className="k-sub">{sub}</div>}
    </div>
  );
}

// Header shared by the secondary (Analytics / Feed / Settings) windows.
function WinHeader({ title, subtitle, updatedStr, onRefresh }) {
  return (
    <header className="win-header">
      <div className="wh-title">
        <div className="wh-titlerow">
          <img className="win-mark" src={appIcon} alt="" />
          <h1>{title}</h1>
        </div>
        {subtitle && <p>{subtitle}</p>}
      </div>
      <div className="status">
        <span className="live-dot" />
        Live · {updatedStr}
        {onRefresh && <button className="refresh-btn" onClick={onRefresh}>Refresh now</button>}
      </div>
    </header>
  );
}

// ---------- Analytics window ----------
function AnalyticsWindow({ payload, reload }) {
  const records = payload?.records || [];
  const inputs = payload?.inputs || [];
  const [win, setWin] = useState('today'); // land on today's numbers; tabs switch ranges
  const [chartWin, setChartWin] = useState('week');
  const agg = useMemo(() => aggregate(records, win, undefined, inputs), [records, inputs, win]);
  const chartAgg = useMemo(() => aggregate(records, chartWin, undefined, inputs), [records, inputs, chartWin]);
  const t = agg.totals;
  const inp = agg.input;
  const leverage = inp.words > 0 ? Math.round(t.totalTokens / inp.words) : 0;
  const tokenTypeData = [
    { name: 'Input', value: t.input, key: 'input' },
    { name: 'Output', value: t.output, key: 'output' },
    { name: 'Cache write', value: t.cacheWrite, key: 'cacheWrite' },
    { name: 'Cache read', value: t.cacheRead, key: 'cacheRead' },
  ].filter((d) => d.value > 0);
  const updatedStr = payload?.generatedAt ? new Date(payload.generatedAt).toLocaleTimeString() : '—';

  return (
    <div className="single-col">
      <WinHeader title="Analytics" subtitle="Human input & AI output, over time" updatedStr={updatedStr} onRefresh={reload} />
      <nav className="tabs">
        {WINDOWS.map((w) => (
          <button key={w.key} className={'tab' + (w.key === win ? ' active' : '')} onClick={() => setWin(w.key)}>{w.label}</button>
        ))}
      </nav>
      <main className="content">
        <section className="kpis">
          <KPICard label="Total cost" value={fmtUSD(t.cost)} sub={`${fmtInt(t.requests)} requests`} color="var(--green)" />
          <KPICard label="AI tokens out" value={fmtTokens(t.totalTokens)} sub={`Output ${fmtTokens(t.output)}`} color="var(--accent)" />
          <KPICard label="Words you typed" value={fmtInt(inp.words)} sub={`${fmtInt(inp.prompts)} prompts`} color="#7FD1AE" />
          <KPICard label="Leverage" value={leverage ? `${fmtInt(leverage)}×` : '—'} sub="AI tokens per word typed" color="var(--accent2)" />
        </section>

        <section className="panels">
          <div className="card">
            <div className="panel-head">
              <p className="panel-title">Cost over time</p>
              <div className="chart-tabs">
                {WINDOWS.map((w) => (
                  <button key={w.key} className={'chart-tab' + (w.key === chartWin ? ' active' : '')} onClick={() => setChartWin(w.key)}>{w.label}</button>
                ))}
              </div>
            </div>
            <p className="panel-sub">{WINDOWS.find((w) => w.key === chartWin)?.label} · bucketed by {chartAgg.gran} · {fmtUSD(chartAgg.totals.cost)} total</p>
            {chartAgg.series.length === 0 ? <div className="empty">No usage in this range.</div> : (
              <ResponsiveContainer width="100%" height={260}>
                <AreaChart data={chartAgg.series} margin={{ top: 6, right: 8, left: 0, bottom: 0 }}>
                  <defs>
                    <linearGradient id="gCost" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#4E6BFF" stopOpacity={0.55} />
                      <stop offset="100%" stopColor="#4E6BFF" stopOpacity={0.03} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid stroke="rgba(255,255,255,0.07)" vertical={false} />
                  <XAxis
                    dataKey="ts" type="number" scale="time" domain={['dataMin', 'dataMax']}
                    tickFormatter={(v) => bucketLabel(v, chartWin)}
                    tick={{ fill: '#9BA2BC', fontSize: 11 }} tickLine={false} axisLine={{ stroke: 'rgba(255,255,255,0.10)' }} minTickGap={42}
                  />
                  <YAxis tickFormatter={(v) => '$' + (v >= 1 ? v.toFixed(0) : v.toFixed(2))} tick={{ fill: '#9BA2BC', fontSize: 11 }} tickLine={false} axisLine={false} width={52} />
                  <Tooltip content={<CostTooltip />} />
                  <Area type="monotone" dataKey="cost" stroke="#4E6BFF" strokeWidth={1.6} dot={false} fill="url(#gCost)" />
                </AreaChart>
              </ResponsiveContainer>
            )}
          </div>

          <div className="card">
            <p className="panel-title">Your input over time <span style={{ color: '#7FD1AE', fontWeight: 400 }}>· words you typed</span></p>
            <p className="panel-sub">{WINDOWS.find((w) => w.key === chartWin)?.label} · bucketed by {chartAgg.gran} · {fmtInt(chartAgg.input.words)} words · {fmtInt(chartAgg.input.prompts)} prompts</p>
            {chartAgg.input.words === 0 ? <div className="empty">No typed input in this range.</div> : (
              <ResponsiveContainer width="100%" height={200}>
                <BarChart data={chartAgg.series} margin={{ top: 6, right: 8, left: 0, bottom: 0 }}>
                  <CartesianGrid stroke="rgba(255,255,255,0.07)" vertical={false} />
                  <XAxis
                    dataKey="ts" type="number" scale="time" domain={['dataMin', 'dataMax']}
                    tickFormatter={(v) => bucketLabel(v, chartWin)}
                    tick={{ fill: '#9BA2BC', fontSize: 11 }} tickLine={false} axisLine={{ stroke: 'rgba(255,255,255,0.10)' }} minTickGap={42}
                  />
                  <YAxis tickFormatter={(v) => fmtInt(v)} tick={{ fill: '#9BA2BC', fontSize: 11 }} tickLine={false} axisLine={false} width={44} />
                  <Tooltip content={({ active, payload }) => {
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
                  <Bar dataKey="words" fill="#7FD1AE" radius={[2, 2, 0, 0]} maxBarSize={22} />
                </BarChart>
              </ResponsiveContainer>
            )}
          </div>

          <div className="card">
            <p className="panel-title">Cost by model</p>
            <p className="panel-sub">Share of spend · {WINDOWS.find((w) => w.key === win)?.label}</p>
            {agg.models.length === 0 ? <div className="empty">No usage in this window.</div> : (
              <>
                <ResponsiveContainer width="100%" height={190}>
                  <PieChart>
                    <Pie data={agg.models} dataKey="cost" nameKey="name" cx="50%" cy="50%" innerRadius={52} outerRadius={82} paddingAngle={2} stroke="none">
                      {agg.models.map((m, i) => <Cell key={m.name} fill={MODEL_COLORS[i % MODEL_COLORS.length]} />)}
                    </Pie>
                    <Tooltip formatter={(v, n) => [fmtUSD(v), n]} contentStyle={{ background: '#13151F', border: '1px solid rgba(255,255,255,0.10)', borderRadius: 10 }} />
                  </PieChart>
                </ResponsiveContainer>
                <div className="legend">
                  {agg.models.map((m, i) => (
                    <div className="legend-row" key={m.name}>
                      <span className="dot" style={{ background: MODEL_COLORS[i % MODEL_COLORS.length] }} />
                      <span className="lg-name">{m.name}</span>
                      <span className="lg-val">{fmtUSD(m.cost)}</span>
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
                  <CartesianGrid stroke="rgba(255,255,255,0.07)" horizontal={false} />
                  <XAxis type="number" tickFormatter={fmtTokens} tick={{ fill: '#9BA2BC', fontSize: 11 }} axisLine={false} tickLine={false} />
                  <YAxis type="category" dataKey="name" tick={{ fill: '#C1C7DB', fontSize: 12 }} axisLine={false} tickLine={false} width={90} />
                  <Tooltip formatter={(v) => fmtInt(v) + ' tokens'} contentStyle={{ background: '#13151F', border: '1px solid rgba(255,255,255,0.10)', borderRadius: 10 }} cursor={{ fill: '#ffffff08' }} />
                  <Bar dataKey="value" radius={[0, 6, 6, 0]}>
                    {tokenTypeData.map((d) => <Cell key={d.key} fill={TOKEN_COLORS[d.key]} />)}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            )}
          </div>

          <div className="card">
            <p className="panel-title">Model breakdown</p>
            <p className="panel-sub">Cost, requests, and tokens per model</p>
            <table>
              <thead><tr><th>Model</th><th className="num">Requests</th><th className="num">Tokens</th><th className="num">Cost</th></tr></thead>
              <tbody>
                {agg.models.length === 0 && <tr><td colSpan={4} className="empty">No usage in this window.</td></tr>}
                {agg.models.map((m, i) => (
                  <tr key={m.name}>
                    <td><span className="model-pill"><span className="dot" style={{ background: MODEL_COLORS[i % MODEL_COLORS.length] }} />{m.name}</span></td>
                    <td className="num">{fmtInt(m.requests)}</td>
                    <td className="num">{fmtTokens(m.totalTokens)}</td>
                    <td className="num cost-strong">{fmtUSD(m.cost)}</td>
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
            <thead><tr><th>Project</th><th className="num">Requests</th><th className="num">Input</th><th className="num">Output</th><th className="num">Cache read</th><th className="num">Cost</th></tr></thead>
            <tbody>
              {agg.projects.length === 0 && <tr><td colSpan={6} className="empty">No usage in this window.</td></tr>}
              {agg.projects.slice(0, 12).map((p) => (
                <tr key={p.name}>
                  <td className="mono">{p.name}</td>
                  <td className="num">{fmtInt(p.requests)}</td>
                  <td className="num">{fmtTokens(p.input)}</td>
                  <td className="num">{fmtTokens(p.output)}</td>
                  <td className="num">{fmtTokens(p.cacheRead)}</td>
                  <td className="num cost-strong">{fmtUSD(p.cost)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>

        <footer className="footer">
          <span>Source: {payload?.sourceDir || '~/.claude/projects'}</span>
          <span>Costs use Anthropic published pricing (cache write 1.25×/2×, cache read 0.1×)</span>
          {payload?.titlingOverhead?.calls > 0 && (
            <span>AI overhead: {fmtTokens(payload.titlingOverhead.inputTokens + payload.titlingOverhead.outputTokens)} tok · {fmtUSD(payload.titlingOverhead.costUsd)} — excluded from totals</span>
          )}
        </footer>
      </main>
    </div>
  );
}

// ---------- Member analytics window (manager view of a report's usage) ----------
// Reuses AnalyticsWindow's exact layout/JSX wherever the synced DevSnapshot has
// an honest equivalent to the self-view's raw records. Two sections don't and
// are adapted rather than faked:
//  - "Cost by model" is all-time only, not windowed — DevSnapshot.models is a
//    flat lifetime rollup for other members (see ropeteam.types.ts's comment
//    on Windows.models: the desktop app doesn't sync the per-window form yet).
//  - "Tokens by type" (input/output/cache write/cache read) doesn't exist here
//    at all — no per-type breakdown is ever synced for another member.
//  - "Top projects" reads dev.sessions (session count/tokens/cost per
//    project) instead of self-view's per-token-type project rollup — the only
//    per-project signal that IS synced — so it's a different table, not a
//    smaller version of the same one.
// See aggregateTrail() in lib/aggregate.js for how trail/dailyTrail (already
// bucketed, unlike raw records) get reshaped into the same chart-ready shape.
function MemberAnalyticsWindow({ memberId, goto }) {
  const { team, loading, error } = useTeamSnapshot();
  const raw = team[memberId];
  const dev = useMemo(() => (raw ? toDevCardShape(raw) : null), [raw]);
  const name = dev ? displayIdentity(dev).name : '';

  const [win, setWin] = useState('today');
  const [chartWin, setChartWin] = useState('week');
  const agg = useMemo(() => aggregateTrail(dev?.trail, dev?.dailyTrail, win), [dev, win]);
  const chartAgg = useMemo(() => aggregateTrail(dev?.trail, dev?.dailyTrail, chartWin), [dev, chartWin]);
  const t = agg.totals;
  const inp = agg.input;
  const leverage = inp.words > 0 ? Math.round(t.totalTokens / inp.words) : 0;
  const models = dev?.models || [];

  const projects = useMemo(() => {
    const by = {};
    for (const s of dev?.sessions || []) {
      const key = s.project || 'Unknown';
      (by[key] ||= { name: key, sessions: 0, tokens: 0, cost: 0 });
      by[key].sessions += 1;
      by[key].tokens += s.tokens?.total || 0;
      by[key].cost += s.costUsd || 0;
    }
    return Object.values(by).sort((a, b) => b.cost - a.cost);
  }, [dev]);

  const updatedStr = dev?.updatedAt ? new Date(dev.updatedAt).toLocaleTimeString() : '—';

  if (!dev) {
    return (
      <div className="single-col">
        <WinHeader title="Analytics" subtitle="Manager view" updatedStr={loading ? 'loading…' : error ? 'error' : 'synced'} />
        <main className="content">
          <div className="empty">{loading ? 'Loading…' : error || 'This member isn’t in your synced team yet.'}</div>
        </main>
      </div>
    );
  }

  return (
    <div className="single-col">
      <WinHeader title={`Analytics · ${name}`} subtitle="Manager view · this member's usage" updatedStr={updatedStr} />
      <nav className="tabs">
        {/* No router in Ropeteam (single nav-tab shell, same reason Direct
            Reports is flat) — a tab back to Overview stands in for the web's
            breadcrumb link. */}
        <button className="tab" onClick={() => goto('overview')}>← Overview</button>
        {WINDOWS.map((w) => (
          <button key={w.key} className={'tab' + (w.key === win ? ' active' : '')} onClick={() => setWin(w.key)}>{w.label}</button>
        ))}
      </nav>
      <main className="content">
        {/* Progress story ABOVE the numbers — the manager-facing summary is the
            headline; the KPIs are the supporting detail. Driven by THIS view's
            time filter (win). */}
        <div style={{ marginBottom: 14 }}>
          <ProgressStory
            dev={dev}
            hostWindow={{ from: windowStart(win).toISOString(), label: WINDOWS.find((w) => w.key === win)?.label || win }}
          />
        </div>

        <section className="kpis">
          <KPICard label="Total cost" value={fmtUSD(t.cost)} color="var(--green)" />
          <KPICard label="AI tokens" value={fmtTokens(t.totalTokens)} color="var(--accent)" />
          <KPICard label="Words typed" value={fmtInt(inp.words)} color="#7FD1AE" />
          <KPICard label="Leverage" value={leverage ? `${fmtInt(leverage)}×` : '—'} sub="AI tokens per word typed" color="var(--accent2)" />
        </section>

        <section className="panels">
          <div className="card">
            <div className="panel-head">
              <p className="panel-title">Cost over time</p>
              <div className="chart-tabs">
                {WINDOWS.map((w) => (
                  <button key={w.key} className={'chart-tab' + (w.key === chartWin ? ' active' : '')} onClick={() => setChartWin(w.key)}>{w.label}</button>
                ))}
              </div>
            </div>
            <p className="panel-sub">{WINDOWS.find((w) => w.key === chartWin)?.label} · bucketed by {chartAgg.gran} · {fmtUSD(chartAgg.totals.cost)} total</p>
            {chartAgg.series.length === 0 ? <div className="empty">No usage in this range.</div> : (
              <ResponsiveContainer width="100%" height={260}>
                <AreaChart data={chartAgg.series} margin={{ top: 6, right: 8, left: 0, bottom: 0 }}>
                  <defs>
                    <linearGradient id="gCostM" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#4E6BFF" stopOpacity={0.55} />
                      <stop offset="100%" stopColor="#4E6BFF" stopOpacity={0.03} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid stroke="rgba(255,255,255,0.07)" vertical={false} />
                  <XAxis
                    dataKey="ts" type="number" scale="time" domain={['dataMin', 'dataMax']}
                    tickFormatter={(v) => bucketLabel(v, chartWin)}
                    tick={{ fill: '#9BA2BC', fontSize: 11 }} tickLine={false} axisLine={{ stroke: 'rgba(255,255,255,0.10)' }} minTickGap={42}
                  />
                  <YAxis tickFormatter={(v) => '$' + (v >= 1 ? v.toFixed(0) : v.toFixed(2))} tick={{ fill: '#9BA2BC', fontSize: 11 }} tickLine={false} axisLine={false} width={52} />
                  <Tooltip content={<CostTooltip />} />
                  <Area type="monotone" dataKey="cost" stroke="#4E6BFF" strokeWidth={1.6} dot={false} fill="url(#gCostM)" />
                </AreaChart>
              </ResponsiveContainer>
            )}
          </div>

          <div className="card">
            <p className="panel-title">Input over time <span style={{ color: '#7FD1AE', fontWeight: 400 }}>· words typed</span></p>
            <p className="panel-sub">{WINDOWS.find((w) => w.key === chartWin)?.label} · bucketed by {chartAgg.gran} · {fmtInt(chartAgg.input.words)} words</p>
            {chartAgg.input.words === 0 ? <div className="empty">No typed input in this range.</div> : (
              <ResponsiveContainer width="100%" height={200}>
                <BarChart data={chartAgg.series} margin={{ top: 6, right: 8, left: 0, bottom: 0 }}>
                  <CartesianGrid stroke="rgba(255,255,255,0.07)" vertical={false} />
                  <XAxis
                    dataKey="ts" type="number" scale="time" domain={['dataMin', 'dataMax']}
                    tickFormatter={(v) => bucketLabel(v, chartWin)}
                    tick={{ fill: '#9BA2BC', fontSize: 11 }} tickLine={false} axisLine={{ stroke: 'rgba(255,255,255,0.10)' }} minTickGap={42}
                  />
                  <YAxis tickFormatter={(v) => fmtInt(v)} tick={{ fill: '#9BA2BC', fontSize: 11 }} tickLine={false} axisLine={false} width={44} />
                  <Tooltip content={({ active, payload }) => {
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
                  <Bar dataKey="words" fill="#7FD1AE" radius={[2, 2, 0, 0]} maxBarSize={22} />
                </BarChart>
              </ResponsiveContainer>
            )}
          </div>

          <div className="card">
            <p className="panel-title">Cost by model <span style={{ color: 'var(--text-dim)', fontWeight: 400, fontSize: 11 }}>· all-time</span></p>
            <p className="panel-sub">Not windowed — only a lifetime model rollup syncs for other members.</p>
            {models.length === 0 ? <div className="empty">No usage yet.</div> : (
              <>
                <ResponsiveContainer width="100%" height={190}>
                  <PieChart>
                    <Pie data={models} dataKey="cost" nameKey="name" cx="50%" cy="50%" innerRadius={52} outerRadius={82} paddingAngle={2} stroke="none">
                      {models.map((m, i) => <Cell key={m.name} fill={MODEL_COLORS[i % MODEL_COLORS.length]} />)}
                    </Pie>
                    <Tooltip formatter={(v, n) => [fmtUSD(v), n]} contentStyle={{ background: '#13151F', border: '1px solid rgba(255,255,255,0.10)', borderRadius: 10 }} />
                  </PieChart>
                </ResponsiveContainer>
                <div className="legend">
                  {models.map((m, i) => (
                    <div className="legend-row" key={m.name}>
                      <span className="dot" style={{ background: MODEL_COLORS[i % MODEL_COLORS.length] }} />
                      <span className="lg-name">{m.name}</span>
                      <span className="lg-val">{fmtUSD(m.cost)}</span>
                    </div>
                  ))}
                </div>
              </>
            )}
          </div>
        </section>

        <section className="card">
          <p className="panel-title">Top projects</p>
          <p className="panel-sub">Approximated from synced sessions · {name} keeps the full per-token breakdown local.</p>
          <table>
            <thead><tr><th>Project</th><th className="num">Sessions</th><th className="num">Tokens</th><th className="num">Cost</th></tr></thead>
            <tbody>
              {projects.length === 0 && <tr><td colSpan={4} className="empty">No sessions synced yet.</td></tr>}
              {projects.slice(0, 12).map((p) => (
                <tr key={p.name}>
                  <td className="mono">{p.name}</td>
                  <td className="num">{fmtInt(p.sessions)}</td>
                  <td className="num">{fmtTokens(p.tokens)}</td>
                  <td className="num cost-strong">{fmtUSD(p.cost)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      </main>
    </div>
  );
}

// ---------- Feed window ----------
function FeedWindow({ payload, reload, initialSession }) {
  const sessions = payload?.sessions || [];
  const [selected, setSelected] = useState(initialSession || null);
  // Re-sync whenever navigation hands Feed a (possibly new) session id —
  // replaces the old cross-window 'select-session' IPC channel now that
  // Feed is just one view within the single window, not its own BrowserWindow.
  useEffect(() => { setSelected(initialSession || null); }, [initialSession]);
  const updatedStr = payload?.generatedAt ? new Date(payload.generatedAt).toLocaleTimeString() : '—';
  const who = payload?.developerName || 'Developer';
  return (
    <div className="single-col">
      <WinHeader
        title={`${who} — detailed activity feed`}
        subtitle="Every session, newest first: summary, token curve, stages, and build screenshots"
        updatedStr={updatedStr}
        onRefresh={reload}
      />
      <main className="content">
        <Feed
          sessions={sessions}
          selectedId={selected}
          onBack={() => setSelected(null)}
          onSelect={(id) => setSelected(id)}
          aiAvailable={!!payload?.aiAvailable}
          screenPermission={payload?.screenPermission}
        />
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

// Real team data, over the backend — replaces the WebSocket hub above for
// the actual Team tab. Polls the same way every other window here does
// (REFRESH_MS); `syncTeamSnapshot` itself no-ops to `{skipped: ...}` when
// sync's off, not enrolled, or (server-checked) the account isn't an admin.
function useTeamSnapshot() {
  const [team, setTeam] = useState({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  useEffect(() => {
    let cancelled = false;
    const poll = async () => {
      try {
        const snap = await window.tokenAPI.syncTeamSnapshot();
        if (cancelled) return;
        if (snap && snap.team) {
          setTeam(snap.team);
          setError(null);
        } else {
          setError((snap && (snap.error || snap.skipped)) || 'No team data yet');
        }
      } catch (e) {
        if (!cancelled) setError(String(e.message || e));
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    poll();
    const id = setInterval(poll, REFRESH_MS);
    return () => { cancelled = true; clearInterval(id); };
  }, []);

  return { team, loading, error };
}

// `DevCard` grew up around the local hub's shape (`updatedAt`, per-window
// `sessions`, string-array `live.trail`). The real `DevSnapshot` the backend
// sends is close but not identical — map the couple of fields that differ
// rather than reshape DevCard, so both sources can still feed it.
const EMPTY_WIN = { cost: 0, tokens: 0, requests: 0, words: 0, prompts: 0 };

// Members who never set a display name sync their email AS the name — split
// that into a readable name (big) + the email (small): "rajeesh.kr@…" →
// "Rajeesh Kr". A real name from the roster is used as-is.
const looksLikeEmail = (s) => /\S+@\S+\.\S+/.test(String(s || ''));
const nameFromEmail = (email) =>
  String(email).split('@')[0].split(/[._-]+/).filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');

function displayIdentity(dev) {
  const email = dev.email || (looksLikeEmail(dev.name) ? dev.name : '');
  const name = dev.name && !looksLikeEmail(dev.name)
    ? dev.name
    : (email ? nameFromEmail(email) : dev.name || '?');
  return { name, email };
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

// The today/yesterday windows are computed on the MEMBER's machine at their
// last sync and frozen until they sync again. If the day rolled over since,
// their synced "today" is actually an older day's numbers — shift them so the
// viewer never sees yesterday's work labeled TODAY (the confusion this fixes:
// a card "updated 10:04 PM" yesterday showing $160 under TODAY at 1 AM).
function toDevCardShape(dev) {
  const shaped = { ...dev, updatedAt: dev.lastActivity };
  const last = dev.lastActivity ? new Date(dev.lastActivity) : null;
  // Status is stamped server-side at the member's LAST sync and freezes there
  // — recompute from lastActivity so a laptop that slept at 10 PM yesterday
  // doesn't show a green "online" dot (same thresholds as the backend:
  // 10 min active, 2 h idle).
  const ageMs = last ? Date.now() - last.getTime() : Infinity;
  shaped.status = ageMs <= 10 * 60e3 ? 'active' : ageMs <= 2 * 3600e3 ? 'idle' : 'away';
  if (last && dev.windows) {
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);
    if (last < startOfToday) {
      const startOfYesterday = new Date(startOfToday);
      startOfYesterday.setDate(startOfYesterday.getDate() - 1);
      shaped.windows = {
        ...dev.windows,
        today: { ...EMPTY_WIN },
        yesterday: last >= startOfYesterday ? dev.windows.today : { ...EMPTY_WIN },
      };
    }
  }
  return shaped;
}

const devClock = (iso) => iso ? new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';

// "Updated" label that stays honest across midnight: time alone only when it
// actually happened today, else "yesterday 10:04 PM" / "Jul 14, 10:04 PM".
const devWhen = (iso) => {
  if (!iso) return '';
  const d = new Date(iso);
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);
  if (d >= startOfToday) return time;
  const startOfYesterday = new Date(startOfToday);
  startOfYesterday.setDate(startOfYesterday.getDate() - 1);
  if (d >= startOfYesterday) return `yesterday ${time}`;
  return `${d.toLocaleDateString([], { month: 'short', day: 'numeric' })}, ${time}`;
};

/** Local calendar-day key, e.g. "2026-07-15" — buckets trail points per day. */
const dayKeyOf = (d) => new Date(d).toLocaleDateString('en-CA');

// Uniform summary card: header, narrative (clamped), live meta, input row,
// activity chart (fixed slot — placeholder until enough trail accumulates),
// window tiles. Everything variable-height (live crumbs, session list,
// screenshot) lives in the click-through MemberDetail overlay instead, so
// every card in the grid is the same size.
function DevCard({ dev, liveText, onSelect }) {
  // A stale live sitting (member's app stopped syncing mid-session) must not
  // read as "working on X" with a blinking cursor a day later.
  const live = dev.status === 'away' ? null : dev.live;
  const target = (liveText != null && liveText !== '' ? liveText : live?.text)
    || (dev.status === 'active' ? 'Working…' : 'No active session right now.');
  const { shown, editing } = useTypedText(target);

  // Per-day graph: the synced trail carries up to 7 days of hourly points, so
  // the card offers a day picker (defaults to today) scoping the chart.
  const todayKey = dayKeyOf(new Date());
  const [day, setDay] = useState(todayKey);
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
      title={onSelect ? 'Click for sessions, projects, and activity' : undefined}
    >
      <div className="dev-head">
        <DevAvatar dev={dev} />
        <div className="dev-id">
          <div className="dev-name">
            {displayIdentity(dev).name}
            {displayIdentity(dev).email && <span className="dev-mail">{displayIdentity(dev).email}</span>}
          </div>
          <div className="dev-sub">
            {dev.status === 'active' && live ? <>working in <b>{live.project}</b></>
              : dev.status === 'idle' ? 'recently active' : 'away'}
            {dev.updatedAt ? <> · updated {devWhen(dev.updatedAt)}</> : null}
          </div>
        </div>
        <span className={'dev-dot ' + dev.status} title={dev.status} />
      </div>

      <div className="dev-now">
        {shown}
        {(editing || dev.status === 'active') && <span className="sp-cursor" />}
      </div>

      <div className="dev-livemeta">
        {live
          ? <>session {fmtDuration(live.startTs, live.endTs) || '—'} · {fmtTokens(live.tokens)} tok · {fmtUSD(live.cost)}</>
          : ' ' /* keep the row so every card lines up */}
      </div>
      <div className="dev-inputrow">
        <span>✍ <b>{fmtInt(W.today?.words || 0)}</b> words typed today</span>
        <span><b>{fmtInt(W.today?.prompts || 0)}</b> prompts</span>
      </div>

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
          <ResponsiveContainer width="100%" height={84}>
            <AreaChart data={chart} margin={{ top: 4, right: 4, left: 4, bottom: 0 }}>
              <XAxis
                dataKey="ts" type="number" scale="time" domain={['dataMin', 'dataMax']}
                tickFormatter={(v) => devClock(v)}
                tick={{ fill: '#5E657E', fontSize: 9 }} tickLine={false} axisLine={false} minTickGap={70} height={14}
              />
              <YAxis hide domain={[0, 'dataMax']} />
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
              <Area
                type="monotone" dataKey="tok" stroke="#7FD1AE" strokeWidth={1.5}
                // Sparse days: draw visible dots so one or two buckets read as
                // activity rather than an invisible speck.
                dot={chart.length <= 4 ? { r: 2.5, fill: '#7FD1AE', strokeWidth: 0 } : false}
                fill="#7FD1AE22"
              />
            </AreaChart>
          </ResponsiveContainer>
        )}
      </div>

      <div className="dev-tiles">
        {tiles.map(([k, w]) => (
          <div className="dev-tile" key={k}>
            <div className="dt-v">{fmtUSD(w?.cost || 0)}</div>
            <div className="dt-t">{fmtTokens(w?.tokens || 0)} tok</div>
            <div className="dt-w">✍ {fmtInt(w?.words || 0)}</div>
            <div className="dt-k">{k}</div>
          </div>
        ))}
      </div>
    </div>
  );
}

// Overview-only — the web's actual MemberDetailContent.tsx layout (header +
// Analytics button, status badges, working on, summary, activity sparkline,
// check-ins, collapsible usage detail; Tasks intentionally skipped), mapped
// onto Ropeteam's synced fields. Used exclusively by OverviewWindow's
// leaf/personal-snapshot cards — landing there already *is* the destination,
// so there's no backdrop and no close button.
//
// Deliberately NOT shared with the Team tab's MemberDetail overlay: that one
// keeps its own original, pre-existing layout (see MemberDetailContent below)
// rather than being pulled into this web-parity rework — the two surfaces are
// allowed to look different, they're not both standing in for the web's page.
function OverviewMemberContent({ dev, goto }) {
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
  const shotSrc = dev.lastShot ? (dev.lastShot.dataUrl || (dev.lastShot.path ? 'file://' + dev.lastShot.path : '')) : '';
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
                onClick={() => goto('dashboard', dev.id)}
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
            <span className="chip" style={{ background: 'rgba(255,107,107,0.12)', borderColor: 'rgba(255,107,107,0.35)', color: 'var(--coral)' }}>
              needs a belay{belay.reason ? ` — ${belay.reason}` : ''}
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

      {/* Progress story — Overview's personal-snapshot/leaf placement only
          (this component isn't used by the Team tab's modal anymore; see
          MemberDetailContent below for that). Owns its own timeframe filter
          here (this view has no time control of its own). */}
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
                <Area type="monotone" dataKey="value" stroke="#4E6BFF" strokeWidth={1.5} fill="#4E6BFF22" dot={false} isAnimationActive={false} />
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
                <div style={{ fontSize: 13, fontWeight: 600, marginTop: 2 }}>{fmtUSD(w?.cost || 0)}</div>
                <div style={{ fontSize: 11, color: 'var(--text-faint)', marginTop: 1 }}>{fmtTokens(w?.tokens || 0)} tok · {fmtInt(w?.prompts || 0)} prompts</div>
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
              <span className="ds-cost">{fmtUSD(s.costUsd ?? s.cost ?? 0)}</span>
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

// Team tab's own original content — what they worked on (projects + the
// Tier-1 session summaries the snapshot carries), live progress crumbs,
// recent check-ins, and the latest build screenshot. Intentionally NOT the
// web-parity layout above (OverviewMemberContent) — this is Ropeteam's own
// pre-existing design for the Team tab's click-through drawer, unrelated to
// the Overview-vs-web comparison, so it keeps its own shape.
function MemberDetailContent({ dev, onClose }) {
  const sessions = dev.sessions || [];
  const projects = [...new Set(sessions.map((s) => s.project).filter(Boolean))];
  const checkins = (dev.checkins || []).slice(0, 8);
  const shotSrc = dev.lastShot ? (dev.lastShot.dataUrl || (dev.lastShot.path ? 'file://' + dev.lastShot.path : '')) : '';
  const when = (iso) => (iso ? new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '');
  const CHECKIN_LABEL = { doing: 'Working on', blocker: 'Blocker', win: 'Win', note: 'Done' };

  return (
    <>
      <header className="md-head">
        <DevAvatar dev={dev} />
        <div className="dev-id">
          <div className="dev-name">
            {displayIdentity(dev).name}
            {displayIdentity(dev).email && <span className="dev-mail">{displayIdentity(dev).email}</span>}
          </div>
          <div className="dev-sub">
            {dev.status}{dev.updatedAt ? <> · updated {devWhen(dev.updatedAt)}</> : null}
          </div>
        </div>
        {onClose && <button className="md-x" aria-label="Close" onClick={onClose}>✕</button>}
      </header>

      <div className="md-body">
        {dev.live && (
            <section className="md-sec">
              <div className="md-sec-title">Right now</div>
              <p className="md-live-text">{dev.live.text} <span className="ds-proj">({dev.live.project})</span></p>
              {dev.live.trail?.length > 0 && (
                <div className="sp-trail" style={{ margin: '6px 0 0' }}>
                  {dev.live.trail.map((t) => (
                    <div className="sp-crumb" key={t.at}>
                      <span className="sp-crumb-time">{devClock(t.at)}</span>
                      <span className="sp-crumb-text">{t.text}</span>
                    </div>
                  ))}
                </div>
              )}
            </section>
          )}

          {projects.length > 0 && (
            <section className="md-sec">
              <div className="md-sec-title">Projects</div>
              <div className="md-projects">
                {projects.map((p) => <span className="md-project-pill" key={p}>{p}</span>)}
              </div>
            </section>
          )}

          <section className="md-sec">
            <div className="md-sec-title">Recent sessions</div>
            {sessions.length === 0 ? (
              <div className="empty" style={{ padding: '14px 0' }}>No session summaries synced yet.</div>
            ) : (
              sessions.map((s) => (
                <div className="ds-row" key={s.sessionId || s.title}>
                  <span className="ds-title" title={s.description || s.title}>{s.title || 'Session'}</span>
                  {s.source === 'cowork' && <span className="chip chip-cowork">Cowork</span>}
                  <span className="ds-proj">{s.project}</span>
                  <span className="md-when">{when(s.startedAt)}</span>
                  <span className="ds-cost">{fmtUSD(s.costUsd ?? s.cost ?? 0)}</span>
                </div>
              ))
            )}
          </section>

          {checkins.length > 0 && (
            <section className="md-sec">
              <div className="md-sec-title">Recent check-ins</div>
              {checkins.map((c, i) => (
                <div className="md-checkin" key={c.ts + i}>
                  <span className={'md-checkin-type ' + c.type}>{CHECKIN_LABEL[c.type] || c.type}</span>
                  <span className="md-checkin-text">{c.text}</span>
                  <span className="md-when">{when(c.ts)}</span>
                </div>
              ))}
            </section>
          )}

          {shotSrc && (
            <section className="md-sec">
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

// Click-through drill-down for one member — Team tab's backdrop overlay
// around MemberDetailContent.
function MemberDetail({ dev, onClose }) {
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="member-detail-backdrop" onClick={onClose}>
      <div className="member-detail" role="dialog" aria-label={`${dev.name} — activity`} onClick={(e) => e.stopPropagation()}>
        <MemberDetailContent dev={dev} onClose={onClose} />
      </div>
    </div>
  );
}

const TEAM_STATUS_FILTERS = [
  { key: 'all', label: 'All' },
  { key: 'active', label: 'Active' },
  { key: 'idle', label: 'Idle' },
  { key: 'away', label: 'Away' },
];

const TEAM_SORTS = [
  { key: 'spend', label: 'Spend today (high→low)' },
  { key: 'name', label: 'Name (A→Z)' },
  { key: 'recent', label: 'Recently active' },
];

function sortDevs(devs, sortKey) {
  const byStatus = (a, b) => (a.status === 'active' ? 0 : 1) - (b.status === 'active' ? 0 : 1);
  if (sortKey === 'name') return [...devs].sort((a, b) => (a.name || '').localeCompare(b.name || ''));
  if (sortKey === 'recent') {
    return [...devs].sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
  }
  return [...devs].sort((a, b) => byStatus(a, b) || (b.windows?.today?.cost || 0) - (a.windows?.today?.cost || 0));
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

// ---------- "Needs a belay" — mirrors team-management-ui's ropeteamDerive.ts
// (the web platform's actual Overview logic), so this app and the web agree
// on who's stuck. Two independent signals, either is enough:
// `signals.divergenceFlag` (computed client-side, uploaded on this app's own
// sync cadence) or a `blocker` check-in FROM THE MOST RECENT CHECK-IN SESSION.
// Both are already part of the synced DevSnapshot — no backend change needed.
//
// Scoped to the latest session, not the whole check-in history: every call
// re-asks "Blockers?" fresh, so a later check-in that reports none IS the
// resolution — there's no separate "resolved" event. An earlier version of
// this (still what ropeteam/web/src/utils/derive.ts has) scanned all of
// history for any blocker-typed entry ever filed, which made a resolved
// blocker read as permanently stuck since the original log entry never gets
// removed. `checkins` syncs newest-first (see mergeCheckins in
// ropeteam.service.ts), so `checkins[0]` is the latest.
const LATEST_SESSION_WINDOW_MS = 5 * 60_000;
function inLatestSession(dev, ts) {
  const latest = (dev.checkins || [])[0];
  if (!latest) return false;
  return Math.abs(new Date(ts).getTime() - new Date(latest.ts).getTime()) <= LATEST_SESSION_WINDOW_MS;
}
function belayStatus(dev) {
  const blocker = (dev.checkins || []).find((c) => c.type === 'blocker' && inLatestSession(dev, c.ts));
  if (!dev.signals?.divergenceFlag && !blocker) return { blocked: false };
  return { blocked: true, reason: blocker?.text || 'stuck flag raised', blocker };
}

// `signals.closureRate` is a 0-1 fraction; every view converts to a 0-100
// percentage in exactly one place. A member with no signals yet reads as 0,
// not a guess.
function closurePct(dev) {
  return Math.round((dev.signals?.closureRate ?? 0) * 100);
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
function OverviewWindow({ goto, scopeId, isAdmin }) {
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

  // Subtree size + how many need a belay, for a Direct Reports row — web's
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

  return (
    <div className="single-col">
      <WinHeader
        title={scopeDev ? `Overview · ${scopeDev.displayName}` : 'Overview'}
        subtitle={scopeDev ? (isLeaf ? 'Manager view · individual' : "Manager view · this person's team") : 'Manager view · team at a glance'}
        updatedStr={loading ? 'loading…' : error ? 'error' : 'synced'}
      />
      {/* Explicit base size: unlike the rest of this app, nothing here sets a
          default font-size globally (html/body/#root/.content all skip it),
          so raw text falls back to the browser default (16px) unless every
          element sets its own size. One base here matches the 13px this app
          uses everywhere else; more specific rules below (pills, labels,
          the stat numbers) still override it as needed. */}
      <main className="content" ref={contentRef} style={{ fontSize: 13 }}>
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
                <div className="card" style={{ margin: 0, padding: '10px 14px', borderColor: 'rgba(255,107,107,0.35)', background: 'rgba(255,107,107,0.08)' }}>
                  <p className="set-note" style={{ color: 'var(--coral)' }}>Need a belay</p>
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
                  <div style={{ color: 'var(--coral)', marginTop: 2 }}>coral — needs a belay (high effort, low closure)</div>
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
                      background: 'linear-gradient(135deg, rgba(78,107,255,0.28), rgba(255,255,255,0.06))', border: '1px solid rgba(78,107,255,0.35)', color: 'var(--accent)',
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
                      background: hovered.blocked ? 'rgba(255,107,107,0.12)' : 'rgba(127,209,174,0.12)',
                      color: hovered.blocked ? 'var(--coral)' : 'var(--green)',
                    }}
                  >
                    {hovered.blocked ? `Needs a belay — ${hovered.reason}` : 'On track'}
                  </div>
                  {/* Straight into this person's analytics — mirrors the web's
                      hover-card button, which navigates to /analytics/:id. */}
                  <button
                    type="button"
                    className="refresh-btn"
                    style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6, width: '100%', marginTop: 8 }}
                    onClick={() => goto('dashboard', hovered.id)}
                  >
                    <BarChart3 size={13} />
                    Analytics
                  </button>
                </div>
              )}

              {/* Needs a belay list */}
              <div style={{ marginTop: 18 }}>
                <p className="panel-title" style={{ color: 'var(--coral)' }}>Needs a belay</p>
                <p className="panel-sub">Reach out privately, never public.</p>
                {belayList.length === 0 ? (
                  <div className="empty">Nobody needs a belay in this view.</div>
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
                            background: 'linear-gradient(135deg, rgba(78,107,255,0.28), rgba(255,255,255,0.06))', border: '1px solid rgba(78,107,255,0.35)', color: 'var(--accent)',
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
                          <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                            {d.displayName}
                            {d.blocked && <span style={{ width: 7, height: 7, borderRadius: '50%', background: 'var(--coral)' }} title="Needs a belay" />}
                          </span>
                          <span style={{ display: 'flex', alignItems: 'center', gap: 8, color: 'var(--text-dim)', fontSize: 12 }}>
                            {sub.count > 0 && (
                              <span>
                                {sub.count} {sub.count === 1 ? 'person' : 'people'}
                                {sub.belay > 0 && <span style={{ color: 'var(--coral)' }}> · {sub.belay} need{sub.belay === 1 ? 's' : ''} a belay</span>}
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
            {!scopeDev && unassigned.length > 0 && (
              <div className="card">
                <p className="panel-title">Unassigned</p>
                <p className="panel-sub">No manager set — nobody's reporting line points here yet.</p>
                {assignError && <p className="onboarding-error" style={{ marginTop: 6 }}>{assignError}</p>}
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 8 }}>
                  {unassigned.map((p) => (
                    <div key={p.id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, border: '1px solid var(--border)', borderRadius: 10, padding: '10px 14px' }}>
                      <span>{p.displayName}</span>
                      {isAdmin ? (
                        <select
                          className="fd-search" style={{ width: 200 }}
                          value="" disabled={assigning === p.id}
                          aria-label={`Set who ${p.displayName} reports to`}
                          onChange={(e) => { if (e.target.value) void assignManager(p.id, e.target.value); }}
                        >
                          <option value="">{assigning === p.id ? 'Saving…' : 'Reports to…'}</option>
                          {devs.filter((c) => c.id !== p.id).map((c) => (
                            <option key={c.id} value={c.id}>{c.displayName}</option>
                          ))}
                        </select>
                      ) : (
                        <span style={{ color: 'var(--text-dim)', fontSize: 12 }}>No manager set</span>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}
              </>
            )}
          </>
        )}
      </main>
    </div>
  );
}

// ---------- Brain window (manager-only) ----------
// The web's Team Brain (Brain.tsx + BrainField.tsx) on this app's own data: the
// same team snapshot Overview and Team already poll, mapped once into the node
// shape BrainView draws. No new IPC, no second endpoint — the derivation reuses
// the very helpers Overview's bars are built from (toDevCardShape, belayStatus,
// checkinStatusOf, teamColorFor), so the two views can never disagree on who's
// stuck or which team someone is on.
function BrainWindow({ goto }) {
  const { team, loading, error } = useTeamSnapshot();
  const teams = useMyTeams();

  // Every team a member belongs to, not just the first — the brain's "same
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
      managerId: d.managerId || null,
      blocked: belay.blocked,
      reason: belay.reason || '',
      work: (d.checkins || [])[0]?.text || '',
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
        title="Brain"
        subtitle="Manager view · the org as one field"
        updatedStr={loading ? 'loading…' : error ? 'error' : 'synced'}
      />
      <main className="content" style={{ fontSize: 13 }}>
        <BrainView
          members={members}
          loading={loading}
          error={error}
          onSelect={(m) => goto('dashboard', m.id)}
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

function TeamWindow({ isManager, mySnapshot, myId }) {
  const teams = useMyTeams();
  // Verdicts still pending — show a loading beat rather than wrongly implying
  // "you only get your own card" and then flipping a moment later.
  if (isManager === null || teams === null) {
    return (
      <div className="single-col">
        <WinHeader title="Team" subtitle="Checking your team access…" updatedStr="connecting…" />
        <main className="content"><div className="empty">Loading your team…</div></main>
      </div>
    );
  }
  // Only managers/admins get the team browser (every managed member's card).
  // A plain member — even one who belongs to teams — has no one to review, so
  // they get their own-card view instead of a one-card "team" listing.
  return isManager
    ? <ManagerTeamView teams={teams} isManager={isManager} myId={myId} />
    : <MyTeamCardView snapshot={mySnapshot} />;
}

function MyTeamCardView({ snapshot }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="single-col">
      <WinHeader title="Team" subtitle="Your snapshot" updatedStr={snapshot ? 'synced' : 'loading…'} />
      <main className="content">
        {!snapshot ? (
          <div className="empty">Loading your snapshot…</div>
        ) : (
          <div className="team-grid">
            <DevCard dev={snapshot} onSelect={() => setOpen(true)} />
          </div>
        )}
      </main>
      {open && snapshot && <MemberDetail dev={snapshot} onClose={() => setOpen(false)} />}
    </div>
  );
}

function ManagerTeamView({ teams, isManager, myId }) {
  const { team, loading, error } = useTeamSnapshot();
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [sortKey, setSortKey] = useState('spend');
  const [selected, setSelected] = useState(null); // member id — drill-down overlay

  // Team switcher — the same teams managed on the web admin. 'all' = whatever
  // the server let this person see (admin: whole org; manager: their managed
  // teams' members + self; plain member: just their own card). Selecting a
  // team narrows within that — a member-role team naturally shows only them.
  const [teamFilter, setTeamFilter] = useState('all');

  // The manager's own card is dropped by default (you manage a team, you don't
  // review yourself in it). Cmd/Ctrl+Shift+M reveals it — a deliberate hidden
  // toggle so a manager can peek at their own numbers without cluttering the
  // default view.
  const [showSelf, setShowSelf] = useState(false);
  useEffect(() => {
    const onKey = (e) => { if (SELF_CARD_HOTKEY(e)) { e.preventDefault(); setShowSelf((v) => !v); } };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const devs = useMemo(() => {
    let all = Object.values(team).map(toDevCardShape);
    if (teamFilter !== 'all') {
      const t = teams.find((x) => x.id === teamFilter);
      if (t) all = all.filter((d) => t.memberIds.includes(d.id));
    }
    if (myId && !showSelf) all = all.filter((d) => d.id !== myId);
    return all;
  }, [team, teamFilter, teams, myId, showSelf]);
  const active = devs.filter((d) => d.status === 'active').length;
  const todayCost = devs.reduce((s, d) => s + (d.windows?.today?.cost || 0), 0);
  const todayTok = devs.reduce((s, d) => s + (d.windows?.today?.tokens || 0), 0);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    let base = devs;
    if (statusFilter !== 'all') base = base.filter((d) => d.status === statusFilter);
    if (q) base = base.filter((d) => (d.name || '').toLowerCase().includes(q));
    return sortDevs(base, sortKey);
  }, [devs, query, statusFilter, sortKey]);

  return (
    <div className="single-col">
      <WinHeader
        title="Team"
        subtitle={(isManager ? 'Manager view · real team data' : 'Your teams · your activity') + (showSelf ? ' · incl. your card' : '')}
        updatedStr={loading ? 'loading…' : error ? 'error' : 'synced'}
      />
      <main className="content">
        <div className="team-band">
          <div className="tb-item"><b>{devs.length}</b> developer{devs.length !== 1 ? 's' : ''}</div>
          <div className="tb-item"><b className="tb-green">{active}</b> active now</div>
          <div className="tb-item"><b>{fmtUSD(todayCost)}</b> team spend today</div>
          <div className="tb-item"><b>{fmtTokens(todayTok)}</b> tokens today</div>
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
              value={sortKey}
              onChange={(e) => setSortKey(e.target.value)}
              aria-label="Sort team by"
            >
              {TEAM_SORTS.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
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
          {shown.map((d) => <DevCard key={d.id} dev={d} onSelect={() => setSelected(d.id)} />)}
        </div>
        {selected && team[selected] && (
          <MemberDetail dev={toDevCardShape(team[selected])} onClose={() => setSelected(null)} />
        )}
      </main>
    </div>
  );
}

// ---------- Settings window ----------
function SettingsWindow({ onLoggedOut, aiAvailable }) {
  return (
    <div className="single-col">
      <WinHeader title="Settings" subtitle="Startup · team sync · AI titling" updatedStr="" />
      <main className="content"><Settings onLoggedOut={onLoggedOut} aiAvailable={aiAvailable} /></main>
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
const NAV_ITEMS = [
  { key: 'activity', label: 'Activity', Icon: ActivityIcon },
  { key: 'dashboard', label: 'Analytics', Icon: BarChart3 },
  { key: 'feed', label: 'Feed', Icon: Rss },
  { key: 'team', label: 'Team', Icon: Users },
  { key: 'overview', label: 'Overview', Icon: LayoutDashboard },
  // The org as a living brain of member nodes — Overview's data, spatial.
  { key: 'brain', label: 'Brain', Icon: BrainIcon },
  { key: 'settings', label: 'Settings', Icon: SettingsIcon },
  { key: 'home', label: 'About', Icon: Info },
];

// The two bars, in the order each audience gets them. Managers/admins get the
// staff surface the web app now shows (Overview, Brain, Team, Analytics) plus
// Settings/About; everyone else keeps the personal surface they have today.
// Overview and Brain appear in neither member list, so nothing manager-only
// can leak onto a plain member's bar.
//
// Managers keep Activity and Feed too: they write code on this machine like
// anyone else, and leaving them off meant that opening Overview stranded them —
// the bar dropped the tab they arrived on and offered no way back.
const MANAGER_NAV = ['overview', 'brain', 'activity', 'feed', 'team', 'dashboard', 'settings', 'home'];
const MEMBER_NAV = ['activity', 'dashboard', 'feed', 'team', 'settings', 'home'];
// Pages only a manager/admin may see at all — the render gates below refuse to
// draw them otherwise, and no bar ever shows them to a plain member.
const MANAGER_PAGES = new Set(['overview', 'brain']);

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
        if (r && !r.error) { verdict = !!r.isManager; adminVerdict = !!r.isAdmin; }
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
  return { isManager, isAdmin };
}

// Top-right icon bar (replaces the old left nav rail). The bar itself is the
// window drag region; the icon buttons opt out so they stay clickable.
function TopNav({ active, onSelect, items }) {
  return (
    <header className="top-bar">
      <div className="top-bar-drag" />
      <nav className="top-nav">
        {items.map(({ key, label, Icon }) => (
          <button
            key={key}
            type="button"
            title={label}
            aria-label={label}
            className={'top-nav-item' + (key === active ? ' active' : '')}
            onClick={() => onSelect(key)}
          >
            <Icon size={17} strokeWidth={1.9} />
            <span className="top-nav-label">{label}</span>
          </button>
        ))}
      </nav>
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
// enrolled with the Manager Agent. null = still checking (blank beat, no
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
  const { payload, err, loading, reload } = useUsage();
  // Everyone gets the Team tab — it's just scoped by what TeamWindow shows
  // them (their own card vs. the whole org), not whether the tab exists.
  // Overview and Brain are different: they're manager-only, hidden entirely
  // otherwise, same as on the web. `isManager === null` (role still loading)
  // falls to the member bar, so there's no flash of a staff tab before the role
  // check resolves.
  const { isManager, isAdmin } = useMyRole();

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
    return [...current, ...keys].map((key) => NAV_ITEMS.find((n) => n.key === key)).filter(Boolean);
  }, [isManager, nav.mode]);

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

  const goto = (mode, arg) => setNav({ mode, arg });

  // Gate: no app until the device is enrolled (see useEnrollment above).
  if (enrolled === null) return <div className="app-shell" />;
  if (enrolled === false) return <Onboarding onEnrolled={markEnrolled} />;

  return (
    <div className="app-shell">
      <TopNav active={nav.mode} onSelect={(mode) => goto(mode)} items={visibleNavItems} />
      <div className="app-content">
        {nav.mode === 'activity' && (
          <ActivityWindow payload={payload} reload={reload} err={err} loading={loading} focusTick={focusTick} />
        )}
        {nav.mode === 'dashboard' && (
          nav.arg
            ? <MemberAnalyticsWindow memberId={nav.arg} goto={goto} />
            : <AnalyticsWindow payload={payload} reload={reload} />
        )}
        {nav.mode === 'feed' && <FeedWindow payload={payload} reload={reload} initialSession={nav.arg} />}
        {nav.mode === 'settings' && <SettingsWindow onLoggedOut={markLoggedOut} aiAvailable={!!payload?.aiAvailable} />}
        {nav.mode === 'home' && <HomeWindow payload={payload} />}
        {nav.mode === 'team' && <TeamWindow isManager={isManager} mySnapshot={payload?.mySnapshot} myId={payload?.memberId} />}
        {nav.mode === 'overview' && isManager && <OverviewWindow goto={goto} scopeId={nav.arg} isAdmin={isAdmin} />}
        {nav.mode === 'brain' && isManager && <BrainWindow goto={goto} />}
      </div>
      {/* Edo — the check-in bot, floating over every view. Members only: see
          showCheckinBot for who it's hidden from and why. */}
      {showCheckinBot(payload?.userEmail) && <EdoBot />}
    </div>
  );
}
