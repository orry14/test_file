import React, { useMemo, useState } from 'react';
import { Check, CheckCircle2 } from 'lucide-react';
import { fmtUSD, fmtTokens } from '../lib/aggregate.js';
import { useShowCost } from '../lib/cost.js';
import { INSIGHT_TONE, insightIcon } from './TeamStory.jsx';
import mountain from '../assets/mountain.webp';

// The Climb — the org drawn as a wall: one rope per team hanging from the
// summit ridge, one climber per member on their team's rope, wired by the
// relationships the synced team snapshot actually carries: shared teams,
// reporting lines (managerId) and shared blocked state. A port of the web
// app's ClimbField.tsx + Climb.tsx onto Ropeteam's own data and theme tokens:
// plain SVG over the mountain image, no chart library, no new dependency.
//
// Every position is seeded from the member id, so the same people land in the
// same place on every render (a poll landing mid-hover doesn't reshuffle the
// wall, and a strict-mode double render draws the identical wall).
//
// `members` is the shape App.jsx's ClimbWindow derives from the team snapshot —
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

/* ------------------------------------------------------------------ wall */

// The mountain fills the viewBox edge to edge; its alpha fade lets the page
// background show through at the base, so it reads the same on both themes.
const VB_W = 900;
const VB_H = 640;
const IMG_Y = 24;
const IMG_H = 591; // 900 / (1548 / 1016), the image's own aspect

// Summit ridge sampled as (x, y) fractions of the image — every rope anchors
// where the wall's top edge actually is at its x. Sampled against the DARK
// theme, where the image's soft alpha edge vanishes into the background and
// the visible lip sits lower than the geometric one — anchoring to the
// geometric edge left outer ropes floating in the dark.
const RIDGE = [
  [0.10, 0.46], [0.14, 0.32], [0.20, 0.20], [0.27, 0.165], [0.36, 0.14],
  [0.44, 0.12], [0.52, 0.115], [0.60, 0.125], [0.68, 0.14], [0.76, 0.165],
  [0.82, 0.19], [0.87, 0.26], [0.90, 0.46],
];

const ridgeY = (x) => {
  const fx = x / VB_W;
  for (let i = 1; i < RIDGE.length; i++) {
    if (fx <= RIDGE[i][0]) {
      const [x0, y0] = RIDGE[i - 1];
      const [x1, y1] = RIDGE[i];
      const t = Math.min(1, Math.max(0, (fx - x0) / (x1 - x0)));
      return IMG_Y + (y0 + (y1 - y0) * t) * IMG_H;
    }
  }
  return IMG_Y + 0.42 * IMG_H;
};

// Routes hang between these bounds — the wall's climbable face.
const FACE_X0 = 189;
const FACE_X1 = 702;
// Climbers stop above the fade; ropes run a little further into it.
const MEMBER_BOTTOM = IMG_Y + IMG_H * 0.72;
const ROPE_BOTTOM = IMG_Y + IMG_H * 0.82;
// Anchors sit just below the lip, not on the edge itself.
const ANCHOR_DROP = 8;
// Climbers per rope before a team gets a second route in its colour.
const ROPE_CAP = 6;
// Named project routes the wall carries — the long tail of solo folders
// collapses into one quiet rope instead of a forest of one-person ropes.
const MAX_PROJECT_ROPES = 8;
const OTHER_ROPE = 'everything else';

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

// A rope's spine: anchored on the ridge, wobbling gently on the way down.
const ropePoints = (x, topY, key) => {
  const rnd = mulberry32(hashId(key));
  const steps = 5;
  const pts = [];
  for (let i = 0; i <= steps; i++) {
    const y = topY + ((ROPE_BOTTOM - topY) * i) / steps;
    pts.push([i === 0 ? x : x + (rnd() - 0.5) * 18, y]);
  }
  return pts;
};

// Where the rope is at a given height — climbers sit ON the line.
const ropeXAt = (pts, y) => {
  for (let i = 1; i < pts.length; i++) {
    if (y <= pts[i][1]) {
      const t = (y - pts[i - 1][1]) / (pts[i][1] - pts[i - 1][1] || 1);
      return pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * t;
    }
  }
  return pts[pts.length - 1][0];
};

// Smooth open path through the spine — quadratics to segment midpoints.
const ropePath = (pts) => {
  let d = `M ${pts[0][0].toFixed(1)} ${pts[0][1].toFixed(1)}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const mx = (pts[i][0] + pts[i + 1][0]) / 2;
    const my = (pts[i][1] + pts[i + 1][1]) / 2;
    d += ` Q ${pts[i][0].toFixed(1)} ${pts[i][1].toFixed(1)} ${mx.toFixed(1)} ${my.toFixed(1)}`;
  }
  const last = pts[pts.length - 1];
  d += ` L ${last[0].toFixed(1)} ${last[1].toFixed(1)}`;
  return d;
};

// The rope itself: anchored on the ridge, clipped at every climber, slack in
// between — each span bows a few px off the straight line so it reads as
// rope, not as a plotted polyline.
const ropeSagPath = (pts, key) => {
  const rnd = mulberry32(hashId(key));
  let d = `M ${pts[0][0].toFixed(1)} ${pts[0][1].toFixed(1)}`;
  for (let i = 1; i < pts.length; i++) {
    const [x0, y0] = pts[i - 1];
    const [x1, y1] = pts[i];
    const span = Math.hypot(x1 - x0, y1 - y0) || 1;
    const sag = Math.min(11, 4 + span * 0.08) * (rnd() < 0.5 ? -1 : 1);
    const px = -(y1 - y0) / span;
    const py = (x1 - x0) / span;
    // Perpendicular bow plus a small downward lean — gravity, not geometry.
    const cx = (x0 + x1) / 2 + px * sag;
    const cy = (y0 + y1) / 2 + py * sag + 2;
    d += ` Q ${cx.toFixed(1)} ${cy.toFixed(1)} ${x1.toFixed(1)} ${y1.toFixed(1)}`;
  }
  return d;
};

const agoLabel = (iso) => {
  if (!iso) return '';
  const m = Math.max(1, Math.round((Date.now() - Date.parse(iso)) / 60000));
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.round(h / 24)}d ago`;
};

// Faint stand-in routes for the empty state — fixed seeds, so the empty wall
// is the same empty wall every time.
const PLACEHOLDER_ROPES = (() => {
  const out = [];
  for (let i = 0; i < 6; i++) {
    const x = FACE_X0 + ((i + 0.5) / 6) * (FACE_X1 - FACE_X0);
    const topY = ridgeY(x) + ANCHOR_DROP;
    const pts = ropePoints(x, topY, `placeholder-${i}`);
    const dots = [];
    for (let k = 0; k < 4; k++) {
      const y = topY + 40 + ((k + 0.5) / 4) * (MEMBER_BOTTOM - topY - 60);
      dots.push({ x: ropeXAt(pts, y), y });
    }
    out.push({ pts, dots });
  }
  return out;
})();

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
@keyframes cf-dash { to { stroke-dashoffset: -56; } }
.cf-edge { animation: cf-dash 5s linear infinite; }
@keyframes cf-pulse {
  0%, 100% { opacity: 0.9; transform: scale(1); }
  50% { opacity: 0.35; transform: scale(1.16); }
}
.cf-belay {
  transform-box: fill-box;
  transform-origin: center;
  animation: cf-pulse 1.8s ease-in-out infinite;
}
.cf-node { transition: opacity 150ms ease; outline: none; }
@media (prefers-reduced-motion: reduce) {
  .cf-edge, .cf-belay { animation: none; }
  .cf-node { transition: none; }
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

export default function ClimbView({ members = [], loading = false, error = null, signals = null, colorFor, onSelect }) {
  const [visible, setVisible] = useState({ work: true, team: false, report: true, belay: true });
  const [hover, setHover] = useState(null);
  const [cursor, setCursor] = useState(null);
  // Members a rail row points at — the wall dims to them while it's hovered.
  const [focusIds, setFocusIds] = useState(null);
  // Findings ticked off this session, hidden ahead of the server's answer.
  const [dismissed, setDismissed] = useState(() => new Set());
  const showCost = useShowCost();

  // With one team the org chart gives the ropes nothing to say, so the wall
  // ropes by each climber's dominant project this week instead.
  const byProject = useMemo(
    () => new Set(members.map((m) => m.team).filter(Boolean)).size <= 1,
    [members],
  );

  const { ropes, placed } = useMemo(() => {
    // Intensity: today's tokens, the same window the cards' TODAY tile reads.
    // Nobody working yet is a flat, quiet wall rather than a faked spread.
    let max = 0;
    for (const m of members) max = Math.max(max, m.tokensToday || 0);

    // One rope per group, big groups split across extra routes in the same
    // colour. Sorted by id inside a group so snapshot order can't move anyone.
    const sorted = [...members].sort((a, b) => String(a.id).localeCompare(String(b.id)));
    const byGroup = new Map();
    if (byProject) {
      const prelim = new Map();
      for (const m of sorted) {
        const p = m.project || 'No project';
        if (!prelim.has(p)) prelim.set(p, []);
        prelim.get(p).push(m);
      }
      // Only the most-climbed routes get named — everything else, including
      // people with no shared work this week, shares one grey rope.
      const keep = new Set(
        [...prelim.entries()]
          .filter(([name]) => name !== 'No project')
          .sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))
          .slice(0, MAX_PROJECT_ROPES)
          .map(([name]) => name),
      );
      for (const [name, list] of prelim) {
        const key = keep.has(name) ? name : OTHER_ROPE;
        byGroup.set(key, (byGroup.get(key) || []).concat(list));
      }
      for (const list of byGroup.values()) list.sort((a, b) => String(a.id).localeCompare(String(b.id)));
    } else {
      for (const m of sorted) {
        const t = m.team || 'No team';
        if (!byGroup.has(t)) byGroup.set(t, []);
        byGroup.get(t).push(m);
      }
    }
    const specs = [];
    for (const t of [...byGroup.keys()].sort((a, b) => a.localeCompare(b))) {
      const list = byGroup.get(t);
      const parts = Math.max(1, Math.ceil(list.length / ROPE_CAP));
      const per = Math.ceil(list.length / parts);
      for (let p = 0; p < parts; p++) specs.push({ team: t, list: list.slice(p * per, (p + 1) * per), part: p });
    }

    const n = specs.length;
    const ropesOut = [];
    const placedOut = [];
    specs.forEach((spec, i) => {
      const x = n === 1 ? (FACE_X0 + FACE_X1) / 2 : FACE_X0 + ((i + 0.5) / n) * (FACE_X1 - FACE_X0);
      const topY = ridgeY(x) + ANCHOR_DROP;
      const key = `${spec.team}:${spec.part}`;
      const pts = ropePoints(x, topY, key);

      // Climbers spaced down the rope with seeded jitter, then a single pass
      // keeps neighbours apart so two big discs can't overlap.
      const top = topY + 26;
      const span = Math.max(40, MEMBER_BOTTOM - top);
      const rows = spec.list.map((m, j) => {
        const intensity = max > 0 ? Math.sqrt((m.tokensToday || 0) / max) : 0;
        // With a digest, size answers "who carried shipped impact this window";
        // without one, fall back to activity so the wall still breathes.
        const r = signals && signals.maxImpact > 0
          ? 13 + 9 * Math.sqrt((signals.facts.get(m.id)?.impact || 0) / signals.maxImpact)
          : 13 + 4 * intensity;
        const rnd = mulberry32(hashId(m.id));
        const y = top + ((j + 0.5) / spec.list.length) * span + (rnd() - 0.5) * 16;
        return { m, y: Math.min(MEMBER_BOTTOM, Math.max(top, y)), r, intensity };
      });
      rows.sort((a, b) => a.y - b.y);
      for (let k = 1; k < rows.length; k++) {
        const need = rows[k - 1].r + rows[k].r + 6;
        if (rows[k].y - rows[k - 1].y < need) rows[k].y = rows[k - 1].y + need;
      }
      const over = rows.length ? rows[rows.length - 1].y - MEMBER_BOTTOM : 0;
      if (over > 0) for (const row of rows) row.y -= over;
      // Anchor, every climber top-to-bottom, then a short loose tail.
      const clips = [[x, topY]];
      for (const row of rows) {
        const rx = ropeXAt(pts, row.y);
        clips.push([rx, row.y]);
        placedOut.push({ m: row.m, x: rx, y: row.y, r: row.r, intensity: row.intensity });
      }
      const lastY = rows.length ? rows[rows.length - 1].y : topY;
      const tailY = Math.min(ROPE_BOTTOM, lastY + 44);
      clips.push([ropeXAt(pts, tailY), tailY]);
      const color = byProject
        ? (colorFor ? colorFor(spec.team === OTHER_ROPE ? '' : spec.team) : 'var(--text-dim)')
        : spec.list[0]?.teamColor || 'var(--text-dim)';
      ropesOut.push({ key, label: spec.team, part: spec.part, color, points: clips });
    });
    return { ropes: ropesOut, placed: placedOut };
  }, [members, signals, byProject, colorFor]);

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

    // Two people stuck on the same team — the loudest signal on the wall.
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

      <div className="cf-grid">
      <div className="card" style={{ position: 'relative', padding: 12 }}>
        <svg
          viewBox={`0 0 ${VB_W} ${VB_H}`}
          role="img"
          aria-label="The Climb — one climber per member on their team's rope, wired by work, reporting and blocker links"
          style={{ display: 'block', width: '100%', height: 'auto', aspectRatio: '900 / 640', userSelect: 'none' }}
        >
          <defs>
            {/* Ropes fade out with the wall instead of dangling over the page. */}
            <linearGradient id="cf-fade" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0.6" stopColor="#fff" stopOpacity="1" />
              <stop offset="0.82" stopColor="#fff" stopOpacity="0" />
            </linearGradient>
            <mask id="cf-rope-fade">
              <rect x="0" y="0" width={VB_W} height={VB_H} fill="url(#cf-fade)" />
            </mask>
          </defs>

          <image
            href={mountain}
            x={0}
            y={IMG_Y}
            width={VB_W}
            height={IMG_H}
            preserveAspectRatio="xMidYMid meet"
          />

          <g mask="url(#cf-rope-fade)">
            {/* Empty / near-empty: faint stand-in routes where the team will hang */}
            {sparse &&
              PLACEHOLDER_ROPES.map((r, i) => (
                <path
                  key={`phr-${i}`}
                  d={ropePath(r.pts)}
                  fill="none"
                  stroke="rgba(255,255,255,0.35)"
                  strokeWidth={2}
                  strokeLinecap="round"
                />
              ))}
            {ropes.map((r) => (
              <path
                key={r.key}
                d={ropeSagPath(r.points, r.key)}
                fill="none"
                strokeWidth={5}
                strokeLinecap="round"
                style={{ stroke: r.color, opacity: 0.85 }}
              />
            ))}
          </g>

          {/* Routes on the codebase get named — a rope means nothing to a
              manager if they can't tell which project it is. Team mode stays
              unlabelled: team colours already appear all over the product. */}
          {byProject &&
            ropes
              .filter((r) => r.part === 0 && r.label !== OTHER_ROPE)
              .map((r, i) => (
                <text
                  key={`rl-${r.key}`}
                  x={r.points[0][0]}
                  y={r.points[0][1] - (i % 2 ? 22 : 9)}
                  textAnchor="middle"
                  fontSize={10.5}
                  fontWeight={600}
                  paintOrder="stroke"
                  strokeWidth={3}
                  style={{ fill: 'var(--text)', stroke: 'var(--bg)', opacity: 0.85 }}
                >
                  {r.label.length > 18 ? `${r.label.slice(0, 17)}…` : r.label}
                </text>
              ))}

          {sparse &&
            PLACEHOLDER_ROPES.flatMap((r, i) =>
              r.dots
                .filter((d) => placed.every((p) => Math.hypot(p.x - d.x, p.y - d.y) > 40))
                .map((d, k) => (
                  <circle
                    key={`ph-${i}-${k}`}
                    cx={d.x}
                    cy={d.y}
                    r={5.5}
                    fill="rgba(255,255,255,0.35)"
                    stroke="rgba(0,0,0,0.15)"
                  />
                )),
            )}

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
                className="cf-edge"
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
            // The wall is a photo, not a flat field — transparency reads as
            // invisible here, not as dim, so quiet is the status dot's job and
            // opacity only barely nods to it.
            const base = p.m.blocked ? 1 : !p.m.active ? 0.85 : 1;
            const clipId = `cf-clip-${String(p.m.id).replace(/[^\w-]/g, '')}`;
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
                className="cf-node"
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
                    <circle className="cf-belay" r={p.r + 3.5} fill="none" stroke="var(--coral)" strokeWidth={1.8} />
                  </>
                )}
                {urgent && (
                  <circle className="cf-belay" r={p.r + 3.5} fill="none" stroke="var(--amber)" strokeWidth={1.6} />
                )}
                {p.m.inSession && !p.m.blocked && !urgent && (
                  <circle r={p.r + 3} fill="none" strokeWidth={1.4} opacity={0.9} style={{ stroke: 'var(--accent)' }} />
                )}
                {/* No report fed the digest — an honest hollow, not a small zero. */}
                {uncovered && !p.m.blocked && !urgent && (
                  <circle r={p.r + 3} fill="none" stroke="rgba(255,255,255,0.5)" strokeWidth={1} strokeDasharray="2.5 4" />
                )}
                {/* Backing disc — cuts the climber out of the rock texture. The
                    ring is theme ink, not team colour: the rope already says the
                    team, and an ink ring is the only one that contrasts the rock
                    in both themes. */}
                <circle r={p.r + 1.5} fill="var(--bg)" opacity={0.9} />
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
                    <circle r={p.r} fill="none" stroke="var(--text)" strokeOpacity={0.95} strokeWidth={1.75} />
                  </>
                ) : (
                  <>
                    <circle r={p.r} fill="var(--bg)" stroke="var(--text)" strokeOpacity={0.95} strokeWidth={1.75} />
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
                  : 'The wall fills in as your team works — no activity yet.'}
            </p>
          </div>
        )}

        {/* Legend + stat tiles: in-flow under the wall, overlaid on the faded
            bottom corners once there's width for it. */}
        <div className="cf-footer">
          <div className="cf-legend">
            <p style={{ margin: 0, fontSize: 11, fontWeight: 600, color: 'var(--text-dim)' }}>Legend</p>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 5, marginTop: 7 }}>
              <span style={{ fontSize: 11, color: 'var(--text-faint)' }}>
                {byProject ? 'Rope = project · this week' : 'Rope = team'}
              </span>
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

          <div className="cf-tiles">
            <div className="cf-tile">
              <p className="cf-tile-k">Active now</p>
              <p className="cf-tile-v">{activeNow}</p>
            </div>
            <div className="cf-tile" style={{ borderColor: 'rgba(255,107,107,0.35)', background: 'rgba(255,107,107,0.10)' }}>
              <p className="cf-tile-k" style={{ color: 'var(--coral)' }}>Needs help</p>
              <p className="cf-tile-v" style={{ color: 'var(--coral)' }}>{belayCount}</p>
            </div>
            <div className="cf-tile">
              <p className="cf-tile-k">{showCost ? 'AI spend today' : 'AI tokens today'}</p>
              <p className="cf-tile-v" style={{ fontFamily: 'var(--mono)' }}>
                {members.length === 0 ? '—' : showCost ? fmtUSD(spendToday) : fmtTokens(tokensToday)}
              </p>
            </div>
          </div>
        </div>
      </div>

      {/* Needs you now — the queue the pulses point at. Hover a row and the
          wall dims to the people it's about; the tick is the same
          mark-handled the Overview records. */}
      <div className="card cf-rail">
        <div className="md-sec-title" style={{ marginBottom: 10 }}>{allClear ? 'All clear' : 'Needs you now'}</div>

        {allClear && (
          <div className="ts-allclear" style={{ marginTop: 0 }}>
            <CheckCircle2 size={16} className="ts-allclear-icon" />
            <p>Nothing needs you — no blockers, no findings. The wall is just the team working.</p>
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
              className={'ts-ins cf-railrow ' + (row.insight ? (INSIGHT_TONE[row.insight.kind] || 'ts-ins--calm') : 'ts-ins--danger')}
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
            position: 'fixed', zIndex: 50, width: 272, pointerEvents: 'none',
            left: Math.max(8, Math.min(cursor.x + 14, window.innerWidth - 280)),
            top: Math.max(8, Math.min(cursor.y + 16, window.innerHeight - 210)),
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
          {hover.m.now && (
            <div className="tt-row" style={{ marginTop: 4 }}>
              <span style={{ color: 'var(--text-faint)' }}>Now · </span>
              {hover.m.now}
            </div>
          )}
          {(hover.m.recent || []).map((s) => (
            <div key={s.id} className="tt-row" style={{ marginTop: 4, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {s.title}
              <span style={{ color: 'var(--text-faint)' }}>
                {s.project ? ` · ${s.project}` : ''}
                {s.endedAt ? ` · ${agoLabel(s.endedAt)}` : ''}
              </span>
            </div>
          ))}
          {!hover.m.now && !(hover.m.recent || []).length && hover.m.work && (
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
