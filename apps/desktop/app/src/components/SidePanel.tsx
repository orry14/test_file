import React, { useEffect, useMemo, useRef, useState } from 'react';
import { fmtUSD, fmtTokens, fmtInt, fmtDuration } from '../lib/aggregate';
import { useShowCost } from '../lib/cost';
import { useAppIcon } from '../lib/brand';

const TYPES = [
  { key: 'ask', label: 'Ask', color: 'var(--text-dim)' },
  { key: 'doing', label: 'Doing', color: 'var(--accent)' },
  { key: 'blocker', label: 'Blocker', color: 'var(--coral)' },
  { key: 'win', label: 'Win', color: 'var(--green)' },
  { key: 'note', label: 'Note', color: 'var(--amber)' },
];
const typeMeta = (k: string) => TYPES.find((t) => t.key === k) || TYPES.find((t) => t.key === 'note') || TYPES[0];

function relTime(iso?: string) {
  if (!iso) return '';
  const m = Math.floor((Date.now() - new Date(iso).getTime()) / 60000);
  if (m < 1) return 'now';
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h`;
  const d = Math.floor(h / 24);
  if (d < 30) return `${d}d`;
  return new Date(iso).toLocaleDateString();
}

function clock(iso?: string) {
  if (!iso) return '';
  return new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

// Compact "what Claude did" line for a step: files, commands, agents, tool calls.
function StepActions({ a }: { a?: any }) {
  if (!a) return null;
  const calls = Object.values(a.tools || {}).reduce((x: number, y: any) => x + y, 0);
  if (!calls) return null;
  const parts: string[] = [];
  if (a.files?.length) parts.push('✎ ' + a.files.slice(0, 3).join(', ') + (a.files.length > 3 ? ` +${a.files.length - 3}` : ''));
  if (a.cmds?.length) parts.push(`⌘ ${a.cmds.length}`);
  if (a.agents?.length) parts.push(`⚙ ${a.agents.length}`);
  parts.push(`${calls} calls`);
  const tip = [
    ...(a.files?.length ? ['Files: ' + a.files.join(', ')] : []),
    ...(a.cmds?.length ? ['Commands: ' + a.cmds.join(' · ')] : []),
    ...(a.agents?.length ? ['Agents: ' + a.agents.join(' · ')] : []),
    'Tools: ' + Object.entries(a.tools).map(([k, v]) => `${k}×${v}`).join(', '),
  ].join('\n');
  return <div className="si-actions" title={tip}>{parts.join('  ·  ')}</div>;
}

// One immutable event in the transcript: a prompt you gave Claude Code, with
// what it actually did. Memoized so the 30s refresh never re-renders events
// that haven't changed — only the newest (still-accumulating) one repaints.
const StepBubble = React.memo(function StepBubble({ st }: { st: any }) {
  const showCost = useShowCost();
  return (
    <div className="sp-step-bubble" title={st.label}>
      <div className="sp-step-label">{st.label}</div>
      <StepActions a={st.actions} />
      <div className="sp-step-meta">
        {st.inputWords ? <span className="step-in">✍ {fmtInt(st.inputWords)}w · </span> : null}
        {clock(st.ts)} · {fmtTokens(st.tokens)} tok{showCost ? ` · ${fmtUSD(st.cost)}` : ''}
      </div>
    </div>
  );
}, (prev, next) =>
  prev.st.ts === next.st.ts && prev.st.requests === next.st.requests &&
  prev.st.tokens === next.st.tokens && prev.st.label === next.st.label
);

// Project/session attribution header — shown when the transcript switches
// context, like a sender change in a group chat. Click → full story in Feed.
const ProjDivider = React.memo(function ProjDivider({ project, sessionTitle, sessionId, onOpen }: { project?: string; sessionTitle?: string; sessionId: string; onOpen: (id: string) => void }) {
  return (
    <button className="sp-proj-divider" onClick={() => onOpen(sessionId)} title="Open full story">
      <span className="sp-proj-chip">{project}</span>
      <span className="sp-proj-session">{sessionTitle}</span>
    </button>
  );
}, (p, n) => p.project === n.project && p.sessionId === n.sessionId && p.sessionTitle === n.sessionTitle);

// Word-level "human editing" animation: the shown text converges on the
// target by backspacing words that no longer belong (from the end back to
// the shared prefix), then typing the new words in — one word per tick.
// While the model streams, the target keeps growing and the typing chases it.
export function useTypedText(target?: string) {
  const norm = (t?: string) => (t || '').split(/\s+/).filter(Boolean);
  const [shown, setShown] = useState(target || '');
  const shownRef = useRef(shown);
  shownRef.current = shown;
  const [editing, setEditing] = useState(false);

  useEffect(() => {
    const tw = norm(target);
    const tgt = tw.join(' ');
    if (shownRef.current === tgt) { setEditing(false); return; }
    setEditing(true);
    const iv = setInterval(() => {
      const cw = norm(shownRef.current);
      let k = 0;
      while (k < cw.length && k < tw.length && cw[k] === tw[k]) k++;
      if (cw.length > k) {
        setShown(cw.slice(0, cw.length - 1).join(' '));      // backspace a stale word
      } else if (cw.length < tw.length) {
        setShown(tw.slice(0, cw.length + 1).join(' '));      // type the next word
      } else {
        setShown(tgt);
        setEditing(false);
        clearInterval(iv);
      }
    }, 26);
    return () => clearInterval(iv);
  }, [target]); // eslint-disable-line react-hooks/exhaustive-deps

  return { shown, editing };
}

// The single mutable element: a "now" bubble pinned as the last message.
// Narration streams in word-by-word as the model generates it; revisions
// backspace the outdated tail and retype — cursor blinking while it edits.
function LiveBubble({ s, si, aiAvailable, stream, onOpen }: { s: any; si: any; aiAvailable?: boolean; stream?: any; onOpen: (id: string) => void }) {
  const showCost = useShowCost();
  const dur = fmtDuration(si.startTs, si.endTs);
  const mine = stream && stream.sessionId === s.id;
  const target = (mine && stream.text) || si.liveSummary
    || (aiAvailable ? 'Watching this session…' : si.overview || s.title);
  const { shown, editing } = useTypedText(target);
  const cursor = editing || (mine && stream.active);
  const trail = (si.liveTrail || []).slice(-5); // breadcrumbs: prior phases of this sitting

  return (
    <div className="sp-live-bubble">
      <div className="sp-live-head">
        <span className="si-live"><span className="si-live-dot" />LIVE</span>
        <button className="sp-live-proj" onClick={() => onOpen(s.id)}>{s.projectName || s.project}</button>
      </div>
      {trail.length > 0 && (
        <div className="sp-trail">
          {trail.map((t) => (
            <div className="sp-crumb" key={t.at}>
              <span className="sp-crumb-time">{new Date(t.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
              <span className="sp-crumb-text">{t.text}</span>
            </div>
          ))}
        </div>
      )}
      <div className="sp-live-text">
        {shown}
        {cursor && <span className="sp-cursor" />}
      </div>
      <div className="sp-step-meta">
        started {clock(si.startTs)} · {dur || '—'} · {fmtTokens(si.tokens)} tok{showCost ? ` · ${fmtUSD(si.cost)}` : ''}
      </div>
    </div>
  );
}

function RefreshRing({ cycleId, refreshMs, onClick }: { cycleId?: number | string; refreshMs?: number; onClick?: () => void }) {
  const R = 8, C = 2 * Math.PI * R;
  return (
    <button className="sp-ring" onClick={onClick} title="Refresh cycle — click to refresh now">
      <svg width="22" height="22" viewBox="0 0 22 22" key={cycleId}>
        <circle cx="11" cy="11" r={R} fill="none" stroke="rgba(255,255,255,0.10)" strokeWidth="2.5" />
        <circle
          cx="11" cy="11" r={R} fill="none"
          stroke="var(--accent)" strokeWidth="2.5" strokeLinecap="round"
          strokeDasharray={C} strokeDashoffset={C}
          transform="rotate(-90 11 11)"
          style={{ animation: `ringfill ${refreshMs}ms linear forwards` }}
        />
      </svg>
    </button>
  );
}

const IconChart = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <line x1="6" y1="20" x2="6" y2="13" /><line x1="12" y1="20" x2="12" y2="8" /><line x1="18" y1="20" x2="18" y2="4" />
  </svg>
);
const IconFeed = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <line x1="4" y1="6" x2="20" y2="6" /><line x1="4" y1="12" x2="20" y2="12" /><line x1="4" y1="18" x2="14" y2="18" />
  </svg>
);
const IconInfo = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <circle cx="12" cy="12" r="9" /><line x1="12" y1="11" x2="12" y2="16" /><line x1="12" y1="8" x2="12.01" y2="8" />
  </svg>
);
const IconTeam = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" /><circle cx="9" cy="7" r="4" />
    <path d="M23 21v-2a4 4 0 0 0-3-3.87" /><path d="M16 3.13a4 4 0 0 1 0 7.75" />
  </svg>
);
const IconGear = () => (
  <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
  </svg>
);

export default function SidePanel({ sessions, checkins, records, inputs, pulses, cycleId, refreshMs, loading, err, aiAvailable, claudeCodeDetected, onManualRefresh, onRefreshCheckins, onOpenDetailed, onOpenWindow, focusTick }: {
  sessions: any[];
  checkins: any[];
  records?: any[];
  inputs?: any[];
  pulses?: any[];
  cycleId?: number | string;
  refreshMs?: number;
  loading?: boolean;
  err?: unknown;
  aiAvailable?: boolean;
  claudeCodeDetected?: boolean;
  onManualRefresh?: () => void;
  onRefreshCheckins: () => Promise<unknown> | void;
  onOpenDetailed: (id: string) => void;
  onOpenWindow?: (mode: string) => void;
  focusTick?: number;
}) {
  const appIcon = useAppIcon();
  const [type, setType] = useState('doing');
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [atBottom, setAtBottom] = useState(true);
  const showCost = useShowCost();
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const streamRef = useRef<HTMLDivElement>(null);

  useEffect(() => { if (focusTick > 0 && inputRef.current) inputRef.current.focus(); }, [focusTick]);

  // "Claude Code not detected" banner — dismissible, persisted so it doesn't
  // nag on every launch once someone's seen and acted on it (or knows why).
  const [bannerDismissed, setBannerDismissed] = useState(true); // default hidden until settings load
  useEffect(() => {
    window.tokenAPI.getSettings().then((s) => setBannerDismissed(!!s?.claudeBannerDismissed));
  }, []);
  const dismissBanner = () => {
    setBannerDismissed(true);
    window.tokenAPI.setSettings({ claudeBannerDismissed: true });
  };
  const showClaudeBanner = claudeCodeDetected === false && !bannerDismissed;

  // Live narration stream from the main process — accumulated text arrives as
  // the model generates it, so the bubble paints word-by-word.
  const [liveStream, setLiveStream] = useState<any>(null);
  useEffect(() => {
    const offDelta = window.tokenAPI.onLiveDelta?.((d) => setLiveStream({ ...d, active: true }));
    const offDone = window.tokenAPI.onLiveDone?.((d) => setLiveStream(d.text ? { ...d, active: false } : null));
    return () => { offDelta?.(); offDone?.(); };
  }, []);

  // Build the transcript: a FLAT, append-only event log mirroring the work.
  // Every prompt you gave Claude Code is one immutable event, attributed to
  // its project + session, interleaved chronologically with your check-ins
  // and the 30s pulses. New activity only ever appends at the bottom — the
  // 30s refresh never moves or repaints what's already on screen (stable
  // keys + memoized bubbles). The one mutable element is the LIVE bubble.
  const timeline = useMemo(() => {
    const items: any[] = [];
    for (const s of sessions.slice(0, 80)) {
      if ((s.agentKind || 'main') !== 'main') continue; // agent runs are folded into their parent
      const project = s.projectName || s.project;
      for (const si of s.sittings || []) {
        for (const st of si.steps || []) {
          if (!st.ts || !st.label) continue;
          items.push({
            kind: 'step', ts: st.ts, key: s.id + '|' + st.ts,
            project, sessionId: s.id, sessionTitle: s.title, st,
          });
        }
      }
    }
    for (const s of sessions) {
      for (const v of s.visuals || []) {
        items.push({ kind: 'shot', ts: v.ts, key: 'v' + v.ts, v, project: s.projectName || s.project });
      }
    }
    for (const c of checkins.slice(0, 60)) items.push({ kind: 'checkin', ts: c.ts, key: 'c' + c.id, c });
    for (const pu of pulses || []) items.push({ kind: 'pulse', ts: pu.ts, key: 'pu' + pu.id, pu });
    items.sort((a, b) => (a.ts || '').localeCompare(b.ts || ''));

    // The "now" bubble: newest live sitting across all sessions.
    let live: any = null;
    for (const s of sessions) {
      if ((s.agentKind || 'main') !== 'main') continue;
      const si = (s.sittings || [])[0]; // dataReader: newest sitting first
      if (si?.live && (!live || (si.endTs || '') > (live.si.endTs || ''))) live = { s, si };
    }
    return { items: items.slice(-90), live };
  }, [sessions, checkins, pulses]);

  const rolling = useMemo(() => {
    const now = Date.now();
    const H = 3600000;
    const out = { hour: 0, day: 0, week: 0, wHour: 0, wDay: 0, wWeek: 0 };
    for (const r of records || []) {
      if (!r.timestamp) continue;
      const age = now - new Date(r.timestamp).getTime();
      if (age <= H) out.hour += r.totalTokens;
      if (age <= 24 * H) out.day += r.totalTokens;
      if (age <= 168 * H) out.week += r.totalTokens;
    }
    for (const inp of inputs || []) {
      if (!inp.timestamp) continue;
      const age = now - new Date(inp.timestamp).getTime();
      if (age <= H) out.wHour += inp.words || 0;
      if (age <= 24 * H) out.wDay += inp.words || 0;
      if (age <= 168 * H) out.wWeek += inp.words || 0;
    }
    return out;
  }, [records, inputs]);

  const scrollToBottom = (smooth = true) => {
    const el = streamRef.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
  };

  const first = useRef(true);
  useEffect(() => {
    if (first.current) { scrollToBottom(false); first.current = false; return; }
    // Instant re-pin, never smooth: an animated scroll every cycle reads as
    // the whole chat moving. Smooth is reserved for user actions (jump, send).
    if (atBottom) scrollToBottom(false);
  }, [timeline.items.length]); // eslint-disable-line react-hooks/exhaustive-deps

  const atBottomRef = useRef(true);
  const onScroll = () => {
    const el = streamRef.current;
    if (!el) return;
    const v = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
    atBottomRef.current = v;
    setAtBottom(v);
  };

  // While pinned to the bottom, absorb any height change (streamed narration,
  // typing animation, ticking metas) by snapping — instantly, no animation —
  // so content above never visibly drifts.
  useEffect(() => {
    const iv = setInterval(() => {
      const el = streamRef.current;
      if (!el || !atBottomRef.current) return;
      const drift = el.scrollHeight - el.scrollTop - el.clientHeight;
      if (drift > 1) el.scrollTop = el.scrollHeight;
    }, 200);
    return () => clearInterval(iv);
  }, []);

  // Guarantee mouse-wheel scrolling anywhere over the panel column — including
  // when hovering an expanded project/session — by routing wheel events across
  // the whole stream area to the scroll container.
  const wrapRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const wrap = wrapRef.current;
    const el = streamRef.current;
    if (!wrap || !el) return;
    const onWheel = (e: WheelEvent) => {
      if (el.scrollHeight <= el.clientHeight) return; // nothing to scroll
      el.scrollTop += e.deltaY;
      e.preventDefault();
    };
    wrap.addEventListener('wheel', onWheel, { passive: false });
    return () => wrap.removeEventListener('wheel', onWheel);
  }, []);

  const send = async () => {
    if (!text.trim() || sending) return;
    setSending(true);
    await window.tokenAPI.addCheckin({ type, text });
    setText('');
    setSending(false);
    await onRefreshCheckins();
    setAtBottom(true);
    setTimeout(() => scrollToBottom(true), 60);
    inputRef.current?.focus();
  };

  return (
    <aside className="side-panel">
      <div className="sp-head">
        <span className="sp-title"><img className="win-mark" src={appIcon} alt="" />Activity</span>
      </div>

      {showClaudeBanner && (
        <div className="card sami-key-warn cc-banner">
          <button type="button" className="cc-banner-dismiss" aria-label="Dismiss" onClick={dismissBanner}>×</button>
          <p className="panel-title">Claude Code not detected</p>
          <p className="panel-sub">
            We can't find any Claude Code activity on this device. Install the CLI to start
            tracking your work automatically.
          </p>
          <button
            type="button"
            className="save-btn dirty"
            onClick={() => window.tokenAPI.openExternal('https://code.claude.com/docs/en/quickstart')}
          >
            Install Claude Code
          </button>
        </div>
      )}

      <div className="sp-stream-wrap" ref={wrapRef}>
        <div className="sp-stream" ref={streamRef} onScroll={onScroll}>
          {/* Never interpolate the raw reason — it is written for a log file, and
              a member reading "ERR_WORKER_OUT_OF_MEMORY" learns nothing they can
              act on. main.cjs logs the real cause; Settings → Open log file
              surfaces it for support. */}
          {err && <div className="empty">Couldn’t read your activity just now — retrying automatically.</div>}
          {!err && loading && timeline.items.length === 0 && <div className="empty">Reading session transcripts…</div>}
          {!err && !loading && timeline.items.length === 0 && <div className="empty">No activity yet.</div>}
          {timeline.items.map((item, i) => {
            if (item.kind === 'step') {
              const prev = timeline.items[i - 1];
              const newContext = !prev || prev.kind !== 'step' || prev.sessionId !== item.sessionId;
              return (
                <React.Fragment key={item.key}>
                  {newContext && (
                    <ProjDivider
                      project={item.project}
                      sessionTitle={item.sessionTitle}
                      sessionId={item.sessionId}
                      onOpen={onOpenDetailed}
                    />
                  )}
                  <StepBubble st={item.st} />
                </React.Fragment>
              );
            }
            if (item.kind === 'shot') {
              return (
                <figure className="sp-shot" key={item.key} title={item.v.caption}>
                  <img src={'file://' + item.v.path} alt="build screenshot" loading="lazy" />
                  <figcaption>📸 {item.project} · {item.v.caption}</figcaption>
                  <div className="shot-note">Only the app you built is captured — never your full screen. Shared to your team's manager view.</div>
                </figure>
              );
            }
            if (item.kind === 'pulse') {
              return (
                <div className="sp-pulse" key={item.key}>
                  <span className="sp-pulse-dot">⟳</span>
                  <span>
                    +{fmtTokens(item.pu.tokens)} tok{showCost ? ` · ${fmtUSD(item.pu.cost)}` : ''} · {item.pu.requests} req
                    {' · '}{item.pu.models.join(', ')}
                    {' · '}{item.pu.projects.slice(0, 2).join(', ')}
                    {' · '}{new Date(item.pu.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                  </span>
                </div>
              );
            }
            return (
              <div className="sp-checkin" key={item.key}>
                <div className="sp-c-bubble" style={{ borderColor: `color-mix(in srgb, ${typeMeta(item.c.type).color} 40%, transparent)` }}>
                  <span className="sp-c-type" style={{ color: typeMeta(item.c.type).color }}>{typeMeta(item.c.type).label}</span>
                  {item.c.text}
                </div>
                <div className="sp-c-time">you · {relTime(item.ts)}</div>
              </div>
            );
          })}

          {timeline.live && (
            <LiveBubble s={timeline.live.s} si={timeline.live.si} aiAvailable={aiAvailable} stream={liveStream} onOpen={onOpenDetailed} />
          )}
        </div>

        {!atBottom && (
          <button className="sp-jump" onClick={() => { setAtBottom(true); scrollToBottom(true); }} title="Jump to latest">
            ↓
          </button>
        )}
      </div>

      {!aiAvailable && (
        <div className="sp-keyhint sp-keyhint-static">
          Live summaries turn on by themselves once this machine can run Claude.
        </div>
      )}

      <div className="sp-composer">
        <div className="sp-types">
          {TYPES.map((t) => (
            <button
              key={t.key}
              className={'sp-type' + (t.key === type ? ' active' : '')}
              style={t.key === type ? { borderColor: t.color, color: t.color } : {}}
              onClick={() => setType(t.key)}
            >{t.label}</button>
          ))}
        </div>
        <div className="sp-inputrow">
          <textarea
            ref={inputRef}
            rows={2}
            placeholder={
              type === 'ask' ? 'Ask the team…'
              : type === 'blocker' ? "What's blocking you?"
              : type === 'win' ? 'What worked?'
              : type === 'note' ? 'Note to the system…'
              : 'What are you working on?'
            }
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); }
            }}
          />
          <button className="sp-send" onClick={send} disabled={!text.trim() || sending} title="Send (Enter)">↑</button>
        </div>
        <div className="sp-foot">
          <RefreshRing cycleId={cycleId} refreshMs={refreshMs || 30000} onClick={onManualRefresh} />
          <span className="sp-hint">Enter to log</span>
          <span className="sp-stats" title="AI tokens · last hour · 24h · 7 days">
            1h {fmtTokens(rolling.hour)} · 1d {fmtTokens(rolling.day)} · 7d {fmtTokens(rolling.week)}
          </span>
          <span className="sp-stats sp-stats-in" title="Words you typed · last hour · 24h · 7 days">
            ✍ {fmtInt(rolling.wHour)} · {fmtInt(rolling.wDay)} · {fmtInt(rolling.wWeek)}
          </span>
        </div>
      </div>
    </aside>
  );
}
