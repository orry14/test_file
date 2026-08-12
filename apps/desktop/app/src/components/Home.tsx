import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ResponsiveContainer, AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip,
  PieChart, Pie, Cell, BarChart, Bar,
} from 'recharts';
import { aggregate, fmtUSD, fmtTokens, fmtInt, fmtDuration } from '../lib/aggregate';
import { useShowCost } from '../lib/cost';
import hero from '../assets/landing/hero.png';
import featAnalytics from '../assets/landing/feat-analytics.png';
import featFeed from '../assets/landing/feat-feed.png';
import featCheckin from '../assets/landing/feat-checkin.png';
import featMenubar from '../assets/landing/feat-menubar.png';
import ropeImg from '../assets/landing/ropeteam.png';
import agentImg from '../assets/landing/agent.png';
import { useAppIcon } from '../lib/brand';

const MODEL_COLORS = ['#adadad', '#8a8a8a', '#676767', '#4f4f4f', '#c9c9c9', '#dcdcdc', '#5b5b5b'];

/* Scroll-reveal wrapper */
function Reveal({ children, className = '', delay = 0, as: Tag = 'div' }: { children?: React.ReactNode; className?: string; delay?: number; as?: any }) {
  const ref = useRef<any>(null);
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) { setShown(true); return; }
    const io = new IntersectionObserver(([e]) => { if (e.isIntersecting) { setShown(true); io.disconnect(); } }, { threshold: 0.12, rootMargin: '0px 0px -8% 0px' });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  return <Tag ref={ref} className={`reveal ${shown ? 'in' : ''} ${className}`} style={{ transitionDelay: `${delay}ms` }}>{children}</Tag>;
}

/* Count-up animated number */
function CountUp({ value, active, format }: { value: number; active?: boolean; format: (n: number) => React.ReactNode }) {
  const [n, setN] = useState(0);
  const started = useRef(false);
  useEffect(() => {
    if (!active || started.current || !value) return;
    started.current = true;
    const dur = 1400, t0 = performance.now();
    const tick = (t: number) => {
      const p = Math.min(1, (t - t0) / dur);
      setN(value * (1 - Math.pow(1 - p, 3)));
      if (p < 1) requestAnimationFrame(tick); else setN(value);
    };
    requestAnimationFrame(tick);
  }, [active, value]);
  return <>{format(n)}</>;
}

/* Auto-rotating value-prop carousel with timer bar */
function Carousel({ slides }: { slides: any[] }) {
  const [i, setI] = useState(0);
  const [paused, setPaused] = useState(false);
  const DUR = 6500;
  useEffect(() => {
    if (paused) return undefined;
    const t = setTimeout(() => setI((x) => (x + 1) % slides.length), DUR);
    return () => clearTimeout(t);
  }, [i, paused, slides.length]);
  const s = slides[i];
  return (
    <div className="cx" onMouseEnter={() => setPaused(true)} onMouseLeave={() => setPaused(false)}>
      <div className="cx-stage">
        {slides.map((sl, idx) => (
          <div key={idx} className={'cx-slide' + (idx === i ? ' active' : '')} aria-hidden={idx !== i}>
            <div className="cx-copy">
              <div className="cx-eyebrow" style={{ color: sl.accent }}>{sl.eyebrow}</div>
              <h2 className="cx-title" dangerouslySetInnerHTML={{ __html: sl.title }} />
              <p className="cx-text">{sl.text}</p>
            </div>
            <div className="cx-media"><span className="cx-glow" /><img src={sl.img} alt="" /></div>
          </div>
        ))}
      </div>
      <div className="cx-dots">
        {slides.map((_, idx) => (
          <button key={idx} className={'cx-dot' + (idx === i ? ' active' : '')} onClick={() => setI(idx)} aria-label={`Slide ${idx + 1}`}>
            {idx === i && !paused
              ? <span key={i} className="cx-fill" style={{ animationDuration: `${DUR}ms` }} />
              : <span className="cx-fill" style={{ width: idx < i ? '100%' : '0%', animation: 'none' }} />}
          </button>
        ))}
      </div>
    </div>
  );
}

function ChartTip({ active, payload, label, unit }: { active?: boolean; payload?: any[]; label?: React.ReactNode; unit?: string }) {
  if (!active || !payload || !payload.length) return null;
  return (
    <div className="tooltip">
      <div className="tt-b">{label}</div>
      {payload.map((p) => <div className="tt-row" key={p.name}>{p.name}: {unit === 'usd' ? fmtUSD(p.value) : unit === 'tok' ? fmtTokens(p.value) : p.value}</div>)}
    </div>
  );
}

export default function Home({ records = [], sessions = [], inputs = [] }: { records?: any[]; sessions?: any[]; inputs?: any[] }) {
  const appIcon = useAppIcon();
  const showCost = useShowCost();
  const dataReady = records.length > 0;
  const agg = useMemo(() => aggregate(records, 'all', undefined, inputs), [records, inputs]);
  const t = agg.totals;
  const inp = agg.input;
  const projectCount = useMemo(() => new Set(records.map((r) => r.project)).size, [records]);

  const recent = useMemo(() => {
    const items: any[] = [];
    for (const s of sessions) {
      for (const si of s.sittings || []) items.push({ ...si, project: s.projectName || s.project, sessionId: s.id });
    }
    items.sort((a, b) => (b.startTs || '').localeCompare(a.startTs || ''));
    return items.slice(0, 8);
  }, [sessions]);

  // Ranked by whatever is on screen — a "top projects" chart sorted by a figure
  // it isn't drawing puts the wrong six bars up.
  const topProjects = useMemo(() => {
    const rank = showCost ? (p: any) => p.cost : (p: any) => p.totalTokens;
    return [...agg.projects]
      .sort((a, b) => rank(b) - rank(a))
      .slice(0, 6)
      .map((p) => ({ name: p.name, cost: Number(p.cost.toFixed(2)), tokens: p.totalTokens }));
  }, [agg, showCost]);

  const slides = [
    { eyebrow: 'PRICED & CHARTED', accent: 'var(--text-dim)', img: featAnalytics,
      title: 'Every token, <em>accounted for</em>.',
      text: 'Cost and tokens by model at real Anthropic pricing — cache math included, deduplicated at the source, across any window from today to all-time.' },
    { eyebrow: 'WORK AS NARRATIVE', accent: 'var(--text-dim)', img: featFeed,
      title: 'Your work, <em>told as a story</em>.',
      text: 'Sessions cluster into projects and sittings. Open one and it becomes a narrative timeline — an LLM-written account grounded in the files you touched and the commands you ran.' },
    { eyebrow: 'THE MANAGER AGENT', accent: 'var(--text-dim)', img: agentImg,
      title: 'The whole team, <em>in one context</em>.',
      text: 'Consented summaries flow to a cloud agent with a million-token window that sees every teammate at once — briefing, connecting people around blockers, surfacing the anchors worth following.' },
    { eyebrow: 'ALWAYS ON', accent: 'var(--text-dim)', img: featMenubar,
      title: 'Always on, <em>never in the way</em>.',
      text: "Today's spend rides in the menu bar. It starts at login, keeps tracking when every window is closed, and never phones home — all parsed locally from files Claude Code already writes." },
  ];

  return (
    <div className="home2">
      <span className="amb amb-a" /><span className="amb amb-b" /><span className="amb amb-c" />

      {/* TOP HERO — rope team banner */}
      <header className="top-hero">
        <img className="th-appicon" src={appIcon} alt="Ropeteam app icon" />
        <img src={ropeImg} alt="An alpine rope team at dawn" />
        <div className="th-scrim" />
        <div className="th-copy">
          <div className="th-badge"><img className="th-mark" src={appIcon} alt="" />Ropeteam</div>
          <h1>See what your AI is <em>really</em> doing.</h1>
          <p>Every Claude Code session leaves a token trail. Ropeteam turns that invisible current into a story you can read — and a rope your whole team can climb.</p>
          <div className="th-cta">
            <button className="hh-btn primary" onClick={() => window.tokenAPI.openWindow('dashboard')}>Open my usage</button>
            <button className="hh-btn" onClick={() => window.tokenAPI.openWindow('feed')}>Browse the Feed</button>
          </div>
        </div>
      </header>

      {/* VALUE-PROP CAROUSEL */}
      <Carousel slides={slides} />

      {/* LIVE STAT BAND */}
      <Reveal className="stat-band">
        {[
          showCost
            ? { v: t.cost, f: fmtUSD as (n: number) => string, k: 'tracked all-time', c: 'var(--green)' }
            : { v: t.requests, f: (n) => fmtInt(Math.round(n)), k: 'AI requests', c: 'var(--green)' },
          { v: inp.words, f: (n) => fmtInt(Math.round(n)), k: 'words you typed', c: 'var(--text-dim)' },
          { v: t.totalTokens, f: fmtTokens, k: 'AI tokens out', c: 'var(--accent)' },
          { v: inp.prompts, f: (n) => fmtInt(Math.round(n)), k: 'prompts sent', c: 'var(--accent2)' },
          { v: sessions.length, f: (n) => fmtInt(Math.round(n)), k: 'sessions', c: 'var(--cyan)' },
          { v: projectCount, f: (n) => fmtInt(Math.round(n)), k: 'projects', c: 'var(--text-faint)' },
        ].map((s) => (
          <div className="stat" key={s.k}>
            <div className="stat-v" style={{ color: s.c }}><CountUp value={s.v} active={dataReady} format={s.f} /></div>
            <div className="stat-k">{s.k}</div>
          </div>
        ))}
      </Reveal>

      {/* PRODUCT DEMO — the live module + detailed feed, verbatim from a real session */}
      <Reveal as="section" className="section">
        <div className="sec-head">
          <div className="eyebrow" style={{ color: 'var(--text-dim)' }}>SEE IT WORK</div>
          <h2>Live narration &amp; the detailed feed</h2>
          <p className="sec-sub">Captured verbatim from a real session — the app narrating its own development.</p>
        </div>
        <div className="demo-grid">
          <div className="demo-col">
            <div className="demo-label">The live module — narrates as you work, breadcrumbs mark each phase</div>
            <div className="sp-live-bubble demo-live">
              <div className="sp-live-head">
                <span className="si-live"><span className="si-live-dot" />LIVE</span>
                <span className="sp-live-proj" style={{ cursor: 'default' }}>token-traker</span>
              </div>
              <div className="sp-trail">
                {[
                  ['09:45 AM', 'Abhi is fixing the feed window filtering in the token tracker dashboard, where tabs aren’t currently controlling what content displays…'],
                  ['09:55 AM', 'Abhi is debugging the dashboard’s feed window — refactoring Feed.jsx, aggregate.js, and related components to fix tab filtering…'],
                  ['10:07 AM', 'Abhi is building a token tracker dashboard and just fixed the feed window’s tab filtering across App.jsx, aggregate.js, and…'],
                ].map(([at, text]) => (
                  <div className="sp-crumb" key={at}>
                    <span className="sp-crumb-time">{at}</span>
                    <span className="sp-crumb-text">{text}</span>
                  </div>
                ))}
              </div>
              <div className="sp-live-text" style={{ height: 'auto', minHeight: 0 }}>
                Abhi is debugging a token tracker dashboard, focusing on the feed window's filtering and display
                logic across App.jsx, Feed.jsx, and related files. He's added screenshot capture functionality with
                permission popups and implemented collapsible feed entries — now verifying capture works end-to-end.
                <span className="sp-cursor" />
              </div>
              <div className="sp-step-meta">started 09:43 AM · 24m · 24.5M tok{showCost ? ' · $35.08' : ''}</div>
            </div>
          </div>

          <div className="demo-col">
            <div className="demo-label">The detailed feed — summary, token curve with explainable spikes, stages newest-first</div>
            <div className="feed-card demo-feed">
              <div className="fc-head" style={{ cursor: 'default' }}>
                <div className="fc-title-wrap">
                  <div className="fc-title">Claude token audit dashboard</div>
                  <div className="fc-meta">
                    <span className="chip">token traker</span>
                    <span className="mchip"><span className="dot" style={{ background: '#dcdcdc' }} />Fable 5</span>
                    <span className="fc-time">just now</span>
                  </div>
                </div>
                <div className="fc-stats">
                  <div className="fc-cost">{showCost ? '$403.24' : '336.3M tok'}</div>
                  <div className="fc-sub">{showCost ? '336.3M · ' : ''}721 req · over 3d 21h</div>
                </div>
              </div>
              <p className="fc-desc" style={{ fontSize: 12 }}>
                Abhi is debugging the feed window, where tab filtering isn't working. He's modified Feed.jsx and
                App.jsx while implementing aggregate timeline logic and granularity controls, then rebuilt to verify.
              </p>
              <div className="demo-spark">
                {[8, 14, 6, 4, 3, 5, 4, 6, 30, 88, 34, 12, 18, 46, 22].map((h, i) => (
                  <span key={i} style={{ height: h + '%' }} title={i === 9 ? '07:08 PM · 21.4M tok — “recreate this page as a flow-motion site…”' : ''} className={i === 9 ? 'peak' : ''} />
                ))}
              </div>
              <div className="fd-stage-group" style={{ marginTop: 8 }}>
                <div className="fd-stage-head">Jul 7 09:43–10:07 AM · 24m · 24.5M tok{showCost ? ' · $35.08' : ''}</div>
                <div className="fd-step">
                  <div className="fd-step-when">10:03 AM</div>
                  <div className="fd-step-body">
                    <div className="fd-step-label">also on the feed add a minus top left of every entry that will collapse it…</div>
                    <div className="tl-meta">✎ Feed.jsx · 5 calls · 3.4M tok{showCost ? ' · $3.71' : ''}</div>
                  </div>
                </div>
                <div className="fd-step">
                  <div className="fd-step-when">09:43 AM</div>
                  <div className="fd-step-body">
                    <div className="fd-step-label">Okay, first I need you to fix the feed window. The tabs on top are not impacting…</div>
                    <div className="tl-meta">✎ App.jsx, aggregate.js +2 · 18 tool calls · 15.2M tok{showCost ? ' · $24.57' : ''}</div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </Reveal>

      {/* USAGE AT A GLANCE — real charts */}
      <Reveal as="section" className="section">
        <div className="sec-head">
          <div className="eyebrow">Live from your machine</div>
          <h2>Your usage at a glance</h2>
          <p className="sec-sub">Human input <b style={{ color: 'var(--text-dim)' }}>in</b>, AI output <b style={{ color: 'var(--accent)' }}>out</b> — parsed locally from <span className="mono">~/.claude/projects</span>, deduplicated, priced, updated every 30 seconds.</p>
        </div>
        <div className="glance-grid">
          <div className="glass big">
            <div className="glass-title">{showCost ? 'Spend' : 'Tokens'} over time <span>· all-time, monthly</span></div>
            {agg.series.length ? (
              <ResponsiveContainer width="100%" height={230}>
                <AreaChart data={agg.series} margin={{ top: 8, right: 10, left: 0, bottom: 0 }}>
                  <defs><linearGradient id="hg" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="#adadad" stopOpacity={0.5} /><stop offset="100%" stopColor="#adadad" stopOpacity={0.02} /></linearGradient></defs>
                  <CartesianGrid stroke="rgba(255,255,255,0.07)" vertical={false} />
                  <XAxis dataKey="bucket" tick={{ fill: 'var(--text-dim)', fontSize: 11 }} tickLine={false} axisLine={{ stroke: 'rgba(255,255,255,0.10)' }} minTickGap={22} />
                  <YAxis tickFormatter={showCost ? (v) => '$' + (v >= 1 ? v.toFixed(0) : v.toFixed(2)) : (v) => fmtTokens(v)} tick={{ fill: 'var(--text-dim)', fontSize: 11 }} tickLine={false} axisLine={false} width={48} />
                  <Tooltip content={<ChartTip unit={showCost ? 'usd' : 'tok'} />} />
                  <Area type="monotone" dataKey={showCost ? 'cost' : 'tokens'} stroke="#adadad" strokeWidth={2.5} fill="url(#hg)" />
                </AreaChart>
              </ResponsiveContainer>
            ) : <div className="empty">Run Claude Code to populate.</div>}
          </div>

          <div className="glass">
            <div className="glass-title">{showCost ? 'Cost' : 'Tokens'} by model</div>
            {agg.models.length ? (
              <>
                <ResponsiveContainer width="100%" height={150}>
                  <PieChart>
                    <Pie data={agg.models} dataKey={showCost ? 'cost' : 'totalTokens'} nameKey="name" cx="50%" cy="50%" innerRadius={42} outerRadius={64} paddingAngle={2} stroke="none">
                      {agg.models.map((m, i) => <Cell key={m.name} fill={MODEL_COLORS[i % MODEL_COLORS.length]} />)}
                    </Pie>
                    <Tooltip formatter={(v: any, n: any) => [showCost ? fmtUSD(v) : fmtTokens(v), n]} contentStyle={{ background: 'var(--chart-tooltip-bg)', border: '1px solid var(--border)', borderRadius: 10 }} />
                  </PieChart>
                </ResponsiveContainer>
                <div className="mini-legend">
                  {agg.models.slice(0, 4).map((m, i) => (
                    <div key={m.name}><span className="dot" style={{ background: MODEL_COLORS[i % MODEL_COLORS.length] }} />{m.name} <b>{showCost ? fmtUSD(m.cost) : fmtTokens(m.totalTokens)}</b></div>
                  ))}
                </div>
              </>
            ) : <div className="empty">—</div>}
          </div>

          <div className="glass">
            <div className="glass-title">Top projects by {showCost ? 'spend' : 'tokens'}</div>
            {topProjects.length ? (
              <ResponsiveContainer width="100%" height={180}>
                <BarChart data={topProjects} layout="vertical" margin={{ left: 6, right: 14 }}>
                  <XAxis type="number" tickFormatter={showCost ? (v) => '$' + v : (v) => fmtTokens(v)} tick={{ fill: 'var(--text-dim)', fontSize: 10 }} axisLine={false} tickLine={false} />
                  <YAxis type="category" dataKey="name" tick={{ fill: 'var(--text)', fontSize: 11 }} axisLine={false} tickLine={false} width={92} />
                  <Tooltip formatter={(v: any) => (showCost ? fmtUSD(v) : fmtTokens(v))} contentStyle={{ background: 'var(--chart-tooltip-bg)', border: '1px solid var(--border)', borderRadius: 10 }} cursor={{ fill: '#ffffff08' }} />
                  <Bar dataKey={showCost ? 'cost' : 'tokens'} radius={[0, 6, 6, 0]} fill="#adadad" />
                </BarChart>
              </ResponsiveContainer>
            ) : <div className="empty">—</div>}
          </div>
        </div>
      </Reveal>

      {/* RECENT ACTIVITY */}
      {recent.length > 0 && (
        <Reveal as="section" className="section">
          <div className="sec-head">
            <div className="eyebrow">Recent activity</div>
            <h2>What just happened</h2>
          </div>
          <div className="ra-timeline">
            {recent.map((si, idx) => (
              <Reveal key={si.sessionId + si.startTs} delay={idx * 60} className="ra-item">
                <span className="ra-node" />
                <div className="ra-body">
                  <div className="ra-top"><span className="ra-overview">{si.overview || '(work)'}</span><span className="ra-chip">{si.project}</span></div>
                  <div className="ra-meta">{new Date(si.startTs).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })} · {fmtDuration(si.startTs, si.endTs) || '—'} · <b>{fmtTokens(si.tokens)} tok</b>{showCost ? <> · {fmtUSD(si.cost)}</> : null}</div>
                </div>
              </Reveal>
            ))}
          </div>
        </Reveal>
      )}

      {/* FEATURE PANELS (alternating, uncropped images) */}
      {[
        { img: featAnalytics, side: 'left', eyebrow: 'ANALYTICS', title: 'Every token, priced and charted', accent: 'var(--text-dim)',
          text: 'Cost and tokens by model — Opus, Sonnet, Haiku — across today, week, month, quarter, year, or all-time. The cost-over-time chart carries its own range selector, cache writes and reads are priced correctly, and duplicate request entries are collapsed so totals are honest.' },
        { img: featFeed, side: 'right', eyebrow: 'THE STORY VIEW', title: 'Work, reconstructed as a narrative', accent: 'var(--text-dim)',
          text: 'Sessions group into projects and continuous sittings — split automatically by real breaks. Open a session and it becomes a timeline: an LLM-written overview, code-review commentary, and a "where the tokens went" story, every step anchored to the files touched and commands run.' },
        { img: featCheckin, side: 'left', eyebrow: 'CHECK-INS', title: 'The telemetry shows what — you add why', accent: 'var(--text-dim)',
          text: 'Log what you are doing, what is blocking you, and what worked — right from the chat box in the Activity window. Blockers are the signal a manager acts on fastest; wins become routes others can follow.' },
        { img: featMenubar, side: 'right', eyebrow: 'ALWAYS ON', title: 'Lives in your menu bar, out of the way', accent: 'var(--text-dim)',
          text: "Today's spend rides in the menu bar as the tray title. It starts at login, keeps tracking when every window is closed, and never phones home — everything is parsed locally from files Claude Code already writes." },
      ].map((f) => (
        <Reveal as="section" key={f.title} className={'feature ' + f.side}>
          <div className="ft-media"><span className="ft-glow" /><img src={f.img} alt="" /></div>
          <div className="ft-copy">
            <div className="eyebrow" style={{ color: f.accent }}>{f.eyebrow}</div>
            <h2>{f.title}</h2>
            <p>{f.text}</p>
          </div>
        </Reveal>
      ))}

      {/* ROPE TEAM MANIFESTO (text — the image now opens the page) */}
      <Reveal as="section" className="manifesto">
        <div className="eyebrow" style={{ color: 'var(--text-dim)' }}>WHY THIS EXISTS</div>
        <h2>The Rope Team</h2>
        <p>On an alpine rope team, the rope makes the team visible to itself: the strong set anchors the rest can follow, a slip is felt instantly, and nobody falls through the cracks. This app is one climber's harness — and when a team runs it together, the metrics serve the relationships, never the other way round.</p>
        <div className="trust-grid">
          <div className="trust"><b>Your secrets never leave.</b> Anything that looks like a key, token or password is stripped before a session syncs; the conversation itself — code included — is stored encrypted in your org, and nowhere else.</div>
          <div className="trust"><b>Opt-out, per session.</b> Every session has a private toggle: its name, conversation and files stay on this machine, and a copy that already synced is deleted.</div>
          <div className="trust"><b>No leaderboards, ever.</b> Tokens are a cost, not a score — you are compared only to your own past.</div>
          <div className="trust"><b>Honest accounting.</b> The app's own AI calls are metered separately and excluded from your totals.</div>
        </div>
      </Reveal>

      {/* GETTING STARTED */}
      <Reveal as="section" className="section start2">
        <div className="sec-head"><div className="eyebrow">Getting started</div><h2>Three steps in</h2></div>
        <div className="steps2">
          {[
            ['Just use Claude Code', 'The tracker reads its transcripts automatically — nothing to configure, and nothing syncs until you say so.'],
            ['Sign in to Claude Code', 'Readable session names, narrative storytelling and code-review commentary all run on your own Claude — no API key, nothing extra billed.'],
            ['Check in as you work', 'One line in the chat box keeps your future self — and your team — in the story.'],
          ].map(([h, b], i) => (
            <Reveal key={h} delay={i * 90} className="step2">
              <div className="step2-n">{String(i + 1).padStart(2, '0')}</div>
              <div><h4>{h}</h4><p>{b}</p></div>
            </Reveal>
          ))}
        </div>
      </Reveal>

      <footer className="home2-foot">
        <span className="foot-brand"><img className="th-mark" src={appIcon} alt="" />Ropeteam</span>
        {showCost
          ? <span>Costs use Anthropic published pricing · cache write 1.25×/2×, cache read 0.1×</span>
          : <span>Tokens are deduplicated at the source · cache writes and reads counted separately</span>}
      </footer>
    </div>
  );
}
