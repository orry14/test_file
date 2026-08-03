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

/**
 * The Team Brain field — the org drawn as a brain-shaped constellation of
 * member nodes, wired by the relationships the data actually carries: shared
 * work (same project this window), teams, reporting lines (managerId), and
 * shared blocked state. Pure SVG, no chart library; every position is seeded
 * from member ids so the same people land in the same place on every render.
 *
 * With a digest present this is the insight layer, not a decoration: nodes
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
const cssVar = (name: string, fallback: string): string =>
  (typeof document !== 'undefined'
    ? getComputedStyle(document.documentElement).getPropertyValue(name).trim()
    : '') || fallback;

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

/** What the digest knows about each person, reshaped for the field. */
export interface BrainSignals {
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

/** Same shape TeamAnalytics prints for its Spend tiles. */
export const fmtUsd = (n: number): string => `$${(n || 0).toFixed(2)}`;

/* ------------------------------------------------------------- silhouette */

/** Anchor points of a side-profile brain (facing left), 900×640 viewBox.
 *  Smoothed below with a closed Catmull-Rom pass — the same curve feeds both
 *  the drawn path and the polygon the layout tests against, so a node can
 *  never sit outside the line it appears to live in. */
const OUTLINE: [number, number][] = [
  [163, 300], [172, 214], [222, 138], [315, 86], [432, 60], [556, 58],
  [668, 84], [762, 136], [824, 214], [848, 306], [836, 396], [790, 462],
  [800, 512], [752, 556], [668, 566], [610, 536], [520, 542], [416, 528],
  [312, 520], [232, 488], [176, 420], [152, 356],
];

const cubic = (p0: number, c1: number, c2: number, p1: number, t: number): number => {
  const u = 1 - t;
  return u * u * u * p0 + 3 * u * u * t * c1 + 3 * u * t * t * c2 + t * t * t * p1;
};

const { OUTLINE_PATH, POLY } = (() => {
  const n = OUTLINE.length;
  let d = `M ${OUTLINE[0][0]} ${OUTLINE[0][1]}`;
  const poly: [number, number][] = [];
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

/** Field centroid + sampling box — hand-set to the silhouette above. */
const CX = 495;
const CY = 315;
const BB = { x0: 150, y0: 55, x1: 850, y1: 570 };

const inPoly = (x: number, y: number): boolean => {
  let inside = false;
  for (let i = 0, j = POLY.length - 1; i < POLY.length; j = i++) {
    const [xi, yi] = POLY[i];
    const [xj, yj] = POLY[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
};

/** Inside the silhouette with room for a disc of radius m — approximated by
 *  testing the centre plus the four cardinal rim points. */
const insideWithMargin = (x: number, y: number, m: number): boolean =>
  inPoly(x, y) && inPoly(x - m, y) && inPoly(x + m, y) && inPoly(x, y - m) && inPoly(x, y + m);

/* ---------------------------------------------------- seeded determinism */

/** FNV-1a — the id-to-seed hash. No Math.random anywhere in this file, so a
 *  strict-mode double render (or a telemetry poll) redraws the same brain. */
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

/** Nudge a point back inside the field: keep it, walk it toward the centroid,
 *  or give up and stay where it already legally was. */
const clampInside = (
  x: number,
  y: number,
  m: number,
  fx: number,
  fy: number,
): [number, number] => {
  if (insideWithMargin(x, y, m)) return [x, y];
  for (let t = 0.1; t <= 1.001; t += 0.1) {
    const nx = x + (CX - x) * t;
    const ny = y + (CY - y) * t;
    if (insideWithMargin(nx, ny, m)) return [nx, ny];
  }
  return [fx, fy];
};

/** Faint stand-in dots for the empty state — fixed seeds, so the empty brain
 *  is the same empty brain every time. */
const PLACEHOLDERS: { x: number; y: number }[] = (() => {
  const out: { x: number; y: number }[] = [];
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

interface Placed {
  m: Member;
  x: number;
  y: number;
  r: number;
  /** 0–1, sqrt-compressed share of the busiest member's activity. */
  intensity: number;
  dev?: ApiDevSnapshot;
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
@media (prefers-reduced-motion: reduce) {
  .bf-edge, .bf-belay { animation: none; }
}
`;

export interface BrainFieldProps {
  members: Member[];
  /** The same people as tree nodes — supply team lists + the reporting line. */
  nodes: OrgNode[];
  /** Raw telemetry per user id (real mode) — today's tokens/cost, live session. */
  devices: Record<string, ApiDevSnapshot>;
  /** Which edge families are drawn. */
  visible: Record<EdgeKind, boolean>;
  /** Digest-derived layer — impact sizing, insight badges, work edges. */
  signals?: BrainSignals | null;
  /** Members a rail row is pointing at — everyone else dims while it's hovered. */
  focusIds?: string[] | null;
  /** Click-through to the member's analytics surface; omit to disable clicks. */
  onSelect?: (m: Member) => void;
}

export const BrainField: React.FC<BrainFieldProps> = ({
  members,
  nodes,
  devices,
  visible,
  signals,
  focusIds,
  onSelect,
}) => {
  const [hover, setHover] = useState<Placed | null>(null);
  const [cursor, setCursor] = useState<{ x: number; y: number } | null>(null);

  const placed = useMemo<Placed[]>(() => {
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

    // Seeded rejection sampling — sorted by id so member order can't move anyone.
    const list = [...members]
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((m) => {
        const intensity = max > 0 ? Math.sqrt((raw.get(m.id) ?? 0) / max) : 0;
        // With a digest, size answers "who carried shipped impact this window";
        // without one, fall back to activity so the field still breathes.
        const r =
          signals && signals.maxImpact > 0
            ? 10 + 8 * Math.sqrt((signals.facts.get(m.id)?.impact ?? 0) / signals.maxImpact)
            : 10 + 4 * intensity;
        const rnd = mulberry32(hashId(m.id));
        let x = CX;
        let y = CY;
        for (let i = 0; i < 240; i++) {
          const cx = BB.x0 + rnd() * (BB.x1 - BB.x0);
          const cy = BB.y0 + rnd() * (BB.y1 - BB.y0);
          if (insideWithMargin(cx, cy, r + MARGIN)) {
            x = cx;
            y = cy;
            break;
          }
        }
        return { m, x, y, r, intensity, dev: devices[m.id] };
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
            const ang = ((hashId(a.m.id + b.m.id) % 360) * Math.PI) / 180;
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
  }, [members, devices, signals]);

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

    // Two people stuck on the same team — the loudest signal in the field.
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
        viewBox="0 0 900 640"
        role="img"
        aria-label="Team brain — one node per member, wired by team, reporting and blocker links"
        className="block h-auto w-full select-none"
      >
        <path
          d={OUTLINE_PATH}
          strokeWidth={1}
          style={{
            fill: 'color-mix(in oklab, var(--accent) 4%, transparent)',
            stroke: 'color-mix(in oklab, var(--accent) 30%, transparent)',
          }}
        />

        {/* Empty / near-empty: faint stand-in dots where the team will appear */}
        {sparse &&
          PLACEHOLDERS.filter((d) =>
            placed.every((p) => Math.hypot(p.x - d.x, p.y - d.y) > 40),
          ).map((d, i) => (
            <circle
              key={`ph-${i}`}
              cx={d.x}
              cy={d.y}
              r={5.5}
              fill="rgba(255,255,255,0.06)"
              stroke="rgba(255,255,255,0.10)"
            />
          ))}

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
              className="bf-edge"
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
          const base = p.m.blocked ? 1 : p.m.status === 'idle' ? 0.35 : 0.55 + 0.45 * p.intensity;
          const inSession = p.dev?.live != null || (!p.dev && p.m.status === 'in-progress');
          const clipId = `bf-clip-${p.m.id}`;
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
                    className="bf-belay"
                    r={p.r + 3.5}
                    fill="none"
                    stroke={CORAL}
                    strokeWidth={1.8}
                  />
                </>
              )}
              {urgent && (
                <circle
                  className="bf-belay"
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
                  stroke="rgba(255,255,255,0.28)"
                  strokeWidth={1}
                  strokeDasharray="2.5 4"
                />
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
                  <circle
                    r={p.r}
                    fill="none"
                    stroke={teamColor(p.m.team)}
                    strokeOpacity={0.55}
                    strokeWidth={1}
                  />
                </>
              ) : (
                <>
                  <circle
                    r={p.r}
                    fill="var(--color-card-elevated, #10131E)"
                    stroke={teamColor(p.m.team)}
                    strokeOpacity={0.55}
                    strokeWidth={1}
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
            The brain fills in as your team works — install the desktop app to light it up.
          </p>
        </div>
      )}

      {/* Floating member card, following the cursor */}
      {hover &&
        cursor &&
        (() => {
          const W = 248;
          const left = Math.max(8, Math.min(cursor.x + 14, window.innerWidth - W - 8));
          const top = Math.max(8, Math.min(cursor.y + 16, window.innerHeight - 220));
          const meta = STATUS_META[hover.m.status];
          const facts = signals?.facts.get(hover.m.id);
          const pinned = (signals?.insightsBy.get(hover.m.id) ?? []).slice(0, 2);
          const uncovered = signals != null && !signals.covered.has(hover.m.id);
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
                    background: `${teamColor(hover.m.team)}22`,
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
              {hover.m.work && (
                <p className="mt-1.5 truncate n-label-regular text-text-secondary">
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

export default BrainField;
