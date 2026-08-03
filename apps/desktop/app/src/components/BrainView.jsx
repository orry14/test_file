import React, { useMemo, useState } from 'react';
import { Check, CheckCircle2 } from 'lucide-react';
import { fmtUSD, fmtTokens } from '../lib/aggregate.js';
import { useShowCost } from '../lib/cost.js';
import { INSIGHT_TONE, insightIcon } from './TeamStory.jsx';

// The Team Brain — the org drawn as a brain-shaped constellation of member
// nodes, wired by the relationships the synced team snapshot actually carries:
// shared teams, reporting lines (managerId) and shared blocked state. A port of
// the web app's BrainField.tsx + Brain.tsx onto Ropeteam's own data and theme
// tokens: plain SVG, no chart library, no new dependency.
//
// Every position is seeded from the member id, so the same people land in the
// same place on every render (a poll landing mid-hover doesn't reshuffle the
// field, and a strict-mode double render draws the identical brain).
//
// `members` is the shape App.jsx's BrainWindow derives from the team snapshot —
// the same devs Overview's bars are built from:
//   { id, name, avatarUrl, team, teams[], teamColor, managerId, blocked,
//     reason, work, statusLabel, statusColor, tokensToday, costToday,
//     active, inSession }

const TONE_COLOR = {
  danger: 'var(--coral)',
  warn: 'var(--amber)',
  good: 'var(--green)',
  calm: 'var(--text-dim)',
};

// Which way a finding leans — same buckets TeamStory's tone map draws from.
const insightTone = (kind) => {
  if (kind === 'repeat-blocker' || kind === 'aging-blocker' || kind === 'quiet-risk') return 'danger';
  if (kind === 'coverage-gap' || kind === 'systemic-churn' || kind === 'fragmentation') return 'warn';
  if (kind === 'knowledge-spread' || kind === 'unacknowledged-win') return 'good';
  return 'calm';
};

const EDGE_STYLE = {
  work: { color: 'var(--cyan)', label: 'Worked together' },
  team: { color: 'var(--accent)', label: 'Same team' },
  report: { color: 'rgba(255,255,255,0.5)', label: 'Reporting line' },
  belay: { color: 'var(--coral)', label: 'Shared blocker' },
};

const EDGE_FILTERS = [
  { kind: 'work', label: 'Worked together' },
  { kind: 'team', label: 'Team' },
  { kind: 'report', label: 'Reporting' },
  { kind: 'belay', label: 'Blockers' },
];

/* --------------------------------------------------------------- silhouette */

// Anchor points of a side-profile brain (facing left), 900x640 viewBox.
// Smoothed below with a closed Catmull-Rom pass — the same curve feeds both the
// drawn path and the polygon the layout tests against, so a node can never sit
// outside the line it appears to live in.
const OUTLINE = [
  [163, 300], [172, 214], [222, 138], [315, 86], [432, 60], [556, 58],
  [668, 84], [762, 136], [824, 214], [848, 306], [836, 396], [790, 462],
  [800, 512], [752, 556], [668, 566], [610, 536], [520, 542], [416, 528],
  [312, 520], [232, 488], [176, 420], [152, 356],
];

const cubic = (p0, c1, c2, p1, t) => {
  const u = 1 - t;
  return u * u * u * p0 + 3 * u * u * t * c1 + 3 * u * t * t * c2 + t * t * t * p1;
};

const { OUTLINE_PATH, POLY } = (() => {
  const n = OUTLINE.length;
  let d = `M ${OUTLINE[0][0]} ${OUTLINE[0][1]}`;
  const poly = [];
  for (let i = 0; i < n; i++) {
    const p0 = OUTLINE[(i - 1 + n) % n];
    const p1 = OUTLINE[i];
    const p2 = OUTLINE[(i + 1) % n];
    const p3 = OUTLINE[(i + 2) % n];
    const c1 = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6];
    const c2 = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6];
    d += ` C ${c1[0].toFixed(1)} ${c1[1].toFixed(1)}, ${c2[0].toFixed(1)} ${c2[1].toFixed(1)}, ${p2[0]} ${p2[1]}`;
    for (let s = 1; s <= 8; s++) {
      const t = s / 8;
      poly.push([cubic(p1[0], c1[0], c2[0], p2[0], t), cubic(p1[1], c1[1], c2[1], p2[1], t)]);
    }
  }
  return { OUTLINE_PATH: `${d} Z`, POLY: poly };
})();

// Field centroid + sampling box — hand-set to the silhouette above.
const CX = 495;
const CY = 315;
const BB = { x0: 150, y0: 55, x1: 850, y1: 570 };

const inPoly = (x, y) => {
  let inside = false;
  for (let i = 0, j = POLY.length - 1; i < POLY.length; j = i++) {
    const [xi, yi] = POLY[i];
    const [xj, yj] = POLY[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
};

// Inside the silhouette with room for a disc of radius m — approximated by
// testing the centre plus the four cardinal rim points.
const insideWithMargin = (x, y, m) =>
  inPoly(x, y) && inPoly(x - m, y) && inPoly(x + m, y) && inPoly(x, y - m) && inPoly(x, y + m);

/* ---------------------------------------------------- seeded determinism */

// FNV-1a — the id-to-seed hash. No Math.random anywhere in this file.
const hashId = (s) => {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < String(s).length; i++) {
    h ^= String(s).charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
};

const mulberry32 = (seed) => () => {
  seed = (seed + 0x6d2b79f5) >>> 0;
  let t = seed;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

// Nudge a point back inside the field: keep it, walk it toward the centroid,
// or give up and stay where it already legally was.
const clampInside = (x, y, m, fx, fy) => {
  if (insideWithMargin(x, y, m)) return [x, y];
  for (let t = 0.1; t <= 1.001; t += 0.1) {
    const nx = x + (CX - x) * t;
    const ny = y + (CY - y) * t;
    if (insideWithMargin(nx, ny, m)) return [nx, ny];
  }
  return [fx, fy];
};

// Faint stand-in dots for the empty state — fixed seeds, so the empty brain is
// the same empty brain every time.
const PLACEHOLDERS = (() => {
  const out = [];
  for (let i = 0; i < 26; i++) {
    const rnd = mulberry32(hashId(`placeholder-${i}`));
    for (let k = 0; k < 80; k++) {
      const x = BB.x0 + rnd() * (BB.x1 - BB.x0);
      const y = BB.y0 + rnd() * (BB.y1 - BB.y0);
      if (insideWithMargin(x, y, 14)) {
        out.push({ x, y });
        break;
      }
    }
  }
  return out;
})();

const NODE_GAP = 5;
const MARGIN = 4;
const MAX_EDGES = 60;

const edgePath = (e) => {
  const mx = (e.a.x + e.b.x) / 2;
  const my = (e.a.y + e.b.y) / 2;
  const dx = e.b.x - e.a.x;
  const dy = e.b.y - e.a.y;
  const d = Math.hypot(dx, dy) || 1;
  const bend = Math.min(46, Math.max(12, d * 0.2)) * (hashId(e.key) % 2 === 0 ? 1 : -1);
  const cx = mx - (dy / d) * bend;
  const cy = my + (dx / d) * bend;
  return `M ${e.a.x.toFixed(1)} ${e.a.y.toFixed(1)} Q ${cx.toFixed(1)} ${cy.toFixed(1)} ${e.b.x.toFixed(1)} ${e.b.y.toFixed(1)}`;
};

// Injected rather than added to index.css: these keyframes exist for this view
// only, and keeping them next to the nodes they animate means the
// reduced-motion opt-out can't drift away from them.
const FIELD_CSS = `
@keyframes bf-dash { to { stroke-dashoffset: -56; } }
.bf-edge { animation: bf-dash 5s linear infinite; }
@keyframes bf-pulse {
  0%, 100% { opacity: 0.9; transform: scale(1); }
  50% { opacity: 0.35; transform: scale(1.16); }
}
.bf-belay {
  transform-box: fill-box;
  transform-origin: center;
  animation: bf-pulse 1.8s ease-in-out infinite;
}
.bf-node { transition: opacity 150ms ease; outline: none; }
@media (prefers-reduced-motion: reduce) {
  .bf-edge, .bf-belay { animation: none; }
  .bf-node { transition: none; }
}
`;

// Up to two initials, same fallback the member cards use when there's no
// synced profile photo.
const initialsOf = (name) =>
  String(name || '?')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0].toUpperCase())
    .join('') || '?';

export default function BrainView({ members = [], loading = false, error = null, signals = null, onSelect }) {
  const [visible, setVisible] = useState({ work: true, team: false, report: true, belay: true });
  const [hover, setHover] = useState(null);
  const [cursor, setCursor] = useState(null);
  // Members a rail row points at — the field dims to them while it's hovered.
  const [focusIds, setFocusIds] = useState(null);
  // Findings ticked off this session, hidden ahead of the server's answer.
  const [dismissed, setDismissed] = useState(() => new Set());
  const showCost = useShowCost();

  const placed = useMemo(() => {
    // Intensity: today's tokens, the same window the cards' TODAY tile reads.
    // Nobody working yet is a flat, quiet field rather than a faked spread.
    let max = 0;
    for (const m of members) max = Math.max(max, m.tokensToday || 0);

    // Seeded rejection sampling — sorted by id so snapshot order can't move
    // anyone when a poll returns the same people in a different order.
    const list = [...members]
      .sort((a, b) => String(a.id).localeCompare(String(b.id)))
      .map((m) => {
        const intensity = max > 0 ? Math.sqrt((m.tokensToday || 0) / max) : 0;
        // With a digest, size answers "who carried shipped impact this window";
        // without one, fall back to activity so the field still breathes.
        const r = signals && signals.maxImpact > 0
          ? 10 + 8 * Math.sqrt((signals.facts.get(m.id)?.impact || 0) / signals.maxImpact)
          : 10 + 4 * intensity;
        const rnd = mulberry32(hashId(m.id));
        let x = CX;
        let y = CY;
        for (let i = 0; i < 240; i++) {
          const px = BB.x0 + rnd() * (BB.x1 - BB.x0);
          const py = BB.y0 + rnd() * (BB.y1 - BB.y0);
          if (insideWithMargin(px, py, r + MARGIN)) {
            x = px;
            y = py;
            break;
          }
        }
        return { m, x, y, r, intensity };
      });

    // A few repulsion passes so discs don't overlap; every move is re-clamped
    // to the silhouette, so relaxing never pushes anyone out of the brain.
    for (let iter = 0; iter < 30; iter++) {
      for (let i = 0; i < list.length; i++) {
        for (let j = i + 1; j < list.length; j++) {
          const a = list[i];
          const b = list[j];
          let dx = b.x - a.x;
          let dy = b.y - a.y;
          let d = Math.hypot(dx, dy);
          const min = a.r + b.r + NODE_GAP;
          if (d >= min) continue;
          if (d < 1e-3) {
            // Same spot — split along an id-derived angle, still deterministic.
            const ang = ((hashId(String(a.m.id) + String(b.m.id)) % 360) * Math.PI) / 180;
            dx = Math.cos(ang);
            dy = Math.sin(ang);
            d = 1;
          }
          const push = (min - d) / 2 / d;
          [a.x, a.y] = clampInside(a.x - dx * push, a.y - dy * push, a.r + MARGIN, a.x, a.y);
          [b.x, b.y] = clampInside(b.x + dx * push, b.y + dy * push, b.r + MARGIN, b.x, b.y);
        }
      }
    }
    return list;
  }, [members, signals]);

  const edges = useMemo(() => {
    const at = new Map(placed.map((p) => [p.m.id, p]));
    const out = new Map();
    const add = (kind, a, b, weight) => {
      if (!a || !b || a.m.id === b.m.id) return;
      const [lo, hi] = a.m.id < b.m.id ? [a.m.id, b.m.id] : [b.m.id, a.m.id];
      const key = `${kind}:${lo}:${hi}`;
      if (!out.has(key)) out.set(key, { key, kind, a, b, weight });
    };
    const teamsOf = (p) => (p.m.teams && p.m.teams.length ? p.m.teams : [p.m.team]).filter(Boolean);

    // Worked together — same project this window. The collision signal: two
    // people in one area either share context or are about to trip over each
    // other, and both are worth seeing.
    for (const pair of (signals && signals.workPairs) || []) {
      add('work', at.get(pair.a), at.get(pair.b), 2 + pair.projects.length + (pair.churn ? 1 : 0));
    }

    // Same team — chained by activity so a team reads as a thread, not a hairball.
    const byTeam = new Map();
    for (const p of placed) {
      for (const t of teamsOf(p)) {
        const list = byTeam.get(t) ?? [];
        list.push(p);
        byTeam.set(t, list);
      }
    }
    for (const list of byTeam.values()) {
      const sorted = [...list].sort(
        (x, y) => y.intensity - x.intensity || String(x.m.id).localeCompare(String(y.m.id)),
      );
      for (let i = 0; i + 1 < sorted.length; i++) {
        add('team', sorted[i], sorted[i + 1], 0.5 + sorted[i].intensity + sorted[i + 1].intensity);
      }
    }

    // Reporting lines — managerId only, the same edge the Overview tree walks.
    for (const p of placed) {
      if (p.m.managerId) add('report', p, at.get(p.m.managerId), 1.5 + p.intensity);
    }

    // Two people stuck on the same team — the loudest signal in the field.
    const blocked = placed.filter((p) => p.m.blocked);
    for (let i = 0; i < blocked.length; i++) {
      for (let j = i + 1; j < blocked.length; j++) {
        const shared = new Set(teamsOf(blocked[j]));
        if (teamsOf(blocked[i]).some((t) => shared.has(t))) add('belay', blocked[i], blocked[j], 3);
      }
    }

    return [...out.values()]
      .filter((e) => visible[e.kind])
      .sort((x, y) => y.weight - x.weight)
      .slice(0, MAX_EDGES);
  }, [placed, visible, signals]);

  // Everyone one edge away from the hovered node — they stay lit, the rest dim.
  const linked = useMemo(() => {
    if (focusIds && focusIds.length) return new Set(focusIds);
    if (!hover) return null;
    const ids = new Set([hover.m.id]);
    for (const e of edges) {
      if (e.a.m.id === hover.m.id) ids.add(e.b.m.id);
      if (e.b.m.id === hover.m.id) ids.add(e.a.m.id);
    }
    return ids;
  }, [hover, edges, focusIds]);

  const activeNow = members.filter((m) => m.active).length;
  const belayCount = members.filter((m) => m.blocked).length;
  const spendToday = members.reduce((s, m) => s + (m.costToday || 0), 0);
  const tokensToday = members.reduce((s, m) => s + (m.tokensToday || 0), 0);
  const sparse = placed.length < 3;

  // The queue the pulses point at: findings ranked worst-first, then blocked
  // members the detectors didn't already name — help call never hides.
  const rail = useMemo(() => {
    const order = { danger: 0, warn: 1, calm: 2, good: 3 };
    const rows = ((signals && signals.insights) || [])
      .filter((i) => i.key && !dismissed.has(i.key))
      .map((i) => ({
        key: i.key,
        tone: insightTone(i.kind),
        title: i.title,
        detail: i.detail,
        action: i.action,
        memberIds: i.memberIds || [],
        insight: i,
      }))
      .sort(
        (a, b) =>
          Number(b.insight.severity === 'high') - Number(a.insight.severity === 'high') ||
          order[a.tone] - order[b.tone],
      );
    const named = new Set(rows.flatMap((r) => r.memberIds));
    for (const m of members) {
      if (!m.blocked || named.has(m.id)) continue;
      rows.unshift({
        key: `belay-${m.id}`,
        tone: 'danger',
        title: `${m.name} needs help`,
        detail: m.reason || '',
        action: 'Reach out privately',
        memberIds: [m.id],
        insight: null,
      });
    }
    return rows;
  }, [signals, dismissed, members]);

  const markHandled = (ins) => {
    setDismissed((prev) => new Set(prev).add(ins.key));
    const rollBack = () =>
      setDismissed((prev) => {
        const next = new Set(prev);
        next.delete(ins.key);
        return next;
      });
    Promise.resolve(
      window.tokenAPI?.adjustItem?.({
        insightKey: ins.key,
        windowFrom: signals && signals.windowFrom,
        ...(ins.kind === 'unacknowledged-win' ? { acknowledge: true } : { handled: true }),
      }),
    )
      .then((res) => { if (!res || res.error) rollBack(); })
      .catch(rollBack);
  };

  const allClear = !!(signals && signals.allClear) && belayCount === 0 && rail.length === 0;

  return (
    <>
      <style>{FIELD_CSS}</style>

      <div style={{ display: 'flex', alignItems: 'flex-end', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
        <div>
          <p className="panel-title">Where the work is happening.</p>
          <p className="panel-sub" style={{ margin: 0 }}>
            {members.length} {members.length === 1 ? 'member' : 'members'} ·{' '}
            {loading ? 'loading…' : error ? 'snapshot unavailable' : 'live'}
          </p>
        </div>
        {/* Edge-type toggles — filter the wiring, never the people */}
        <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
          {EDGE_FILTERS.map(({ kind, label }) => (
            <button
              key={kind}
              type="button"
              aria-pressed={visible[kind]}
              className={'tab' + (visible[kind] ? ' active' : '')}
              style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}
              onClick={() => setVisible((v) => ({ ...v, [kind]: !v[kind] }))}
            >
              <span
                aria-hidden
                style={{
                  display: 'inline-block', width: 14, height: 2, borderRadius: 999,
                  background: EDGE_STYLE[kind].color, opacity: visible[kind] ? 1 : 0.35,
                }}
              />
              {label}
            </button>
          ))}
        </div>
      </div>

      <div className="bf-grid">
      <div className="card" style={{ position: 'relative', padding: 12 }}>
        <svg
          viewBox="0 0 900 640"
          role="img"
          aria-label="Team brain — one node per member, wired by team, reporting and blocker links"
          style={{ display: 'block', width: '100%', height: 'auto', aspectRatio: '900 / 640', userSelect: 'none' }}
        >
          <path
            d={OUTLINE_PATH}
            strokeWidth={1}
            style={{
              fill: 'color-mix(in srgb, var(--accent) 4%, transparent)',
              stroke: 'color-mix(in srgb, var(--accent) 30%, transparent)',
            }}
          />

          {/* Empty / near-empty: faint stand-in dots where the team will appear */}
          {sparse &&
            PLACEHOLDERS.filter((d) => placed.every((p) => Math.hypot(p.x - d.x, p.y - d.y) > 40)).map((d, i) => (
              <circle
                key={`ph-${i}`}
                cx={d.x}
                cy={d.y}
                r={5.5}
                fill="rgba(var(--tint-rgb),0.06)"
                stroke="rgba(var(--tint-rgb),0.10)"
              />
            ))}

          {edges.map((e) => {
            const mine = hover !== null && (e.a.m.id === hover.m.id || e.b.m.id === hover.m.id);
            const base = e.kind === 'work' ? 0.55 : e.kind === 'team' ? 0.5 : e.kind === 'report' ? 0.35 : 0.7;
            // A shared project that's churning is the overlap most worth a look.
            const churn = e.kind === 'work' && ((signals && signals.workPairs) || []).some(
              (pr) => pr.churn &&
                ((pr.a === e.a.m.id && pr.b === e.b.m.id) || (pr.a === e.b.m.id && pr.b === e.a.m.id)),
            );
            return (
              <path
                key={e.key}
                d={edgePath(e)}
                className="bf-edge"
                fill="none"
                strokeDasharray="5 9"
                strokeLinecap="round"
                style={{
                  stroke: churn ? 'var(--amber)' : EDGE_STYLE[e.kind].color,
                  strokeWidth: mine ? 1.6 : 1.1,
                  opacity: hover ? (mine ? 0.95 : 0.15) : base,
                }}
              />
            );
          })}

          {placed.map((p) => {
            const dimmed = linked !== null && !linked.has(p.m.id);
            const base = p.m.blocked ? 1 : !p.m.active ? 0.4 : 0.55 + 0.45 * p.intensity;
            const clipId = `bf-clip-${String(p.m.id).replace(/[^\w-]/g, '')}`;
            const pinned = (signals && signals.insightsBy.get(p.m.id)) || [];
            // Badge takes the worst tone pinned to this person; the pulse means
            // "look here first" — blocked, or a high-severity finding.
            const worst = ['danger', 'warn', 'calm', 'good'].find((t) =>
              pinned.some((i) => insightTone(i.kind) === t)) || null;
            const urgent = !p.m.blocked && pinned.some((i) => i.severity === 'high');
            const uncovered = signals != null && !signals.covered.has(p.m.id);
            return (
              <g
                key={p.m.id}
                className="bf-node"
                transform={`translate(${p.x.toFixed(1)} ${p.y.toFixed(1)})`}
                opacity={dimmed ? 0.2 : base}
                style={{ cursor: onSelect ? 'pointer' : 'default' }}
                role={onSelect ? 'button' : undefined}
                tabIndex={onSelect ? 0 : undefined}
                aria-label={`${p.m.name} — ${p.m.statusLabel || ''}`}
                onMouseEnter={(e) => {
                  setHover(p);
                  setCursor({ x: e.clientX, y: e.clientY });
                }}
                onMouseMove={(e) => setCursor({ x: e.clientX, y: e.clientY })}
                onMouseLeave={() => {
                  setHover(null);
                  setCursor(null);
                }}
                onClick={() => onSelect?.(p.m)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onSelect?.(p.m);
                  }
                }}
              >
                {p.m.blocked && (
                  <>
                    <circle r={p.r + 7} fill="var(--coral)" opacity={0.14} />
                    <circle className="bf-belay" r={p.r + 3.5} fill="none" stroke="var(--coral)" strokeWidth={1.8} />
                  </>
                )}
                {urgent && (
                  <circle className="bf-belay" r={p.r + 3.5} fill="none" stroke="var(--amber)" strokeWidth={1.6} />
                )}
                {p.m.inSession && !p.m.blocked && !urgent && (
                  <circle r={p.r + 3} fill="none" strokeWidth={1.4} opacity={0.9} style={{ stroke: 'var(--accent)' }} />
                )}
                {/* No report fed the digest — an honest hollow, not a small zero. */}
                {uncovered && !p.m.blocked && !urgent && (
                  <circle r={p.r + 3} fill="none" stroke="rgba(var(--tint-rgb),0.28)" strokeWidth={1} strokeDasharray="2.5 4" />
                )}
                {p.m.avatarUrl ? (
                  <>
                    <clipPath id={clipId}>
                      <circle r={p.r} />
                    </clipPath>
                    <image
                      href={p.m.avatarUrl}
                      x={-p.r}
                      y={-p.r}
                      width={p.r * 2}
                      height={p.r * 2}
                      clipPath={`url(#${clipId})`}
                      preserveAspectRatio="xMidYMid slice"
                    />
                    <circle r={p.r} fill="none" stroke={p.m.teamColor} strokeOpacity={0.55} strokeWidth={1} />
                  </>
                ) : (
                  <>
                    <circle r={p.r} fill="var(--bg)" stroke={p.m.teamColor} strokeOpacity={0.55} strokeWidth={1} />
                    <text
                      textAnchor="middle"
                      dominantBaseline="central"
                      fontSize={Math.max(8, p.r * 0.68)}
                      fontWeight={600}
                      fill="var(--text)"
                    >
                      {initialsOf(p.m.name)}
                    </text>
                  </>
                )}
                {/* Check-in status dot — colour straight off the member */}
                <circle
                  cx={p.r * 0.72}
                  cy={p.r * 0.72}
                  r={3}
                  fill={p.m.statusColor || 'var(--text-dim)'}
                  stroke="var(--bg)"
                  strokeWidth={1}
                />
                {/* Insight badge — worst tone pinned here, with a count past one */}
                {worst && (
                  <g transform={`translate(${(-p.r * 0.72).toFixed(1)} ${(-p.r * 0.72).toFixed(1)})`}>
                    <circle
                      r={pinned.length > 1 ? 6 : 4}
                      fill={TONE_COLOR[worst]}
                      stroke="var(--bg)"
                      strokeWidth={1.2}
                    />
                    {pinned.length > 1 && (
                      <text textAnchor="middle" dominantBaseline="central" fontSize={7.5} fontWeight={700} fill="var(--bg)">
                        {pinned.length}
                      </text>
                    )}
                  </g>
                )}
              </g>
            );
          })}
        </svg>

        {placed.length === 0 && (
          <div style={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center', padding: 24, pointerEvents: 'none' }}>
            <p style={{ maxWidth: 320, textAlign: 'center', fontSize: 12.5, lineHeight: 1.5, color: 'var(--text-faint)' }}>
              {loading
                ? 'Loading your team…'
                : error
                  ? 'Couldn’t load your team right now.'
                  : 'The brain fills in as your team works — no activity yet.'}
            </p>
          </div>
        )}

        {/* Legend + stat tiles: in-flow under the field, overlaid on the
            silhouette's empty bottom corners once there's width for it. */}
        <div className="bf-footer">
          <div className="bf-legend">
            <p style={{ margin: 0, fontSize: 11, fontWeight: 600, color: 'var(--text-dim)' }}>Legend</p>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 5, marginTop: 7 }}>
              {EDGE_FILTERS.map(({ kind }) => (
                <span key={kind} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11, color: 'var(--text-faint)' }}>
                  <span
                    aria-hidden
                    style={{ display: 'inline-block', width: 20, borderTop: `1px dashed ${EDGE_STYLE[kind].color}` }}
                  />
                  {EDGE_STYLE[kind].label}
                </span>
              ))}
              <span style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11, color: 'var(--text-faint)' }}>
                <span aria-hidden style={{ display: 'inline-block', width: 11, height: 11, borderRadius: '50%', border: '1px solid var(--accent)' }} />
                In a session
              </span>
              <span style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11, color: 'var(--text-faint)' }}>
                <span aria-hidden style={{ display: 'inline-block', width: 11, height: 11, borderRadius: '50%', border: '1px solid var(--coral)' }} />
                Needs help
              </span>
              <span style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11, color: 'var(--text-faint)' }}>
                <span aria-hidden style={{ display: 'inline-block', width: 9, height: 9, borderRadius: '50%', background: 'rgba(var(--tint-rgb),0.2)' }} />
                Quiet today
              </span>
              {signals && (
                <>
                  <span style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11, color: 'var(--text-faint)' }}>
                    <span aria-hidden style={{ display: 'inline-block', width: 11, height: 11, borderRadius: '50%', border: '1px dashed rgba(var(--tint-rgb),0.3)' }} />
                    No report in the digest
                  </span>
                  <span style={{ fontSize: 11, color: 'var(--text-faint)' }}>Bigger disc = more shipped impact</span>
                </>
              )}
            </div>
          </div>

          <div className="bf-tiles">
            <div className="bf-tile">
              <p className="bf-tile-k">Active now</p>
              <p className="bf-tile-v">{activeNow}</p>
            </div>
            <div className="bf-tile" style={{ borderColor: 'rgba(255,107,107,0.35)', background: 'rgba(255,107,107,0.10)' }}>
              <p className="bf-tile-k" style={{ color: 'var(--coral)' }}>Needs help</p>
              <p className="bf-tile-v" style={{ color: 'var(--coral)' }}>{belayCount}</p>
            </div>
            <div className="bf-tile">
              <p className="bf-tile-k">{showCost ? 'AI spend today' : 'AI tokens today'}</p>
              <p className="bf-tile-v" style={{ fontFamily: 'var(--mono)' }}>
                {members.length === 0 ? '—' : showCost ? fmtUSD(spendToday) : fmtTokens(tokensToday)}
              </p>
            </div>
          </div>
        </div>
      </div>

      {/* Needs you now — the queue the pulses point at. Hover a row and the
          field dims to the people it's about; the tick is the same
          mark-handled the Overview records. */}
      <div className="card bf-rail">
        <div className="md-sec-title" style={{ marginBottom: 10 }}>{allClear ? 'All clear' : 'Needs you now'}</div>

        {allClear && (
          <div className="ts-allclear" style={{ marginTop: 0 }}>
            <CheckCircle2 size={16} className="ts-allclear-icon" />
            <p>Nothing needs you — no blockers, no findings. The field is just the team working.</p>
          </div>
        )}

        {!signals && !allClear && rail.length === 0 && (
          <p style={{ margin: 0, fontSize: 12.5, lineHeight: 1.55, color: 'var(--text-faint)' }}>
            Findings appear once a team digest exists — open Overview to generate one, then this
            rail ranks what to act on and lights up who it's about.
          </p>
        )}

        <div className="ts-list">
          {rail.slice(0, 8).map((row) => (
            <div
              key={row.key}
              className={'ts-ins bf-railrow ' + (row.insight ? (INSIGHT_TONE[row.insight.kind] || 'ts-ins--calm') : 'ts-ins--danger')}
              role={row.memberIds.length ? 'button' : undefined}
              tabIndex={row.memberIds.length ? 0 : undefined}
              onMouseEnter={() => setFocusIds(row.memberIds.length ? row.memberIds : null)}
              onMouseLeave={() => setFocusIds(null)}
              onClick={() => { if (row.memberIds[0]) onSelect?.({ id: row.memberIds[0] }); }}
              onKeyDown={(e) => {
                if ((e.key === 'Enter' || e.key === ' ') && row.memberIds[0]) {
                  e.preventDefault();
                  onSelect?.({ id: row.memberIds[0] });
                }
              }}
            >
              {row.insight
                ? insightIcon(row.insight.kind, row.insight.severity)
                : <span aria-hidden style={{ flexShrink: 0, marginTop: 4, width: 9, height: 9, borderRadius: '50%', background: 'var(--coral)' }} />}
              <div className="ts-ins-body">
                <div className="ts-ins-title">{row.title}</div>
                {row.detail && <div className="ts-ins-detail">{row.detail}</div>}
                {row.action && <div className="ts-ins-detail" style={{ color: 'var(--text-dim)' }}>→ {row.action}</div>}
              </div>
              {row.insight && (
                <button
                  className="ts-tick"
                  onClick={(e) => { e.stopPropagation(); markHandled(row.insight); }}
                  title={row.insight.kind === 'unacknowledged-win' ? 'Mark as acknowledged' : 'Mark as handled'}
                  aria-label="Mark as handled"
                >
                  <Check size={12} />
                </button>
              )}
            </div>
          ))}
        </div>

        {rail.length > 8 && (
          <p style={{ margin: '10px 0 0', fontSize: 11, color: 'var(--text-faint)' }}>
            +{rail.length - 8} more on the Overview page.
          </p>
        )}
      </div>
      </div>

      {/* Floating member card, following the cursor */}
      {hover && cursor && (
        <div
          className="tooltip"
          style={{
            position: 'fixed', zIndex: 50, width: 248, pointerEvents: 'none',
            left: Math.max(8, Math.min(cursor.x + 14, window.innerWidth - 256)),
            top: Math.max(8, Math.min(cursor.y + 16, window.innerHeight - 190)),
          }}
        >
          <div className="tt-b" style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
            <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {hover.m.name}
            </span>
            {hover.m.team && (
              <span
                style={{
                  marginLeft: 'auto', flexShrink: 0, fontSize: 10, padding: '1px 6px', borderRadius: 5,
                  background: `color-mix(in srgb, ${hover.m.teamColor} 20%, transparent)`,
                  color: hover.m.teamColor,
                }}
              >
                {hover.m.team}
              </span>
            )}
          </div>
          <div style={{ fontSize: 11.5, fontWeight: 600, color: hover.m.statusColor || 'var(--text-dim)' }}>
            {hover.m.statusLabel}
            {hover.m.blocked && hover.m.reason ? ` — ${hover.m.reason}` : ''}
          </div>
          {hover.m.work && (
            <div className="tt-row" style={{ marginTop: 4, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {hover.m.work}
            </div>
          )}
          {signals && (() => {
            const facts = signals.facts.get(hover.m.id);
            const uncovered = !signals.covered.has(hover.m.id);
            const line = facts
              ? [
                  facts.shipped ? `${facts.shipped} shipped` : '',
                  facts.doing ? `${facts.doing} in motion` : '',
                  facts.blocked ? `${facts.blocked} blocked` : '',
                ].filter(Boolean).join(' · ')
              : '';
            return (
              <div className="tt-row" style={{ marginTop: 6 }}>
                {signals.windowLabel} · {uncovered ? 'no report in this digest yet' : line || 'no work items'}
              </div>
            );
          })()}
          {((signals && signals.insightsBy.get(hover.m.id)) || []).slice(0, 2).map((i) => (
            <div key={i.key} className="tt-row" style={{ display: 'flex', alignItems: 'flex-start', gap: 6, marginTop: 4 }}>
              <span aria-hidden style={{ flexShrink: 0, marginTop: 4, width: 7, height: 7, borderRadius: '50%', background: TONE_COLOR[insightTone(i.kind)] }} />
              <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{i.title}</span>
            </div>
          ))}
          {onSelect && (
            <div className="tt-row" style={{ marginTop: 6, color: 'var(--text-faint)' }}>Click for analytics</div>
          )}
        </div>
      )}
    </>
  );
}
