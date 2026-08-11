import React, { useEffect, useMemo, useState } from 'react';
import {
  ResponsiveContainer, AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip,
} from 'recharts';
import { Lock, LockOpen } from 'lucide-react';
import { windowStart, fmtUSD, fmtTokens, fmtInt, fmtDuration } from '../lib/aggregate';
import { useShowCost } from '../lib/cost';

const MODEL_COLORS = {
  'Opus 4.8': '#adadad', 'Opus 4.7': '#8a8a8a', 'Opus 4.6': '#676767',
  'Sonnet 4.6': '#4f4f4f', 'Haiku 4.5': '#c9c9c9', 'Fable 5': '#dcdcdc',
};
function modelColor(name: string) { return MODEL_COLORS[name] || '#9e9e9e'; }

function relTime(iso?: string) {
  if (!iso) return '';
  const then = new Date(iso).getTime();
  const diff = Date.now() - then;
  const m = Math.floor(diff / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  if (d < 30) return `${d}d ago`;
  return new Date(iso).toLocaleDateString();
}

const fmtClockShort = (iso?: string) => iso ? new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
const fmtDay = (iso?: string) => iso ? new Date(iso).toLocaleDateString([], { month: 'short', day: 'numeric' }) : '';

// Token-consumption line for one session: full-resolution trail bucketed to
// ~48 points across the session, each bucket remembering its dominant step so
// hovering a spike tells you what it was.
function SessionChart({ s }: { s: any }) {
  const data = useMemo(() => {
    const trail = (s.sittings || []).flatMap((si: any) => si.tokenTrail || []);
    if (trail.length < 3) return null;
    trail.sort((a: any, b: any) => (a.t || '').localeCompare(b.t || ''));
    const t0 = new Date(trail[0].t).getTime();
    const t1 = new Date(trail[trail.length - 1].e || trail[trail.length - 1].t).getTime();
    const step = Math.max(60e3, Math.ceil((t1 - t0) / 48));
    const buckets = new Map();
    for (const p of trail) {
      const bt = Math.floor(new Date(p.t).getTime() / step) * step;
      const b = buckets.get(bt) || { ts: bt, tok: 0, cost: 0, top: null };
      b.tok += p.tok; b.cost += p.cost;
      if (!b.top || p.tok > b.top.tok) b.top = p;
      buckets.set(bt, b);
    }
    return [...buckets.values()].sort((a: any, b: any) => a.ts - b.ts);
  }, [s]);
  const showCost = useShowCost();
  if (!data) return null;
  return (
    <div className="fd-chart">
      <ResponsiveContainer width="100%" height={92}>
        <AreaChart data={data} margin={{ top: 4, right: 4, left: 4, bottom: 0 }}>
          <defs>
            <linearGradient id={'g' + s.id.slice(0, 6)} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#adadad" stopOpacity={0.5} />
              <stop offset="100%" stopColor="#adadad" stopOpacity={0.02} />
            </linearGradient>
          </defs>
          <CartesianGrid stroke="rgba(255,255,255,0.06)" vertical={false} />
          <XAxis
            dataKey="ts" type="number" scale="time" domain={['dataMin', 'dataMax']}
            tickFormatter={(v) => new Date(v).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
            tick={{ fill: 'var(--text-faint)', fontSize: 9.5 }} tickLine={false} axisLine={false} minTickGap={60} height={16}
          />
          <YAxis hide domain={[0, 'dataMax']} />
          <Tooltip content={({ active, payload }: any) => {
            if (!active || !payload?.length) return null;
            const p = payload[0].payload;
            return (
              <div className="tooltip" style={{ maxWidth: 280 }}>
                <div className="tt-b">{new Date(p.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} · {fmtTokens(p.tok)} tok{showCost ? ` · ${fmtUSD(p.cost)}` : ''}</div>
                {p.top && <div className="tt-row">“{p.top.label}”</div>}
              </div>
            );
          }} />
          <Area type="monotone" dataKey="tok" stroke="#adadad" strokeWidth={1.6} dot={false} fill={`url(#g${s.id.slice(0, 6)})`} />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

// Per-session privacy. One control, one sentence, both stated on the row itself:
// a member who has to open a settings page to learn what is shared will not
// believe the answer. The wording is deliberately narrow — cost still travels as
// part of the member's own totals, so promising "nothing leaves" would be a lie.
function PrivateToggle({ isPrivate, onToggle }: { isPrivate?: boolean; onToggle: () => void }) {
  return (
    <button
      className={'fd-private' + (isPrivate ? ' on' : '')}
      aria-pressed={isPrivate}
      title={isPrivate
        ? 'Private — click to start sharing this session with your team'
        : 'Make private — keep this session on this machine'}
      onClick={(e) => { e.stopPropagation(); onToggle(); }}
    >{isPrivate ? <Lock size={12} /> : <LockOpen size={12} />}</button>
  );
}

// "asks the server to delete" and not "removes": the client sends the forget list
// on every batch, but server-side deletion isn't built yet. A promise the product
// cannot keep is worse than never having made it.
const PRIVATE_NOTE = 'Private — stays on this machine. Your team sees its cost in your totals, '
  + 'never its name, prompts or files. If it synced before you marked it, the next sync deletes '
  + 'that copy and anything written from it.';

// One session in the detailed feed: newest first — summary on top, then the
// token chart, screenshots, and the stages in DESCENDING order back to the
// session start.
function DetailCard({ s, defaultOpen, onSelect, isPrivate, onSetPrivate }: { s: any; defaultOpen?: boolean; onSelect?: (id: string) => void; isPrivate?: boolean; onSetPrivate?: (id: string, v: boolean) => void }) {
  const [open, setOpen] = useState(defaultOpen);
  const [collapsed, setCollapsed] = useState(false); // − : title + description only
  const showCost = useShowCost();
  const live = (s.sittings || []).some((si: any) => si.live);
  const liveSit = (s.sittings || []).find((si: any) => si.live);
  const overview = s.narrative?.overview || (liveSit && liveSit.liveSummary) || s.description || '';
  const trail = liveSit?.liveTrail || [];
  // Stages: sittings newest-first, steps within each sitting newest-first.
  const stages = useMemo(() =>
    [...(s.sittings || [])]
      .sort((a: any, b: any) => (b.startTs || '').localeCompare(a.startTs || ''))
      .map((si: any) => ({ si, steps: [...(si.steps || [])].reverse() })),
    [s.sittings]);

  return (
    <div className="fd-row">
      <div className="fd-rail">
        <div className="fd-date">{fmtDay(s.lastTs)}</div>
        <div className="fd-times">{fmtClockShort(s.firstTs)}–{fmtClockShort(s.lastTs)}</div>
        {live && <span className="si-live" style={{ marginTop: 6 }}><span className="si-live-dot" />LIVE</span>}
      </div>

      <div className="feed-card fd-card">
        <div className="fc-head" onClick={() => setOpen((o) => !o)}>
          <button
            className="fd-collapse"
            title={collapsed ? 'Expand entry' : 'Collapse to title + description'}
            onClick={(e) => { e.stopPropagation(); setCollapsed((c) => !c); }}
          >{collapsed ? '+' : '−'}</button>
          <PrivateToggle isPrivate={isPrivate} onToggle={() => onSetPrivate?.(s.id, !isPrivate)} />
          <span className={'chev' + (open ? ' open' : '')}>▸</span>
          <div className="fc-title-wrap">
            <div className="fc-title fd-link" onClick={(e) => { e.stopPropagation(); onSelect?.(s.id); }} title="Open full story">{s.title}</div>
            <div className="fc-meta">
              {isPrivate && <span className="chip chip-private">Private</span>}
              {s.source === 'cowork' && <span className="chip chip-cowork">Cowork</span>}
              <span className="chip">{s.projectName || s.project}</span>
              {s.models.map((m: any) => (
                <span className="mchip" key={m.name}><span className="dot" style={{ background: modelColor(m.name) }} />{m.name}</span>
              ))}
              <span className="fc-time">{relTime(s.lastTs)}</span>
            </div>
          </div>
          <div className="fc-stats">
            <div className="fc-cost">{showCost ? fmtUSD(s.cost) : `${fmtTokens(s.tokens)} tok`}</div>
            <div className="fc-sub">
              {showCost ? `${fmtTokens(s.tokens)} · ` : ''}{fmtInt(s.requests)} req
              {s.firstTs && s.lastTs ? ` · over ${fmtDuration(s.firstTs, s.lastTs)}` : ''}
            </div>
            <div className="fc-input">✍ {fmtInt(s.inputWords || 0)} words typed · {fmtInt(s.prompts || 0)} prompts</div>
          </div>
        </div>

        {isPrivate && <p className="fd-private-note">{PRIVATE_NOTE}</p>}

        {overview && <p className="fc-desc fd-overview">{overview}</p>}

        {!collapsed && trail.length > 0 && (
          <div className="sp-trail" style={{ margin: '4px 0 10px' }}>
            {trail.map((t: any) => (
              <div className="sp-crumb" key={t.at}>
                <span className="sp-crumb-time">{fmtClockShort(t.at)}</span>
                <span className="sp-crumb-text">{t.text}</span>
              </div>
            ))}
          </div>
        )}

        {!collapsed && <SessionChart s={s} />}

        {!collapsed && s.visuals?.length > 0 && (
          <div className="fd-shots">
            {s.visuals.slice(-6).map((v: any) => (
              <figure className="fd-shot" key={v.ts} title={v.caption}>
                <img src={'file://' + v.path} alt={v.windowTitle || 'build screenshot'} loading="lazy" />
                <figcaption>{fmtClockShort(v.ts)} · {v.caption}</figcaption>
                <div className="shot-note">Only the app you built is captured — never your full screen. Build screenshots appear in your team's manager view.</div>
              </figure>
            ))}
          </div>
        )}

        {!collapsed && open && (
          <div className="fd-stages">
            {stages.map(({ si, steps }: any) => (
              <div className="fd-stage-group" key={si.startTs}>
                <div className="fd-stage-head">
                  {fmtDay(si.startTs)} {fmtClockShort(si.startTs)}–{fmtClockShort(si.endTs)}
                  {' · '}{fmtDuration(si.startTs, si.endTs) || '—'} · {fmtTokens(si.tokens)} tok{showCost ? ` · ${fmtUSD(si.cost)}` : ''}
                  {si.stepCount > steps.length ? ` · showing last ${steps.length} of ${si.stepCount}` : ''}
                </div>
                {steps.map((st: any, i: number) => (
                  <div className="fd-step" key={st.ts + i}>
                    <div className="fd-step-when">{fmtClockShort(st.ts)}</div>
                    <div className="fd-step-body">
                      <div className="fd-step-label">{st.label}</div>
                      <ActionsLine a={st.actions} />
                      <div className="tl-meta">{st.inputWords ? `✍ ${fmtInt(st.inputWords)} words · ` : ''}{fmtTokens(st.tokens)} tok{showCost ? ` · ${fmtUSD(st.cost)}` : ''} · {fmtInt(st.requests)} req</div>
                    </div>
                  </div>
                ))}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

// The story view: a chronological timeline with LLM narration when available.
// This is what a teammate or manager reads to understand the work.
function SessionStory({ s, aiAvailable, isPrivate, onSetPrivate }: { s: any; aiAvailable?: boolean; isPrivate?: boolean; onSetPrivate?: (id: string, v: boolean) => void }) {
  const [narrative, setNarrative] = useState(s.narrative || null);
  const [narrating, setNarrating] = useState(false);
  const [narrErr, setNarrErr] = useState(null);
  const showCost = useShowCost();

  useEffect(() => {
    setNarrative(s.narrative || null);
    setNarrErr(null);
    if (!s.narrative && aiAvailable) {
      setNarrating(true);
      window.tokenAPI.narrateSession(s.id).then((r) => {
        setNarrating(false);
        if (r && r.narrative) setNarrative(r.narrative);
        else if (r && r.error && r.error !== 'no-api-key') setNarrErr(r.error);
      });
    }
  }, [s.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const chrono = useMemo(
    () => [...s.subtasks].sort((a: any, b: any) => (a.ts || '').localeCompare(b.ts || '')),
    [s.subtasks]
  );

  // Interleave work steps and agent runs into one timeline; work steps keep
  // their chronological index so narrative lines align.
  const nodes = useMemo(() => {
    const out: any[] = chrono.map((st: any, i: number) => ({ type: 'work', ts: st.ts, st, wi: i }));
    for (const run of s.agentRuns || []) out.push({ type: 'agent', ts: run.firstTs, run });
    out.sort((a: any, b: any) => (a.ts || '').localeCompare(b.ts || ''));
    return out;
  }, [chrono, s.agentRuns]);

  const fmtClock = (iso?: string) => iso ? new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';

  return (
    <>
      <div className="card story-head">
        <div className="fc-head" style={{ cursor: 'default' }}>
          <PrivateToggle isPrivate={isPrivate} onToggle={() => onSetPrivate?.(s.id, !isPrivate)} />
          <div className="fc-title-wrap">
            <div className="fc-title" style={{ fontSize: 19 }}>{s.title}</div>
            <div className="fc-meta">
              {isPrivate && <span className="chip chip-private">Private</span>}
              {s.source === 'cowork' && <span className="chip chip-cowork">Cowork</span>}
              <span className="chip">{s.project}</span>
              {s.models.map((m: any) => (
                <span className="mchip" key={m.name}><span className="dot" style={{ background: modelColor(m.name) }} />{m.name}</span>
              ))}
              <span className="fc-time">{fmtClock(s.firstTs)} → {fmtClock(s.lastTs)}</span>
            </div>
          </div>
          <div className="fc-stats">
            <div className="fc-cost">{showCost ? fmtUSD(s.cost) : `${fmtTokens(s.tokens)} tok`}</div>
            <div className="fc-sub">
              {showCost ? `${fmtTokens(s.tokens)} · ` : ''}{fmtInt(s.requests)} req
              {s.firstTs && s.lastTs ? ` · over ${fmtDuration(s.firstTs, s.lastTs)}` : ''}
            </div>
          </div>
        </div>

        {isPrivate && <p className="fd-private-note">{PRIVATE_NOTE}</p>}

        {chrono.length > 1 && (() => {
          // Effort across the session, in order. Tokens are the shape of the
          // work; money only draws the bars when the member asked to see it.
          const val = (x: any) => (showCost ? x.cost : x.tokens) || 0;
          const max = Math.max(...chrono.map(val));
          return (
            <div className="spend-strip" title={showCost ? 'Spend across the session, in order' : 'Tokens across the session, in order'}>
              {chrono.map((st: any, i: number) => (
                <div
                  key={i}
                  className={'ss-bar' + (val(st) === max ? ' peak' : '')}
                  style={{ height: (max > 0 ? Math.max(8, (val(st) / max) * 100) : 8) + '%' }}
                  title={`${showCost ? fmtUSD(st.cost) : `${fmtTokens(st.tokens)} tok`} — ${st.label.slice(0, 80)}`}
                />
              ))}
            </div>
          );
        })()}

        {narrative ? (
          <>
            <div className="story-overview">{narrative.overview}</div>
            {narrative.reviewSummary && (
              <div className="review-note">
                <span className="rn-label">◈ Review notes</span>
                {narrative.reviewSummary}
              </div>
            )}
            {narrative.tokenStory && (
              <div className="token-story">
                <span className="ts-label">Where the tokens went</span>
                {narrative.tokenStory}
              </div>
            )}
          </>
        ) : narrating ? (
          <div className="story-overview dimmed">Writing narrative on your own Claude…</div>
        ) : aiAvailable ? (
          narrErr && <div className="story-overview dimmed">Narrative unavailable ({narrErr}) — showing raw prompts.</div>
        ) : (
          <div className="story-overview dimmed">
            A written narrative appears here once this machine can run Claude.
            Showing raw prompts meanwhile.
          </div>
        )}
      </div>

      <div className="card">
        <p className="panel-title">Timeline &amp; review commentary</p>
        <p className="panel-sub">{nodes.length} events, in order · {narrative ? 'annotated for review' : 'raw prompts'}</p>
        <div className="timeline">
          {nodes.map((n: any, i: number) =>
            n.type === 'work' ? (
              <div className="tl-node" key={'w' + i}>
                <div className="tl-when">{fmtClock(n.ts)}</div>
                <div className="tl-dot" />
                <div className="tl-body">
                  <div className="tl-text">
                    {narrative && narrative.steps && narrative.steps[n.wi]
                      ? narrative.steps[n.wi]
                      : n.st.label}
                  </div>
                  {narrative && narrative.steps && narrative.steps[n.wi] && (
                    <div className="tl-raw" title={n.st.label}>"{n.st.label}"</div>
                  )}
                  <ActionsLine a={n.st.actions} />
                  <div className="tl-meta">
                    {showCost ? `${fmtUSD(n.st.cost)} · ` : ''}{fmtInt(n.st.requests)} req · {fmtTokens(n.st.tokens)} tok
                    {n.st.ts && n.st.lastTs ? ` · ${fmtDuration(n.st.ts, n.st.lastTs)}` : ''}
                  </div>
                </div>
              </div>
            ) : (
              <div className="tl-node" key={'a' + i}>
                <div className="tl-when">{fmtClock(n.ts)}</div>
                <div className="tl-dot agent" />
                <div className="tl-body">
                  <div className="tl-text agent-text">⚙ Delegated: {n.run.title}</div>
                  <div className="tl-meta">
                    {n.run.kind}{showCost ? ` · ${fmtUSD(n.run.cost)}` : ''} · {fmtTokens(n.run.tokens)} tok
                    {n.run.firstTs && n.run.lastTs ? ` · ${fmtDuration(n.run.firstTs, n.run.lastTs)}` : ''}
                  </div>
                </div>
              </div>
            )
          )}
        </div>
      </div>
    </>
  );
}

// Compact "what Claude did" line: files touched, commands, tool-call counts.
function ActionsLine({ a }: { a?: any }) {
  if (!a) return null;
  const totalCalls = Object.values(a.tools || {}).reduce((x: number, y: any) => x + y, 0);
  if (!totalCalls) return null;
  const files = a.files || [];
  const parts: string[] = [];
  if (files.length) parts.push('✎ ' + files.slice(0, 3).join(', ') + (files.length > 3 ? ` +${files.length - 3}` : ''));
  if (a.cmds?.length) parts.push(`⌘ ${a.cmds.length} cmd${a.cmds.length > 1 ? 's' : ''}`);
  if (a.agents?.length) parts.push(`⚙ ${a.agents.length} agent${a.agents.length > 1 ? 's' : ''}`);
  parts.push(`${totalCalls} tool calls`);
  const tip = [
    ...(files.length ? ['Files: ' + files.join(', ')] : []),
    ...(a.cmds?.length ? ['Commands: ' + a.cmds.join(' · ')] : []),
    ...(a.agents?.length ? ['Agents: ' + a.agents.join(' · ')] : []),
    'Tools: ' + Object.entries(a.tools).map(([k, v]) => `${k}×${v}`).join(', '),
  ].join('\n');
  return <div className="tl-actions" title={tip}>{parts.join('  ·  ')}</div>;
}

const FILTERS = [
  { key: 'today', label: 'Today' },
  { key: 'week', label: 'This week' },
  { key: 'month', label: 'This month' },
  { key: 'all', label: 'All time' },
];

export default function Feed({ sessions, selectedId, onBack, onSelect, aiAvailable, screenPermission, privateIds, onSetPrivate }: {
  sessions: any[];
  selectedId?: string | null;
  onBack?: () => void;
  onSelect?: (id: string) => void;
  aiAvailable?: boolean;
  screenPermission?: string | null;
  privateIds?: Set<string> | null;
  onSetPrivate?: (id: string, v: boolean) => void;
}) {
  const isPrivateId = (id: string) => !!privateIds && privateIds.has(id);
  const [win, setWin] = useState('all');
  const [date, setDate] = useState('');   // yyyy-mm-dd → overrides the window
  const [query, setQuery] = useState('');
  const showCost = useShowCost();

  const filtered = useMemo(() => {
    let base = sessions.filter((s) => (s.agentKind || 'main') === 'main' && s.lastTs);
    if (date) {
      // Sessions whose activity intersects the chosen day.
      const d0 = new Date(date + 'T00:00:00').getTime();
      const d1 = d0 + 24 * 3600e3;
      base = base.filter((s) => {
        const a = new Date(s.firstTs || s.lastTs).getTime();
        const b = new Date(s.lastTs).getTime();
        return a < d1 && b >= d0;
      });
    } else {
      const startMs = windowStart(win).getTime();
      base = base.filter((s) => new Date(s.lastTs).getTime() >= startMs);
    }
    const q = query.trim().toLowerCase();
    if (q) {
      // Search names first, then descriptions — nothing deeper is indexed.
      const inTitle: any[] = [];
      const inDesc: any[] = [];
      for (const s of base) {
        if ((s.title || '').toLowerCase().includes(q)) inTitle.push(s);
        else if ((s.description || '').toLowerCase().includes(q)) inDesc.push(s);
      }
      const byRecency = (a: any, b: any) => (b.lastTs || '').localeCompare(a.lastTs || '');
      return [...inTitle.sort(byRecency), ...inDesc.sort(byRecency)];
    }
    return base.sort((a, b) => (b.lastTs || '').localeCompare(a.lastTs || '')); // newest first
  }, [sessions, win, date, query]);

  // Single-session story mode: clicking a title (or the side panel) lands here.
  if (selectedId) {
    const sel = sessions.find((x) => x.id === selectedId);
    if (sel) {
      return (
        <div className="feed">
          <div>
            <button className="feed-back" onClick={onBack}>← All sessions</button>
          </div>
          <SessionStory s={sel} aiAvailable={aiAvailable} isPrivate={isPrivateId(sel.id)} onSetPrivate={onSetPrivate} />
          <div className="card">
            <p className="panel-title">Models used in this session</p>
            <table>
              <thead>
                <tr><th>Model</th><th className="num">Requests</th><th className="num">Tokens</th>{showCost && <th className="num">Cost</th>}</tr>
              </thead>
              <tbody>
                {sel.models.map((m: any) => (
                  <tr key={m.name}>
                    <td><span className="model-pill"><span className="dot" style={{ background: modelColor(m.name) }} />{m.name}</span></td>
                    <td className="num">{fmtInt(m.requests)}</td>
                    <td className="num">{fmtTokens(m.tokens)}</td>
                    {showCost && <td className="num cost-strong">{fmtUSD(m.cost)}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      );
    }
  }

  const totalCost = filtered.reduce((sum, s) => sum + s.cost, 0);
  const totalTokens = filtered.reduce((sum, s) => sum + (s.tokens || 0), 0);

  return (
    <div className="feed">
      <div className="fd-controls">
        <div className="fd-filters">
          {FILTERS.map((f) => (
            <button
              key={f.key}
              className={'tab' + (f.key === win && !date ? ' active' : '')}
              onClick={() => { setWin(f.key); setDate(''); }}
            >{f.label}</button>
          ))}
          <input
            type="date"
            className="fd-date"
            value={date}
            onChange={(e) => setDate(e.target.value)}
            title="Jump to a specific day"
          />
          {date && <button className="fd-clear" onClick={() => setDate('')}>✕</button>}
        </div>
        <input
          type="search"
          className="fd-search"
          placeholder="Search sessions…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>

      {screenPermission === 'denied' && (
        <div className="fd-permnote">
          <div>
            Build screenshots are off — this app needs <b>Screen Recording</b> in System
            Settings → Privacy &amp; Security. <b>macOS will not ask again</b>, and
            reinstalling does not reset it, so it has to be switched on by hand. Tick
            Ropeteam in the list, then quit and reopen the app. <b>If Ropeteam isn’t
            listed at all</b>, use the <b>+</b> button under the list and pick Ropeteam
            from Applications — macOS only lists apps it has already refused once.
          </div>
          <button
            type="button"
            className="fd-permbtn"
            onClick={() => window.tokenAPI.openScreenRecordingSettings?.()}
          >
            Open Screen Recording settings
          </button>
        </div>
      )}

      <div className="feed-summary">
        {fmtInt(filtered.length)} session{filtered.length !== 1 ? 's' : ''} · {showCost ? `${fmtUSD(totalCost)} total` : `${fmtTokens(totalTokens)} tok total`}
        {date ? ` · on ${new Date(date + 'T00:00:00').toLocaleDateString([], { month: 'long', day: 'numeric', year: 'numeric' })}` : ''}
        {query ? ` · matching “${query}”` : ''}
      </div>

      {!filtered.length && <div className="empty">No sessions match.</div>}
      {filtered.map((s, i) => (
        <DetailCard key={s.id} s={s} defaultOpen={i === 0} onSelect={onSelect} isPrivate={isPrivateId(s.id)} onSetPrivate={onSetPrivate} />
      ))}
    </div>
  );
}
