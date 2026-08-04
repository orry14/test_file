import React, { useMemo, useState } from 'react';
import {
  CORAL,
  STATUS_META,
  teamColor,
  type Member,
} from '@components/Dashboard/TeamOverviewGraph';
import { UserAvatar, initialsOf } from '@components/UserAvatar';
import type { OrgNode } from '@data/orgHierarchy';
import type { ApiDevSnapshot, ApiTeamInsight } from '@services/api';
import { cssVar, withAlpha } from '@services/theme';
import mountain from '../../assets/mountain.webp';

/**
 * The Climb field — the org drawn as a wall: one rope per team hanging from
 * the summit ridge, one climber per member on their team's rope, wired by the
 * relationships the data actually carries: shared work (same project this
 * window), teams, reporting lines (managerId), and shared blocked state. Pure
 * SVG over the mountain image, no chart library; every position is seeded
 * from member ids so the same people land in the same place on every render.
 *
 * With a digest present this is the insight layer, not a decoration: climbers
 * are sized by shipped impact, insight findings pin to the people they're
 * about, and a pulse means "look here first".
 */

/** Edge families — each maps to a real relationship, never an invented one. */
export type EdgeKind = 'work' | 'team' | 'report' | 'belay';

export const EDGE_STYLE: Record<EdgeKind, { color: string; label: string }> = {
  work: { color: 'var(--text-muted)', label: 'Worked together' },
  team: { color: 'var(--accent)', label: 'Same team' },
  report: { color: 'rgba(255,255,255,0.5)', label: 'Reporting line' },
  belay: { color: 'var(--belay)', label: 'Shared blocker' },
};

// Resolved hexes — these feed SVG fill/stroke attributes, which can't take var().

const AMBER = cssVar('--color-accent-amber', '#f59e0b');
const GREEN = cssVar('--success', '#57a773');

/** Which way a finding leans — drives the badge colour and the pulse. */
export const insightTone = (kind: ApiTeamInsight['kind']): 'danger' | 'warn' | 'good' | 'calm' => {
  if (kind === 'repeat-blocker' || kind === 'aging-blocker' || kind === 'quiet-risk')
    return 'danger';
  if (kind === 'coverage-gap' || kind === 'systemic-churn' || kind === 'fragmentation')
    return 'warn';
  if (kind === 'knowledge-spread' || kind === 'unacknowledged-win') return 'good';
  return 'calm';
};

const TONE_COLOR: Record<ReturnType<typeof insightTone>, string> = {
  danger: CORAL,
  warn: AMBER,
  good: GREEN,
  calm: 'rgba(255,255,255,0.45)',
};

/** What the digest knows about each person, reshaped for the wall. */
export interface ClimbSignals {
  /** Per-member work-item facts this window; impact = Σ rubric.impact of shipped items. */
  facts: Map<string, { shipped: number; doing: number; blocked: number; impact: number }>;
  insightsBy: Map<string, ApiTeamInsight[]>;
  /** Pairs who touched the same project this window, digest ∪ live sessions. */
  workPairs: { a: string; b: string; projects: string[]; churn: boolean }[];
  /** Members whose reports actually fed the digest — everyone else is "no signal". */
  covered: Set<string>;
  maxImpact: number;
  windowLabel: string;
}

/* ------------------------------------------------------------------ wall */

/** The mountain fills the viewBox edge to edge; its alpha fade lets the page
 *  background show through at the base, so it reads the same on both themes. */
const VB_W = 900;
const VB_H = 640;
const IMG_Y = 24;
const IMG_H = 591; // 900 / (1548 / 1016), the image's own aspect

/** Summit ridge sampled as (x, y) fractions of the image — every rope anchors
 *  where the wall's top edge actually is at its x. Sampled against the DARK
 *  theme, where the image's soft alpha edge vanishes into the background and
 *  the visible lip sits lower than the geometric one — anchoring to the
 *  geometric edge left outer ropes floating in the dark. */
const RIDGE: [number, number][] = [
  [0.10, 0.46], [0.14, 0.32], [0.20, 0.20], [0.27, 0.165], [0.36, 0.14],
  [0.44, 0.12], [0.52, 0.115], [0.60, 0.125], [0.68, 0.14], [0.76, 0.165],
  [0.82, 0.19], [0.87, 0.26], [0.90, 0.46],
];

const ridgeY = (x: number): number => {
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

/** Routes hang between these bounds — the wall's climbable face. */
const FACE_X0 = 189;
const FACE_X1 = 702;
/** Climbers stop above the fade; ropes run a little further into it. */
const MEMBER_BOTTOM = IMG_Y + IMG_H * 0.72;
const ROPE_BOTTOM = IMG_Y + IMG_H * 0.82;
/** Anchors sit just below the lip, not on the edge itself. */
const ANCHOR_DROP = 8;
/** Climbers per rope before a team gets a second route in its colour. */
const ROPE_CAP = 6;
/** Named project routes the wall carries — the long tail of solo folders
 *  collapses into one quiet rope instead of a forest of one-person ropes. */
const MAX_PROJECT_ROPES = 8;
const OTHER_ROPE = 'everything else';

/* ---------------------------------------------------- seeded determinism */

/** FNV-1a — the id-to-seed hash. No Math.random anywhere in this file, so a
 *  strict-mode double render (or a telemetry poll) redraws the same wall. */
const hashId = (s: string): number => {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
};

const mulberry32 = (seed: number) => (): number => {
  seed = (seed + 0x6d2b79f5) >>> 0;
  let t = seed;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

/** A rope's spine: anchored on the ridge, wobbling gently on the way down. */
const ropePoints = (x: number, topY: number, key: string): [number, number][] => {
  const rnd = mulberry32(hashId(key));
  const steps = 5;
  const pts: [number, number][] = [];
  for (let i = 0; i <= steps; i++) {
    const y = topY + ((ROPE_BOTTOM - topY) * i) / steps;
    pts.push([i === 0 ? x : x + (rnd() - 0.5) * 18, y]);
  }
  return pts;
};

/** Where the rope is at a given height — climbers sit ON the line. */
const ropeXAt = (pts: [number, number][], y: number): number => {
  for (let i = 1; i < pts.length; i++) {
    if (y <= pts[i][1]) {
      const t = (y - pts[i - 1][1]) / (pts[i][1] - pts[i - 1][1] || 1);
      return pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * t;
    }
  }
  return pts[pts.length - 1][0];
};

/** Smooth open path through the spine — quadratics to segment midpoints. */
const ropePath = (pts: [number, number][]): string => {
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

/** The rope itself: anchored on the ridge, clipped at every climber, slack in
 *  between — each span bows a few px off the straight line so it reads as
 *  rope, not as a plotted polyline. */
const ropeSagPath = (pts: [number, number][], key: string): string => {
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

const agoLabel = (iso?: string): string => {
  if (!iso) return '';
  const m = Math.max(1, Math.round((Date.now() - Date.parse(iso)) / 60000));
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.round(h / 24)}d ago`;
};

/** Faint stand-in routes for the empty state — fixed seeds, so the empty wall
 *  is the same empty wall every time. */
const PLACEHOLDER_ROPES: { pts: [number, number][]; dots: { x: number; y: number }[] }[] = (() => {
  const out: { pts: [number, number][]; dots: { x: number; y: number }[] }[] = [];
  for (let i = 0; i < 6; i++) {
    const x = FACE_X0 + ((i + 0.5) / 6) * (FACE_X1 - FACE_X0);
    const topY = ridgeY(x) + ANCHOR_DROP;
    const pts = ropePoints(x, topY, `placeholder-${i}`);
    const dots: { x: number; y: number }[] = [];
    for (let k = 0; k < 4; k++) {
      const y = topY + 40 + ((k + 0.5) / 4) * (MEMBER_BOTTOM - topY - 60);
      dots.push({ x: ropeXAt(pts, y), y });
    }
    out.push({ pts, dots });
  }
  return out;
})();

const MAX_EDGES = 60;

interface Placed {
  m: Member;
  x: number;
  y: number;
  r: number;
  /** 0–1, sqrt-compressed share of the busiest member's activity. */
  intensity: number;
  dev?: ApiDevSnapshot;
}

interface Rope {
  key: string;
  /** Team name, or project name when the wall ropes by project. */
  label: string;
  part: number;
  color: string;
  /** Anchor, then every climber top-to-bottom, then a short loose tail. */
  points: [number, number][];
}

interface Edge {
  key: string;
  kind: EdgeKind;
  a: Placed;
  b: Placed;
  weight: number;
}

const edgePath = (e: Edge): string => {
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
@media (prefers-reduced-motion: reduce) {
  .cf-edge, .cf-belay { animation: none; }
}
`;

export interface ClimbFieldProps {
  members: Member[];
  /** The same people as tree nodes — supply team lists + the reporting line. */
  nodes: OrgNode[];
  /** Raw telemetry per user id (real mode) — today's tokens/cost, live session. */
  devices: Record<string, ApiDevSnapshot>;
  /** What a rope means. With one team the org chart gives the ropes nothing to
   *  say, so they group by each climber's dominant project this week instead —
   *  routes on the codebase, and a one-person rope is single-owner risk. */
  ropeBasis: 'team' | 'project';
  /** Which edge families are drawn. */
  visible: Record<EdgeKind, boolean>;
  /** Digest-derived layer — impact sizing, insight badges, work edges. */
  signals?: ClimbSignals | null;
  /** Members a rail row is pointing at — everyone else dims while it's hovered. */
  focusIds?: string[] | null;
  /** Click-through to the member's analytics surface; omit to disable clicks. */
  onSelect?: (m: Member) => void;
}

export const ClimbField: React.FC<ClimbFieldProps> = ({
  members,
  nodes,
  devices,
  ropeBasis,
  visible,
  signals,
  focusIds,
  onSelect,
}) => {
  const [hover, setHover] = useState<Placed | null>(null);
  const [cursor, setCursor] = useState<{ x: number; y: number } | null>(null);

  const { ropes, placed } = useMemo<{ ropes: Rope[]; placed: Placed[] }>(() => {
    // Intensity: today's tokens when a device reports them; the week figure the
    // Member row already carries otherwise (demo mode, or no device enrolled).
    const raw = new Map<string, number>();
    let max = 0;
    for (const m of members) {
      const dev = devices[m.id];
      const v = dev ? (dev.windows?.today?.tokens ?? 0) : m.tokens;
      raw.set(m.id, v);
      if (v > max) max = v;
    }

    // One rope per group, big groups split across extra routes in the same
    // colour. Sorted by id inside a group so member order can't move anyone.
    // The group is the team — or, when the org chart is a single bucket, the
    // climber's dominant shared project this week (by tokens; never private).
    const weekAgo = Date.now() - 7 * 86_400_000;
    const projectOf = (m: Member): string => {
      const totals = new Map<string, number>();
      for (const s of devices[m.id]?.sessions ?? []) {
        if (s.private || !s.project) continue;
        const ts = Date.parse(s.endedAt ?? s.startedAt ?? '');
        if (!Number.isFinite(ts) || ts < weekAgo) continue;
        totals.set(s.project, (totals.get(s.project) ?? 0) + (s.tokens?.total ?? 0) + 1);
      }
      let best = '';
      let bestV = -1;
      for (const [name, v] of [...totals.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
        if (v > bestV) {
          best = name;
          bestV = v;
        }
      }
      return best || 'No project';
    };
    const ropeColor = (group: string): string =>
      teamColor(group === OTHER_ROPE ? '' : group);

    const sorted = [...members].sort((a, b) => a.id.localeCompare(b.id));
    const byGroup = new Map<string, Member[]>();
    if (ropeBasis === 'project') {
      const prelim = new Map<string, Member[]>();
      for (const m of sorted) {
        const p = projectOf(m);
        const list = prelim.get(p) ?? [];
        list.push(m);
        prelim.set(p, list);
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
        byGroup.set(key, (byGroup.get(key) ?? []).concat(list));
      }
      for (const list of byGroup.values()) list.sort((a, b) => a.id.localeCompare(b.id));
    } else {
      for (const m of sorted) {
        const t = m.team || 'No team';
        const list = byGroup.get(t) ?? [];
        list.push(m);
        byGroup.set(t, list);
      }
    }
    const specs: { team: string; list: Member[]; part: number }[] = [];
    for (const t of [...byGroup.keys()].sort((a, b) => a.localeCompare(b))) {
      const list = byGroup.get(t) as Member[];
      const parts = Math.max(1, Math.ceil(list.length / ROPE_CAP));
      const per = Math.ceil(list.length / parts);
      for (let p = 0; p < parts; p++)
        specs.push({ team: t, list: list.slice(p * per, (p + 1) * per), part: p });
    }

    const n = specs.length;
    const ropesOut: Rope[] = [];
    const placedOut: Placed[] = [];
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
        const intensity = max > 0 ? Math.sqrt((raw.get(m.id) ?? 0) / max) : 0;
        // With a digest, size answers "who carried shipped impact this window";
        // without one, fall back to activity so the wall still breathes.
        const r =
          signals && signals.maxImpact > 0
            ? 13 + 9 * Math.sqrt((signals.facts.get(m.id)?.impact ?? 0) / signals.maxImpact)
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
      const clips: [number, number][] = [[x, topY]];
      for (const row of rows) {
        const rx = ropeXAt(pts, row.y);
        clips.push([rx, row.y]);
        placedOut.push({
          m: row.m,
          x: rx,
          y: row.y,
          r: row.r,
          intensity: row.intensity,
          dev: devices[row.m.id],
        });
      }
      // A little excess rope past the last climber, into the fade.
      const lastY = rows.length ? rows[rows.length - 1].y : topY;
      const tailY = Math.min(ROPE_BOTTOM, lastY + 44);
      clips.push([ropeXAt(pts, tailY), tailY]);
      ropesOut.push({
        key,
        label: spec.team,
        part: spec.part,
        color: ropeColor(spec.team),
        points: clips,
      });
    });
    return { ropes: ropesOut, placed: placedOut };
  }, [members, devices, signals, ropeBasis]);

  const edges = useMemo<Edge[]>(() => {
    const at = new Map(placed.map((p) => [p.m.id, p]));
    const nodeOf = new Map(nodes.map((n) => [n.id, n]));
    const out = new Map<string, Edge>();
    const add = (kind: EdgeKind, a: Placed | undefined, b: Placed | undefined, weight: number) => {
      if (!a || !b || a.m.id === b.m.id) return;
      const [lo, hi] = a.m.id < b.m.id ? [a.m.id, b.m.id] : [b.m.id, a.m.id];
      const key = `${kind}:${lo}:${hi}`;
      if (!out.has(key)) out.set(key, { key, kind, a, b, weight });
    };

    // Worked together — same project this window. The collision signal: two
    // people in one area either share context or are about to trip over each
    // other, and both are worth seeing. Weighted above everything but blockers.
    for (const pair of signals?.workPairs ?? []) {
      add('work', at.get(pair.a), at.get(pair.b), 2 + pair.projects.length + (pair.churn ? 1 : 0));
    }
    const teamsOf = (p: Placed): string[] => {
      const n = nodeOf.get(p.m.id);
      return n && n.teams.length ? n.teams : [p.m.team];
    };

    // Same team — chained by activity so a team reads as a thread, not a hairball.
    const byTeam = new Map<string, Placed[]>();
    for (const p of placed) {
      for (const t of teamsOf(p)) {
        if (!t || t === 'No team') continue;
        const list = byTeam.get(t) ?? [];
        list.push(p);
        byTeam.set(t, list);
      }
    }
    for (const list of byTeam.values()) {
      const sorted = [...list].sort(
        (x, y) => y.intensity - x.intensity || x.m.id.localeCompare(y.m.id),
      );
      for (let i = 0; i + 1 < sorted.length; i++)
        add('team', sorted[i], sorted[i + 1], 0.5 + sorted[i].intensity + sorted[i + 1].intensity);
    }

    // Reporting lines — managerId only, the same rule the org tree lives by.
    for (const p of placed) {
      const parent = nodeOf.get(p.m.id)?.parentId;
      if (parent) add('report', p, at.get(parent), 1.5 + p.intensity);
    }

    // Two people stuck on the same team — the loudest signal on the wall.
    const blocked = placed.filter((p) => p.m.blocked);
    for (let i = 0; i < blocked.length; i++) {
      for (let j = i + 1; j < blocked.length; j++) {
        const shared = new Set(teamsOf(blocked[j]));
        if (teamsOf(blocked[i]).some((t) => t && t !== 'No team' && shared.has(t)))
          add('belay', blocked[i], blocked[j], 3);
      }
    }

    return [...out.values()]
      .filter((e) => visible[e.kind])
      .sort((x, y) => y.weight - x.weight)
      .slice(0, MAX_EDGES);
  }, [placed, nodes, visible, signals]);

  // Everyone one edge away from the hovered node — they stay lit, the rest
  // dim. A rail row being hovered (focusIds) wins over in-field hover: the
  // manager is asking "who is this finding about".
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

  const sparse = placed.length < 3;

  return (
    <div className="relative">
      <style>{FIELD_CSS}</style>
      <svg
        viewBox={`0 0 ${VB_W} ${VB_H}`}
        role="img"
        aria-label="The Climb — one climber per member on their team's rope, wired by work, reporting and blocker links"
        className="block h-auto w-full select-none"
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

        {/* Routes on the codebase get named — a rope means nothing to a manager
            if they can't tell which project it is. Team mode stays unlabelled:
            team colours already appear all over the product. */}
        {ropeBasis === 'project' &&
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
                style={{
                  fill: 'var(--color-text-primary, #EEF0F8)',
                  stroke: 'var(--color-background, #06070F)',
                  opacity: 0.85,
                }}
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
          const base =
            e.kind === 'work' ? 0.55 : e.kind === 'team' ? 0.5 : e.kind === 'report' ? 0.35 : 0.7;
          // A shared project that's churning is the overlap most worth a look.
          const churn =
            e.kind === 'work' &&
            (signals?.workPairs ?? []).some(
              (p) =>
                p.churn &&
                ((p.a === e.a.m.id && p.b === e.b.m.id) || (p.a === e.b.m.id && p.b === e.a.m.id)),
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
                stroke: churn ? AMBER : EDGE_STYLE[e.kind].color,
                strokeWidth: mine ? 1.6 : 1.1,
                opacity: hover ? (mine ? 0.95 : 0.15) : base,
              }}
            />
          );
        })}

        {placed.map((p) => {
          const meta = STATUS_META[p.m.status];
          const dimmed = linked !== null && !linked.has(p.m.id);
          // The wall is a photo, not a flat field — transparency reads as
          // invisible here, not as dim, so quiet is the status dot's job and
          // opacity only barely nods to it.
          const base = p.m.blocked ? 1 : p.m.status === 'idle' ? 0.85 : 1;
          const inSession = p.dev?.live != null || (!p.dev && p.m.status === 'in-progress');
          const clipId = `cf-clip-${p.m.id}`;
          const pinned = signals?.insightsBy.get(p.m.id) ?? [];
          // Badge takes the worst tone pinned to this person; the pulse means
          // "look here first" — blocked, or a high-severity finding.
          const worst =
            ['danger', 'warn', 'calm', 'good'].find((t) =>
              pinned.some((i) => insightTone(i.kind) === t),
            ) ?? null;
          const urgent = !p.m.blocked && pinned.some((i) => i.severity === 'high');
          const uncovered = signals != null && !signals.covered.has(p.m.id);
          return (
            <g
              key={p.m.id}
              transform={`translate(${p.x.toFixed(1)} ${p.y.toFixed(1)})`}
              opacity={dimmed ? 0.2 : base}
              className={onSelect ? 'cursor-pointer' : undefined}
              role={onSelect ? 'button' : undefined}
              tabIndex={onSelect ? 0 : undefined}
              aria-label={`${p.m.name} — ${meta.label}`}
              style={{ outline: 'none', transition: 'opacity 150ms ease' }}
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
                  <circle r={p.r + 7} fill={CORAL} opacity={0.14} />
                  <circle
                    className="cf-belay"
                    r={p.r + 3.5}
                    fill="none"
                    stroke={CORAL}
                    strokeWidth={1.8}
                  />
                </>
              )}
              {urgent && (
                <circle
                  className="cf-belay"
                  r={p.r + 3.5}
                  fill="none"
                  stroke={AMBER}
                  strokeWidth={1.6}
                />
              )}
              {inSession && !p.m.blocked && !urgent && (
                <circle
                  r={p.r + 3}
                  fill="none"
                  strokeWidth={1.4}
                  opacity={0.9}
                  style={{ stroke: 'var(--accent)' }}
                />
              )}
              {/* No report fed the digest — an honest hollow, not a small zero. */}
              {uncovered && !p.m.blocked && !urgent && (
                <circle
                  r={p.r + 3}
                  fill="none"
                  stroke="rgba(255,255,255,0.5)"
                  strokeWidth={1}
                  strokeDasharray="2.5 4"
                />
              )}
              {/* Backing disc — cuts the climber out of the rock texture. The
                  ring is theme ink, not team colour: the rope already says the
                  team, and an ink ring is the only one that contrasts the rock
                  in both themes. */}
              <circle r={p.r + 1.5} fill="var(--color-background, #06070F)" opacity={0.9} />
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
                  <circle
                    r={p.r}
                    fill="none"
                    stroke="var(--color-text-primary, #EEF0F8)"
                    strokeOpacity={0.95}
                    strokeWidth={1.75}
                  />
                </>
              ) : (
                <>
                  <circle
                    r={p.r}
                    fill="var(--color-card-elevated, #10131E)"
                    stroke="var(--color-text-primary, #EEF0F8)"
                    strokeOpacity={0.95}
                    strokeWidth={1.75}
                  />
                  <text
                    textAnchor="middle"
                    dominantBaseline="central"
                    fontSize={Math.max(8, p.r * 0.68)}
                    fontWeight={600}
                    fill="var(--color-text-primary, #EEF0F8)"
                  >
                    {initialsOf(p.m.name)}
                  </text>
                </>
              )}
              {/* Status dot — colour straight from the shared STATUS_META */}
              <circle
                cx={p.r * 0.72}
                cy={p.r * 0.72}
                r={3}
                fill={meta.color}
                stroke="var(--color-background, #06070F)"
                strokeWidth={1}
              />
              {/* Insight badge — worst tone pinned here, with a count past one */}
              {worst && (
                <g transform={`translate(${(-p.r * 0.72).toFixed(1)} ${(-p.r * 0.72).toFixed(1)})`}>
                  <circle
                    r={pinned.length > 1 ? 6 : 4}
                    fill={TONE_COLOR[worst as keyof typeof TONE_COLOR]}
                    stroke="var(--color-background, #06070F)"
                    strokeWidth={1.2}
                  />
                  {pinned.length > 1 && (
                    <text
                      textAnchor="middle"
                      dominantBaseline="central"
                      fontSize={7.5}
                      fontWeight={700}
                      fill="var(--color-background, #06070F)"
                    >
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
        <div className="pointer-events-none absolute inset-0 grid place-items-center p-6">
          <p className="max-w-sm text-center n-p3 leading-snug text-text-muted">
            The wall fills in as your team works — install the desktop app to put them on it.
          </p>
        </div>
      )}

      {/* Floating member card, following the cursor */}
      {hover &&
        cursor &&
        (() => {
          const W = 272;
          const left = Math.max(8, Math.min(cursor.x + 14, window.innerWidth - W - 8));
          const top = Math.max(8, Math.min(cursor.y + 16, window.innerHeight - 240));
          const meta = STATUS_META[hover.m.status];
          const facts = signals?.facts.get(hover.m.id);
          const pinned = (signals?.insightsBy.get(hover.m.id) ?? []).slice(0, 2);
          const uncovered = signals != null && !signals.covered.has(hover.m.id);
          // What they're actually climbing on: the live sitting first, then the
          // newest shared sessions — same fields the Team cards narrate.
          const live = hover.dev && hover.dev.status !== 'away' ? hover.dev.live : null;
          const recent = [...(hover.dev?.sessions ?? [])]
            .filter((s) => !s.private && (s.title || s.description))
            .sort((a, b) => (b.endedAt ?? '').localeCompare(a.endedAt ?? ''))
            .slice(0, 2);
          const factLine = facts
            ? [
                facts.shipped ? `${facts.shipped} shipped` : '',
                facts.doing ? `${facts.doing} in motion` : '',
                facts.blocked ? `${facts.blocked} blocked` : '',
              ]
                .filter(Boolean)
                .join(' · ')
            : '';
          return (
            <div
              className="glass-dropdown pointer-events-none fixed z-50 rounded-xl p-3.5"
              style={{ width: W, left, top }}
            >
              <div className="flex items-center gap-2">
                <UserAvatar name={hover.m.name} avatarUrl={hover.m.avatarUrl} size={28} />
                <span className="min-w-0 truncate n-p3-medium text-text-primary">
                  {hover.m.name}
                </span>
                <span
                  className="ml-auto shrink-0 rounded-md px-2 py-0.5 text-[11px] font-medium leading-none"
                  style={{
                    background: withAlpha(teamColor(hover.m.team), 0.13),
                    color: teamColor(hover.m.team),
                  }}
                >
                  {hover.m.team}
                </span>
              </div>
              <p className="mt-2 n-label-medium" style={{ color: meta.color }}>
                {meta.label}
                {hover.m.blocked && hover.m.reason ? ` — ${hover.m.reason}` : ''}
              </p>
              {live?.text?.trim() && (
                <p className="mt-1.5 line-clamp-2 n-label-regular text-text-secondary">
                  <span className="text-text-muted">Now · </span>
                  {live.text.trim()}
                </p>
              )}
              {recent.map((s) => (
                <p key={s.sessionId} className="mt-1 line-clamp-1 n-label-regular text-text-secondary">
                  {s.title || s.description}
                  <span className="text-text-muted">
                    {s.project ? ` · ${s.project}` : ''}
                    {s.endedAt ? ` · ${agoLabel(s.endedAt)}` : ''}
                  </span>
                </p>
              ))}
              {!live?.text?.trim() && recent.length === 0 && hover.m.work && (
                <p className="mt-1.5 line-clamp-2 n-label-regular text-text-secondary">
                  {hover.m.work}
                </p>
              )}
              {signals && (
                <p className="mt-2 n-label-regular text-text-muted">
                  {signals.windowLabel} ·{' '}
                  {uncovered ? 'no report in this digest yet' : factLine || 'no work items'}
                </p>
              )}
              {pinned.map((i) => (
                <p key={i.key} className="mt-1.5 flex items-start gap-1.5 n-label-regular">
                  <span
                    className="mt-1 inline-block h-2 w-2 shrink-0 rounded-full"
                    style={{ background: TONE_COLOR[insightTone(i.kind)] }}
                  />
                  <span className="min-w-0 truncate text-text-secondary">{i.title}</span>
                </p>
              ))}
              {onSelect && (
                <p className="mt-2 n-label-regular text-text-muted">Click for analytics</p>
              )}
            </div>
          );
        })()}
    </div>
  );
};

export default ClimbField;
