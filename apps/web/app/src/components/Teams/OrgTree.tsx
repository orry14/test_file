import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  X,
  Plus,
  Minus,
  Check,
  ChevronDown,
  AlertTriangle,
  Users,
  GitBranch,
  Activity,
  Clock,
  Target,
  CornerUpRight,
  UnfoldVertical,
  FoldVertical,
  Search,
  ZoomIn,
  ZoomOut,
  Maximize2,
} from 'lucide-react';

/**
 * Org tree — a hierarchical, top-to-bottom view of who reports to whom, built
 * for the Teams page. The data source is a flat adjacency list (`nodes[]` with
 * `parentId`); layout is computed by a recursive tidy-tree pass, so there are
 * NO hardcoded x/y positions and the tree adapts to arbitrary depth (drop a new
 * layer between director and lead and the layout re-flows on its own).
 *
 * Connectors are SVG (thin, dashed, coloured by the layer they flow from); the
 * nodes themselves are HTML so they can hold interactive elements. Access is
 * scoped by "view as": an engineer sees only their own node, a lead their
 * cluster subtree, a director their division subtree, the manager the full tree.
 *
 * Sample org for now (Napster-shaped, ~20 people) while the live reporting graph
 * is wired — the shape and interactions are real.
 */

/** Reads a theme CSS var at runtime — these maps feed inline `style`/SVG props
 *  (plain JS, can't use Tailwind classes), so they stay token-backed (module
 *  load happens client-side, so the DOM already exists). */
const cssVar = (name: string, fallback: string): string =>
  (typeof document !== 'undefined'
    ? getComputedStyle(document.documentElement).getPropertyValue(name).trim()
    : '') || fallback;

/* --------------------------------------------------------------- data model */

// Data model + roster now live in @data/orgHierarchy — shared with the
// Overview dashboard's drill-down (bar graph scoping, direct-reports list,
// breadcrumb) so both views draw from one source of truth. Swapping that
// file for an API-backed roster is the only change needed to go live.
import {
  type Role,
  type Status,
  type OrgNode,
  type TeamKey,
  TEAM_KEYS,
  NODES,
  ROOT_ID,
} from '@data/orgHierarchy';

/*
 * THREE INDEPENDENT COLOUR CHANNELS so nothing clashes:
 *   • role  → node BORDER, as a neutral brightness ramp (brighter = higher rank).
 *             This is hue-free on purpose — role is also carried by the row and
 *             the left rail label — so it never competes with the team hues.
 *             The single manager keeps brand pink (the one load-bearing accent).
 *   • team  → node HUE (background tint + membership dots + spotlight ring).
 *   • status→ the corner dot + coral ring.
 * Previously role used violet/blue, which collided with the Data/Platform team
 * colours; the ramp fixes that.
 */
const ROLE_COLOR: Record<Role, string> = {
  manager: cssVar('--color-primary', '#dd52cb'), // napster pink — the one brand accent, top of the org
  director: 'rgba(255,255,255,0.9)', // brightest neutral
  lead: 'rgba(255,255,255,0.55)', // mid neutral
  engineer: 'rgba(255,255,255,0.24)', // faint neutral
};
/* Readable colour for the vertical rail labels (the border ramp is too faint to
 * read as text), still pink for the manager row. */
// Real napster-theme-6 tokens only (no chart-*/coral/role-*, which aren't
// part of the canonical palette — see Foundation_Napster/napster-theme 6).
const ROLE_LABEL_COLOR: Record<Role, string> = {
  manager: cssVar('--color-primary', '#dd52cb'),
  director: cssVar('--color-text-primary', '#ffffff'),
  lead: cssVar('--color-text-secondary', '#a0a0a0'),
  engineer: cssVar('--color-text-muted', '#666666'),
};
const ROLE_LABEL: Record<Role, string> = {
  manager: 'MANAGER',
  director: 'DIRECTORS',
  lead: 'TEAM LEADS',
  engineer: 'ENGINEERS',
};

/*
 * Only the two states we can actually detect are flagged:
 *   • blocked — a real signal (repeated retries, reopened tickets, error loops,
 *               cost climbing with no closure, a stuck PR). Coral dot + halo.
 *   • slack   — no recent activity: gone quiet, i.e. last-active gap past a threshold.
 *   • active  — NOT flagged. It just means "no problem detected", so it gets NO
 *               dot and no colour — we don't pretend to positively detect thriving.
 */
const CORAL = cssVar('--color-error', '#ef4444'); // "needs a belay" — the exact coral the Overview page uses
const STATUS_COLOR: Record<Status, string> = {
  active: cssVar('--color-secondary-light', '#999999'), // never drawn as a dot; kept only for type completeness
  blocked: CORAL, // coral — matches the Overview's blocked/belay bars; stands clear of the amber-ish Infra tint
  slack: cssVar('--color-secondary-light', '#999999'), // gray — no recent activity, gone quiet
};
const STATUS_LABEL: Record<Status, string> = {
  active: 'No flags',
  blocked: 'Blocked',
  slack: 'No recent activity',
};

/* Cluster tint — the team a node belongs to, used only for soft colour grouping
 * (a faint node wash + a chip in the detail panel). Kept low-alpha so it never
 * competes with the role border. The six team colours are the exact palette used
 * by the Overview page's Team-overview graph, so the two views read as one org.
 * `Org` / `Product` / `Core` are the division tints for the manager + directors,
 * who span multiple teams. */
const CLUSTER_COLOR: Record<string, string> = {
  Org: cssVar('--color-secondary-light', '#999999'),
  Product: cssVar('--color-tag-purple', '#c27aff'),
  Core: cssVar('--color-info', '#3b82f6'),
  Growth: cssVar('--color-success', '#10b981'),
  Infra: cssVar('--color-accent-amber', '#f59e0b'),
  Data: cssVar('--color-tag-purple', '#c27aff'),
  // Not --color-secondary-light: that's Org's color above (and the idle/
  // no-team neutral elsewhere) — reusing it would make Design read as "no team".
  Design: cssVar('--color-accent-indigo', '#6366f1'),
  Platform: cssVar('--color-info', '#3b82f6'),
  Mobile: cssVar('--color-accent-rose', '#f43f5e'),
};
const clusterColor = (c: string) => CLUSTER_COLOR[c] ?? cssVar('--color-secondary-light', '#999999');

/* Lead ids (one per team) — collapsed by default so a 52-person org opens tidy.
 * Relies on @data/orgHierarchy's id scheme (`f0`..`f5` = the six team leads). */
const LEAD_IDS = TEAM_KEYS.map((_, i) => `f${i}`);

/* --------------------------------------------------------------- geometry */

const NODE_W = 92;
const NODE_H = 60;
const H_GAP = 26; // gap between sibling leaves
const V_GAP = 78; // vertical gap between layers
const ROW_H = NODE_H + V_GAP;
const PAD_X = 28;
const PAD_TOP = 16;
const PAD_BOT = 20;

const RAIL_W = 34; // left gutter that holds the vertical layer labels
const ZOOM_MIN = 0.4;
const ZOOM_MAX = 1.5;
const ZOOM_STEP = 0.15;
const VIEWPORT_MAX_H = 540; // tree scrolls (pans) once it's taller than this
const ANIM_MS = 340; // reflow glide duration
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const easeOutCubic = (t: number) => 1 - Math.pow(1 - t, 3);
const reduceMotion = () =>
  typeof window !== 'undefined' &&
  window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

interface Placed {
  cx: number; // centre x, relative (leftmost leaf = 0)
  y: number; // top y, relative
  depth: number;
}

/**
 * Recursive tidy-tree layout. Leaves are packed left→right; every parent is
 * centred over the span of its children. Depth drives y, so inserting a layer
 * anywhere just deepens the descendants — no positions are hardcoded.
 */
function layoutTree(
  rootId: string,
  childrenOf: Map<string, string[]>,
): { pos: Map<string, Placed>; maxDepth: number; maxCx: number } {
  const pos = new Map<string, Placed>();
  let leaf = 0;
  let maxDepth = 0;

  const walk = (id: string, depth: number): number => {
    maxDepth = Math.max(maxDepth, depth);
    const kids = childrenOf.get(id) ?? [];
    const y = depth * ROW_H;
    let cx: number;
    if (kids.length === 0) {
      cx = leaf * (NODE_W + H_GAP);
      leaf += 1;
    } else {
      const kidXs = kids.map((k) => walk(k, depth + 1));
      cx = (kidXs[0] + kidXs[kidXs.length - 1]) / 2;
    }
    pos.set(id, { cx, y, depth });
    return cx;
  };
  walk(rootId, 0);

  let maxCx = 0;
  pos.forEach((p) => {
    maxCx = Math.max(maxCx, p.cx);
  });
  return { pos, maxDepth, maxCx };
}

/* Deterministic per-node metrics for the detail panel — stable across reloads
 * (no Math.random, matching the rest of the dashboard's sample data). */
const hashId = (s: string): number => {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return h;
};
const metricsFor = (node: OrgNode, depth: number) => {
  const h = hashId(node.id);
  const sessions = 24 + (h % 118);
  const closure =
    node.status === 'blocked' ? 36 + (h % 12) : node.status === 'slack' ? 52 + (h % 16) : 64 + (h % 32);
  const lastActive =
    node.status === 'blocked'
      ? `${2 + (h % 6)} days ago`
      : node.status === 'slack'
        ? `${5 + (h % 8)} days ago`
        : h % 3 === 0
          ? `${1 + (h % 50)}m ago`
          : `${1 + (h % 7)}h ago`;
  return { sessions, closure, lastActive, depth };
};

/* ------------------------------------------------------------- detail panel */

const StatCell: React.FC<{ icon: React.ElementType; label: string; value: string | number }> = ({
  icon: Icon,
  label,
  value,
}) => (
  <div className="rounded-xl border border-white/10 bg-white/5 px-3 py-3">
    <div className="flex items-center gap-1.5 n-label-regular text-text-muted">
      <Icon size={13} />
      {label}
    </div>
    <p className="mt-1.5 n-h4 text-text-primary">{value}</p>
  </div>
);

const DetailPanel: React.FC<{
  node: OrgNode;
  byId: Map<string, OrgNode>;
  childrenOf: Map<string, string[]>;
  depth: number;
  onClose: () => void;
}> = ({ node, byId, childrenOf, depth, onClose }) => {
  const { sessions, closure, lastActive } = metricsFor(node, depth);
  const parent = node.parentId ? byId.get(node.parentId) : null;
  const dottedManagers = (node.dottedParentIds ?? [])
    .map((id) => byId.get(id))
    .filter((n): n is OrgNode => Boolean(n));
  const reports = childrenOf.get(node.id)?.length ?? 0;
  const role = ROLE_COLOR[node.role];
  const cCol = clusterColor(node.cluster);

  return (
    <>
      {/* Backdrop */}
      <div className="fixed inset-0 z-40 bg-black/50 animate-fade-in" onClick={onClose} aria-hidden />
      {/* Drawer */}
      <aside className="glass-dropdown tab-slide-right-enter fixed inset-y-0 right-0 z-50 flex w-[360px] max-w-[90vw] flex-col">
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-white/10 p-5">
          <div className="flex items-center gap-3">
            <span
              className="grid h-12 w-12 shrink-0 place-items-center rounded-xl border-2 n-h4 text-text-primary"
              style={{ borderColor: role, background: `${cCol}18` }}
            >
              {node.initials}
            </span>
            <div className="min-w-0">
              <p className="n-h4 text-text-primary">{node.name}</p>
              <p className="mt-0.5 n-label-regular capitalize text-text-secondary">{node.role}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close detail"
            className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-text-muted transition-colors hover:bg-white/5 hover:text-text-primary"
          >
            <X size={16} />
          </button>
        </div>

        <div className="flex flex-col gap-4 overflow-y-auto p-5">
          {/* Status (only when flagged) + team chips */}
          <div className="flex flex-wrap items-center gap-2">
            {node.status !== 'active' && (
              <span
                className="inline-flex items-center gap-1.5 rounded-full px-3 py-1 n-label-medium"
                style={{
                  color: STATUS_COLOR[node.status],
                  background: `${STATUS_COLOR[node.status]}1f`,
                  border: `1px solid ${STATUS_COLOR[node.status]}44`,
                }}
              >
                <span className="h-2 w-2 rounded-full" style={{ background: STATUS_COLOR[node.status] }} />
                {STATUS_LABEL[node.status]}
              </span>
            )}
            {node.teams.map((t) => {
              const tc = clusterColor(t);
              const home = t === node.cluster;
              return (
                <span
                  key={t}
                  className="inline-flex items-center gap-1.5 rounded-full px-3 py-1 n-label-medium"
                  style={{ color: tc, background: `${tc}1f`, border: `1px solid ${tc}44` }}
                >
                  <span className="h-2 w-2 rounded-full" style={{ background: tc }} />
                  {t}
                  {home && node.teams.length > 1 && (
                    <span className="opacity-60">home</span>
                  )}
                </span>
              );
            })}
          </div>

          {/* Needs-a-belay nudge (never punitive, matches the belay voice) */}
          {node.status !== 'active' && (
            <div
              className="flex items-start gap-2 rounded-xl px-4 py-3"
              style={{
                background: `${STATUS_COLOR[node.status]}1a`,
                border: `1px solid ${STATUS_COLOR[node.status]}59`,
              }}
            >
              <AlertTriangle
                size={15}
                className="mt-0.5 shrink-0"
                style={{ color: STATUS_COLOR[node.status] }}
              />
              <p className="n-p3" style={{ color: node.status === 'blocked' ? cssVar('--color-error', '#ef4444') : '#a0a0a0' }}>
                {node.reason ? (
                  <>
                    <span className="capitalize">{STATUS_LABEL[node.status]}</span> — {node.reason}.{' '}
                  </>
                ) : (
                  <>{STATUS_LABEL[node.status]}. </>
                )}
                Reach out privately to offer a belay. Never public.
              </p>
            </div>
          )}

          {/* Metrics */}
          <div className="grid grid-cols-2 gap-2.5">
            <StatCell icon={Activity} label="Sessions" value={sessions} />
            <StatCell icon={GitBranch} label="Depth" value={`L${depth}`} />
            <StatCell icon={Target} label="Closure rate" value={`${closure}%`} />
            <StatCell icon={Clock} label="Last active" value={lastActive} />
          </div>

          {/* Reporting line */}
          <div className="flex flex-col gap-2 rounded-xl border border-white/10 bg-white/[0.03] p-4">
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-1.5 n-label-regular text-text-muted">
                <CornerUpRight size={13} /> Reports to
              </span>
              <span className="n-p3-medium text-text-primary">{parent ? parent.name : '— top of org'}</span>
            </div>
            {dottedManagers.length > 0 && (
              <div className="flex items-center justify-between">
                <span className="flex items-center gap-1.5 n-label-regular" style={{ color: cssVar('--color-tag-purple', '#c27aff') }}>
                  <CornerUpRight size={13} /> Dotted line
                </span>
                <span className="n-p3-medium" style={{ color: '#d9bbff' }}>
                  {dottedManagers.map((m) => m.name).join(', ')}
                </span>
              </div>
            )}
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-1.5 n-label-regular text-text-muted">
                <Users size={13} /> Direct reports
              </span>
              <span className="n-p3-medium text-text-primary">{reports}</span>
            </div>
          </div>
        </div>
      </aside>
    </>
  );
};

/* ------------------------------------------------------------- legend */

const LegendDot: React.FC<{ color: string; label: string }> = ({ color, label }) => (
  <span className="inline-flex items-center gap-1.5 n-label-regular text-text-secondary">
    <span className="h-2.5 w-2.5 rounded-full" style={{ background: color }} />
    {label}
  </span>
);
const LegendBorder: React.FC<{ color: string; label: string }> = ({ color, label }) => (
  <span className="inline-flex items-center gap-1.5 n-label-regular text-text-secondary">
    <span className="h-3 w-4 rounded border-2" style={{ borderColor: color }} />
    {label}
  </span>
);

/* --------------------------------------------------------------- filter menu */

interface DropOption {
  key: string;
  label: string;
  color?: string; // swatch colour (team hue / status colour)
  ring?: boolean; // draw the swatch as an outline (dotted-line membership)
  count?: number;
}

/* Small themed dropdown used for the Team / Status / Membership filters. */
const FilterDropdown: React.FC<{
  label: string;
  value: string;
  options: DropOption[];
  onChange: (key: string) => void;
  minWidth?: number;
}> = ({ label, value, options, onChange, minWidth = 170 }) => {
  const [open, setOpen] = useState(false);
  const current = options.find((o) => o.key === value) ?? options[0];
  const swatch = (o?: DropOption) =>
    o?.color ? (
      <span
        className="h-2.5 w-2.5 shrink-0 rounded-full"
        style={
          o.ring
            ? { border: `1.5px solid ${o.color}`, background: 'transparent' }
            : { background: o.color }
        }
      />
    ) : null;
  return (
    <div className="flex items-center gap-2">
      <span className="n-label-regular text-text-muted">{label}</span>
      <div className="relative">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="flex items-center justify-between gap-2 rounded-lg border border-white/10 bg-white/5 px-3 py-2 n-p3 text-text-primary transition-colors hover:border-white/20"
          style={{ minWidth }}
        >
          <span className="flex items-center gap-2 truncate">
            {swatch(current)}
            {current?.label}
          </span>
          <ChevronDown size={15} className="shrink-0 text-text-muted" />
        </button>
        {open && (
          <>
            <div className="fixed inset-0 z-10" onClick={() => setOpen(false)} />
            <div className="glass-dropdown absolute left-0 top-full z-20 mt-1 max-h-72 w-full min-w-[190px] overflow-y-auto rounded-xl p-1">
              {options.map((o) => (
                <button
                  key={o.key}
                  type="button"
                  onClick={() => {
                    onChange(o.key);
                    setOpen(false);
                  }}
                  className="flex w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-left n-p3 text-text-primary transition-colors hover:bg-white/5"
                >
                  <span className="flex items-center gap-2 truncate">
                    {swatch(o)}
                    {o.label}
                  </span>
                  <span className="flex shrink-0 items-center gap-2">
                    {typeof o.count === 'number' && (
                      <span className="n-label-regular text-text-muted">{o.count}</span>
                    )}
                    {value === o.key && <Check size={14} className="text-primary-light" />}
                  </span>
                </button>
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  );
};

/* --------------------------------------------------------------- component */

export const OrgTree: React.FC = () => {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // Collapsed subtrees — leads start folded so a 52-person org opens tidy.
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set(LEAD_IDS));

  const byId = useMemo(() => new Map(NODES.map((n) => [n.id, n])), []);

  // children adjacency, preserving declaration order for stable left→right layout.
  const childrenOf = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const n of NODES) {
      if (n.parentId) {
        const arr = map.get(n.parentId) ?? [];
        arr.push(n.id);
        map.set(n.parentId, arr);
      }
    }
    return map;
  }, []);

  // Every node that has reports — the set that can be folded / unfolded.
  const collapsibleIds = useMemo(() => [...childrenOf.keys()], [childrenOf]);

  // Full-org subtree stats (total descendants + how many need a belay), computed
  // once over the complete tree so a *collapsed* lead can still advertise how many
  // hidden reports need attention — you never lose a blocked person behind a fold.
  const subtreeStats = useMemo(() => {
    const stats = new Map<string, { count: number; belay: number }>();
    const compute = (id: string): { count: number; belay: number } => {
      let count = 0;
      let belay = 0;
      for (const k of childrenOf.get(id) ?? []) {
        const s = compute(k);
        const kn = byId.get(k);
        count += 1 + s.count;
        belay += (kn && kn.status !== 'active' ? 1 : 0) + s.belay;
      }
      const res = { count, belay };
      stats.set(id, res);
      return res;
    };
    compute('m');
    return stats;
  }, [childrenOf, byId]);

  // Edo's dashboard → always the full org, rooted at the top.
  const rootId = ROOT_ID;

  // Visible set = walk from the root, stopping at any collapsed node (the root
  // itself always expands).
  const visibleIds = useMemo(() => {
    const set = new Set<string>();
    const walk = (id: string) => {
      set.add(id);
      if (id !== rootId && collapsed.has(id)) return;
      (childrenOf.get(id) ?? []).forEach(walk);
    };
    walk(rootId);
    return set;
  }, [rootId, childrenOf, collapsed]);

  // Adjacency for layout: collapsed nodes become leaves, everything else keeps
  // only its visible children — so the tidy-tree pass re-roots and re-packs.
  const layoutChildren = useMemo(() => {
    const map = new Map<string, string[]>();
    visibleIds.forEach((id) => {
      if (id !== rootId && collapsed.has(id)) {
        map.set(id, []);
        return;
      }
      map.set(id, (childrenOf.get(id) ?? []).filter((k) => visibleIds.has(k)));
    });
    return map;
  }, [visibleIds, childrenOf, collapsed, rootId]);

  const { pos, maxDepth, maxCx } = useMemo(
    () => layoutTree(rootId, layoutChildren),
    [rootId, layoutChildren],
  );

  const innerW = PAD_X + maxCx + NODE_W + PAD_X;
  const innerH = PAD_TOP + maxDepth * ROW_H + NODE_H + PAD_BOT;

  // Role present at each (relative) depth → drives the left-hand layer labels.
  // Derived from the data, so a new layer at any depth just gets its own label.
  const depthRole = useMemo(() => {
    const counts: Record<number, Partial<Record<Role, number>>> = {};
    visibleIds.forEach((id) => {
      const p = pos.get(id);
      const n = byId.get(id);
      if (!p || !n) return;
      counts[p.depth] = counts[p.depth] ?? {};
      counts[p.depth][n.role] = (counts[p.depth][n.role] ?? 0) + 1;
    });
    const out: Record<number, Role> = {};
    Object.entries(counts).forEach(([d, roles]) => {
      out[Number(d)] = (Object.entries(roles).sort((a, b) => (b[1] ?? 0) - (a[1] ?? 0))[0]?.[0] ??
        'engineer') as Role;
    });
    return out;
  }, [visibleIds, pos, byId]);

  // "Needs a belay" mirrors the Overview: anyone not active (blocked or rope-slack).
  // Counted over the whole scoped subtree — folded or not — so the number is honest.
  const belayCount = useMemo(() => {
    const rootNode = byId.get(rootId);
    return (rootNode && rootNode.status !== 'active' ? 1 : 0) + (subtreeStats.get(rootId)?.belay ?? 0);
  }, [rootId, byId, subtreeStats]);

  const centerX = (cx: number) => PAD_X + cx + NODE_W / 2;
  const selected = selectedId ? byId.get(selectedId) : null;

  /* ---- zoom + pan ---- */
  const [zoom, setZoom] = useState(1);
  const zoomRef = useRef(1);
  zoomRef.current = zoom;
  const viewportRef = useRef<HTMLDivElement>(null);
  const railRef = useRef<HTMLDivElement>(null);

  // Keep the layer-label rail vertically locked to the canvas as it pans, without
  // re-rendering the tree on every scroll tick (imperative transform on a ref).
  const syncRail = useCallback(() => {
    if (railRef.current && viewportRef.current) {
      railRef.current.style.transform = `translateY(${-viewportRef.current.scrollTop}px)`;
    }
  }, []);

  const viewportH = clamp(innerH * zoom + 4, 240, VIEWPORT_MAX_H);
  const zoomTo = (z: number) => setZoom(clamp(z, ZOOM_MIN, ZOOM_MAX));
  // Fit shrinks a too-wide tree to fit the viewport; never zooms past 100%.
  const fitWidth = useCallback(() => {
    const vw = viewportRef.current?.clientWidth;
    if (vw) setZoom(clamp(Math.min(1, vw / innerW), ZOOM_MIN, 1));
  }, [innerW]);

  // Smoothly pan so an unscaled (x,y) point sits at the viewport centre.
  const panToPoint = useCallback((x: number, y: number, smooth = true) => {
    const vp = viewportRef.current;
    if (!vp) return;
    const z = zoomRef.current;
    vp.scrollTo({
      left: x * z - vp.clientWidth / 2,
      top: y * z - vp.clientHeight / 2,
      behavior: smooth && !reduceMotion() ? 'smooth' : 'auto',
    });
  }, []);

  /* ---- animated reflow ---- : lerp every node old→new so nodes AND their
     connectors glide together on expand/collapse (new nodes grow from parent). */
  const [, setFrame] = useState(0);
  const renderPosRef = useRef<Map<string, Placed>>(pos);
  const rafRef = useRef<number | null>(null);
  useEffect(() => {
    const target = pos;
    if (reduceMotion()) {
      renderPosRef.current = target;
      setFrame((f) => f + 1);
      return;
    }
    const start = new Map(renderPosRef.current);
    // Seed nodes that just appeared at their parent's current spot (grow-from-parent).
    target.forEach((tp, id) => {
      if (!start.has(id)) {
        const pid = byId.get(id)?.parentId;
        const seed = (pid && start.get(pid)) || tp;
        start.set(id, { ...tp, cx: seed.cx, y: seed.y });
      }
    });
    let t0 = 0;
    const step = (now: number) => {
      if (!t0) t0 = now;
      const p = Math.min(1, (now - t0) / ANIM_MS);
      const e = easeOutCubic(p);
      const next = new Map<string, Placed>();
      target.forEach((tp, id) => {
        const s = start.get(id) ?? tp;
        next.set(id, { ...tp, cx: s.cx + (tp.cx - s.cx) * e, y: s.y + (tp.y - s.y) * e });
      });
      renderPosRef.current = next;
      setFrame((f) => f + 1);
      syncRail();
      if (p < 1) rafRef.current = requestAnimationFrame(step);
    };
    rafRef.current = requestAnimationFrame(step);
    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
    };
  }, [pos, byId, syncRail]);
  const rpos = renderPosRef.current;

  /* ---- auto-focus (expand-centre + search-jump) ---- */
  // focus = the point to glide to once layout settles; mode picks node vs children.
  const [focus, setFocus] = useState<{ id: string; mode: 'node' | 'children' } | null>(null);
  useEffect(() => {
    if (!focus) return;
    const p = pos.get(focus.id);
    if (!p) return;
    const y =
      focus.mode === 'children' ? PAD_TOP + p.y + NODE_H + V_GAP : PAD_TOP + p.y + NODE_H / 2;
    panToPoint(centerX(p.cx), y);
    setFocus(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus, pos, zoom]);

  // Expand/collapse a node; on expand, glide to reveal the newly shown reports.
  const toggleFold = useCallback(
    (id: string) => {
      setCollapsed((prev) => {
        const willExpand = prev.has(id);
        const next = new Set(prev);
        if (willExpand) {
          next.delete(id);
          setFocus({ id, mode: 'children' });
        } else {
          next.add(id);
        }
        return next;
      });
    },
    [],
  );

  /* ---- auto-fit on load and after bulk fold actions ---- */
  const [fitTick, setFitTick] = useState(0);
  const requestFit = () => setFitTick((t) => t + 1);
  useEffect(() => {
    fitWidth();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fitTick]);
  // One fit once the viewport has measured on first mount.
  useEffect(() => {
    const r = requestAnimationFrame(fitWidth);
    return () => cancelAnimationFrame(r);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* ---- drag-to-pan ---- */
  const dragRef = useRef<{ x: number; y: number; sl: number; st: number } | null>(null);
  const movedRef = useRef(false);
  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    const vp = viewportRef.current;
    if (!vp) return;
    dragRef.current = { x: e.clientX, y: e.clientY, sl: vp.scrollLeft, st: vp.scrollTop };
    movedRef.current = false;
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const d = dragRef.current;
    const vp = viewportRef.current;
    if (!d || !vp) return;
    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    if (!movedRef.current && Math.hypot(dx, dy) > 4) {
      movedRef.current = true;
      vp.setPointerCapture?.(e.pointerId);
    }
    if (movedRef.current) {
      vp.scrollLeft = d.sl - dx;
      vp.scrollTop = d.st - dy;
      syncRail();
    }
  };
  const endDrag = () => {
    dragRef.current = null;
  };

  /* ---- wheel / pinch zoom, anchored at the cursor ---- */
  useEffect(() => {
    const vp = viewportRef.current;
    if (!vp) return;
    const onWheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return; // plain wheel = normal scroll (pan)
      e.preventDefault();
      const z = zoomRef.current;
      const nz = clamp(z * (1 - e.deltaY * 0.0015), ZOOM_MIN, ZOOM_MAX);
      if (nz === z) return;
      const rect = vp.getBoundingClientRect();
      const cxp = e.clientX - rect.left;
      const cyp = e.clientY - rect.top;
      const contentX = (vp.scrollLeft + cxp) / z;
      const contentY = (vp.scrollTop + cyp) / z;
      setZoom(nz);
      requestAnimationFrame(() => {
        vp.scrollLeft = contentX * nz - cxp;
        vp.scrollTop = contentY * nz - cyp;
        syncRail();
      });
    };
    vp.addEventListener('wheel', onWheel, { passive: false });
    return () => vp.removeEventListener('wheel', onWheel);
  }, [syncRail]);

  /* ---- search + jump ---- */
  const [query, setQuery] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [highlightId, setHighlightId] = useState<string | null>(null);

  const q = query.trim().toLowerCase();
  const matchIds = useMemo(() => {
    if (!q) return null;
    return new Set(NODES.filter((n) => n.name.toLowerCase().includes(q)).map((n) => n.id));
  }, [q]);
  const matches = useMemo(
    () => (q ? NODES.filter((n) => n.name.toLowerCase().includes(q)) : []),
    [q],
  );

  // Jump to a person: unfold every ancestor, flag them, and glide to centre them.
  const jumpTo = useCallback(
    (id: string) => {
      setCollapsed((prev) => {
        const next = new Set(prev);
        let cur = byId.get(id)?.parentId ?? null;
        while (cur) {
          next.delete(cur);
          cur = byId.get(cur)?.parentId ?? null;
        }
        return next;
      });
      setHighlightId(id);
      setFocus({ id, mode: 'node' });
      setSearchOpen(false);
    },
    [byId],
  );

  /* ---- filters (Team · Status) + hover-revealed dotted lines ---- */
  type StatusFilter = 'all' | 'belay' | 'blocked' | 'slack';
  const [teamFilter, setTeamFilter] = useState<TeamKey | 'all'>('all');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [hoverId, setHoverId] = useState<string | null>(null);

  const clearFilters = () => {
    setTeamFilter('all');
    setStatusFilter('all');
  };
  const filterActive = teamFilter !== 'all' || statusFilter !== 'all';

  // Does a node pass every active filter? (AND across filters.)
  const passesFilter = useCallback(
    (n: OrgNode) => {
      const passTeam = teamFilter === 'all' || n.teams.includes(teamFilter);
      const passStatus =
        statusFilter === 'all'
          ? true
          : statusFilter === 'belay'
            ? n.status !== 'active'
            : n.status === statusFilter;
      return passTeam && passStatus;
    },
    [teamFilter, statusFilter],
  );

  // Counts for the dropdown labels (contributors only, not the mgmt spine).
  const { teamCounts, statusCounts } = useMemo(() => {
    const teams = Object.fromEntries(TEAM_KEYS.map((t) => [t, 0])) as Record<TeamKey, number>;
    const status = { belay: 0, blocked: 0, slack: 0 };
    NODES.forEach((n) => {
      if (n.role === 'manager' || n.role === 'director') return;
      n.teams.forEach((t) => {
        if (t in teams) teams[t as TeamKey] += 1;
      });
      if (n.status === 'blocked') status.blocked += 1;
      else if (n.status === 'slack') status.slack += 1;
      if (n.status !== 'active') status.belay += 1;
    });
    return { teamCounts: teams, statusCounts: status };
  }, []);

  // Dotted-line edges to draw right now: only for the hovered / selected person.
  const dottedEdges = useMemo(() => {
    const src = hoverId ?? selectedId;
    if (!src || !visibleIds.has(src)) return [];
    const n = byId.get(src);
    return (n?.dottedParentIds ?? [])
      .filter((pid) => visibleIds.has(pid))
      .map((pid) => ({ from: src, to: pid }));
  }, [hoverId, selectedId, byId, visibleIds]);

  return (
    <div className="flex flex-col gap-5 rounded-2xl border border-white/10 bg-white/[0.04] p-5 md:p-6">
      {/* Header */}
      <div>
        <p className="eyebrow">Org chart</p>
        <h2 className="mt-1 n-h3 text-text-primary">Reporting tree</h2>
        <p className="mt-1 n-label-regular text-text-muted">
          top-to-bottom hierarchy · click anyone for detail ·{' '}
          <span style={{ color: STATUS_COLOR.blocked }}>coral = blocked, needs a belay</span>
        </p>
      </div>

      {/* Toolbar — search (left) · fold + zoom (right) */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        {/* Search + jump */}
        <div className="relative w-full max-w-[280px]">
          <Search
            size={15}
            className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-text-muted"
          />
          <input
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setSearchOpen(true);
            }}
            onFocus={() => setSearchOpen(true)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && matches[0]) jumpTo(matches[0].id);
              if (e.key === 'Escape') {
                setQuery('');
                setSearchOpen(false);
              }
            }}
            placeholder="Find a person…"
            aria-label="Find a person in the org tree"
            className="w-full rounded-xl border border-white/10 bg-white/5 py-2 pl-9 pr-8 n-p3 text-text-primary placeholder-text-dim transition-all focus:border-primary-border focus:bg-white/[0.08] focus:outline-none"
          />
          {query && (
            <button
              type="button"
              onClick={() => {
                setQuery('');
                setHighlightId(null);
                setSearchOpen(false);
              }}
              aria-label="Clear search"
              className="absolute right-2.5 top-1/2 grid h-5 w-5 -translate-y-1/2 place-items-center rounded text-text-muted transition-colors hover:text-text-primary"
            >
              <X size={13} />
            </button>
          )}
          {searchOpen && q && (
            <>
              <div className="fixed inset-0 z-10" onClick={() => setSearchOpen(false)} />
              <div className="glass-dropdown absolute left-0 top-full z-20 mt-1 max-h-64 w-full overflow-y-auto rounded-xl p-1">
                {matches.length === 0 ? (
                  <p className="px-3 py-2 n-p3 text-text-muted">No one matches “{query}”.</p>
                ) : (
                  matches.slice(0, 8).map((n) => (
                    <button
                      key={n.id}
                      type="button"
                      onClick={() => jumpTo(n.id)}
                      className="flex w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-left transition-colors hover:bg-white/5"
                    >
                      <span className="flex items-center gap-2">
                        <span
                          className="h-2 w-2 shrink-0 rounded-full"
                          style={{ background: STATUS_COLOR[n.status] }}
                        />
                        <span className="n-p3 text-text-primary">{n.name}</span>
                      </span>
                      <span
                        className="shrink-0 rounded-md px-1.5 py-0.5 text-[10px] font-medium leading-none"
                        style={{ background: `${clusterColor(n.cluster)}22`, color: clusterColor(n.cluster) }}
                      >
                        {n.role === 'engineer' ? n.cluster : n.role}
                      </span>
                    </button>
                  ))
                )}
                {matches.length > 8 && (
                  <p className="px-3 py-1.5 n-label-regular text-text-muted">
                    +{matches.length - 8} more — keep typing to narrow
                  </p>
                )}
              </div>
            </>
          )}
        </div>

        {/* Fold + zoom */}
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setCollapsed(new Set());
              requestFit();
            }}
            className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/5 px-3 py-1.5 n-label-medium text-text-secondary transition-colors hover:border-white/20 hover:text-text-primary"
          >
            <UnfoldVertical size={14} /> Expand all
          </button>
          <button
            type="button"
            onClick={() => {
              setCollapsed(new Set(collapsibleIds));
              requestFit();
            }}
            className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/5 px-3 py-1.5 n-label-medium text-text-secondary transition-colors hover:border-white/20 hover:text-text-primary"
          >
            <FoldVertical size={14} /> Collapse all
          </button>

          {/* Zoom cluster */}
          <div className="ml-1 flex items-center gap-1 rounded-lg border border-white/10 bg-white/5 p-0.5">
            <button
              type="button"
              onClick={() => zoomTo(zoom - ZOOM_STEP)}
              disabled={zoom <= ZOOM_MIN + 0.001}
              aria-label="Zoom out"
              className="grid h-7 w-7 place-items-center rounded-md text-text-secondary transition-colors hover:bg-white/10 hover:text-text-primary disabled:opacity-40"
            >
              <ZoomOut size={14} />
            </button>
            <span className="w-10 text-center n-label-medium text-text-secondary">
              {Math.round(zoom * 100)}%
            </span>
            <button
              type="button"
              onClick={() => zoomTo(zoom + ZOOM_STEP)}
              disabled={zoom >= ZOOM_MAX - 0.001}
              aria-label="Zoom in"
              className="grid h-7 w-7 place-items-center rounded-md text-text-secondary transition-colors hover:bg-white/10 hover:text-text-primary disabled:opacity-40"
            >
              <ZoomIn size={14} />
            </button>
            <button
              type="button"
              onClick={fitWidth}
              aria-label="Fit to width"
              title="Fit to width"
              className="grid h-7 w-7 place-items-center rounded-md text-text-secondary transition-colors hover:bg-white/10 hover:text-text-primary"
            >
              <Maximize2 size={13} />
            </button>
          </div>
        </div>
      </div>

      {/* Filters (left) + belay summary (right) — one aligned row */}
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <FilterDropdown
            label="Team"
            value={teamFilter}
            onChange={(k) => setTeamFilter(k as TeamKey | 'all')}
            options={[
              { key: 'all', label: 'All teams' },
              ...TEAM_KEYS.map((t) => ({
                key: t,
                label: t,
                color: clusterColor(t),
                count: teamCounts[t],
              })),
            ]}
          />
          <FilterDropdown
            label="Status"
            value={statusFilter}
            onChange={(k) => setStatusFilter(k as StatusFilter)}
            options={[
              { key: 'all', label: 'Everyone' },
              { key: 'belay', label: 'Needs a belay', color: STATUS_COLOR.blocked, count: statusCounts.belay },
              { key: 'blocked', label: 'Blocked', color: STATUS_COLOR.blocked, count: statusCounts.blocked },
              { key: 'slack', label: 'No recent activity', color: STATUS_COLOR.slack, count: statusCounts.slack },
            ]}
          />
          {filterActive && (
            <button
              type="button"
              onClick={clearFilters}
              className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-white/5 px-3 py-2 n-label-medium text-text-secondary transition-colors hover:text-text-primary"
            >
              <X size={13} /> Clear
            </button>
          )}
        </div>

        {/* Belay summary — aligned to the right of the filter row */}
        {belayCount > 0 && (
          <div
            className="flex items-center gap-2 rounded-full px-3.5 py-1.5"
            style={{ background: 'rgba(236,107,78,0.12)', border: '1px solid rgba(236,107,78,0.4)' }}
          >
            <AlertTriangle size={14} style={{ color: STATUS_COLOR.blocked }} />
            <span className="n-label-medium" style={{ color: cssVar('--color-error', '#ef4444') }}>
              {belayCount} {belayCount === 1 ? 'person needs' : 'people need'} a belay
            </span>
          </div>
        )}
      </div>

      {/* Tree: pinned layer-label rail + zoomable / pannable canvas */}
      <div
        className="flex overflow-hidden rounded-xl border border-white/10 bg-black/20"
        style={{ height: viewportH }}
      >
        {/* Layer-label rail — pinned left; tracks vertical pan + zoom */}
        <div className="relative shrink-0 overflow-hidden border-r border-white/[0.06]" style={{ width: RAIL_W }}>
          <div ref={railRef} className="absolute left-0 top-0 will-change-transform" style={{ width: RAIL_W }}>
            {Array.from({ length: maxDepth + 1 }, (_, d) => {
              const role = depthRole[d] ?? 'engineer';
              return (
                <div
                  key={d}
                  className="absolute left-0 flex items-center justify-center"
                  style={{ top: (PAD_TOP + d * ROW_H) * zoom, height: NODE_H * zoom, width: RAIL_W }}
                >
                  <span
                    className="n-label-semibold whitespace-nowrap tracking-widest"
                    style={{ writingMode: 'vertical-rl', transform: 'rotate(180deg)', color: ROLE_LABEL_COLOR[role] }}
                  >
                    {ROLE_LABEL[role]}
                  </span>
                </div>
              );
            })}
          </div>
        </div>

        {/* Viewport — drag / scroll / wheel-zoom = pan + zoom; canvas is scaled */}
        <div
          ref={viewportRef}
          onScroll={syncRail}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={endDrag}
          onPointerLeave={endDrag}
          onPointerCancel={endDrag}
          className="scrollbar-hide flex-1 cursor-grab overflow-auto active:cursor-grabbing"
        >
          {/* Sizer carries the scaled footprint so the scrollbars match the zoom */}
          <div style={{ width: innerW * zoom, height: innerH * zoom, position: 'relative' }}>
            <div
              className="absolute left-0 top-0 origin-top-left"
              style={{ width: innerW, height: innerH, transform: `scale(${zoom})` }}
            >
              {/* Horizontal dividers between layers */}
            {Array.from({ length: maxDepth }, (_, i) => {
              const d = i + 1;
              return (
                <div
                  key={`div-${d}`}
                  className="absolute left-0 border-t border-dashed border-white/[0.07]"
                  style={{ top: PAD_TOP + d * ROW_H - V_GAP / 2, width: innerW }}
                />
              );
            })}

            {/* Connectors (SVG) — dashed, coloured by the parent's layer */}
            <svg
              className="pointer-events-none absolute inset-0"
              width={innerW}
              height={innerH}
              aria-hidden
            >
              {[...visibleIds].map((id) => {
                const n = byId.get(id);
                const p = rpos.get(id) ?? pos.get(id);
                if (!n || !p || !n.parentId || !visibleIds.has(n.parentId)) return null;
                const pp = rpos.get(n.parentId) ?? pos.get(n.parentId);
                const parent = byId.get(n.parentId);
                if (!pp || !parent) return null;
                const x1 = centerX(pp.cx);
                const y1 = PAD_TOP + pp.y + NODE_H;
                const x2 = centerX(p.cx);
                const y2 = PAD_TOP + p.y;
                const midY = y1 + V_GAP / 2;
                return (
                  <path
                    key={`edge-${id}`}
                    d={`M ${x1} ${y1} V ${midY} H ${x2} V ${y2}`}
                    fill="none"
                    stroke={ROLE_COLOR[parent.role]}
                    strokeWidth={1.25}
                    strokeDasharray="4 4"
                    strokeLinecap="round"
                    opacity={0.6}
                  />
                );
              })}

              {/* Dotted-line (dual-reporting) edges — only for hovered/selected */}
              {dottedEdges.map(({ from, to }) => {
                const pf = rpos.get(from) ?? pos.get(from);
                const pt = rpos.get(to) ?? pos.get(to);
                if (!pf || !pt) return null;
                const x1 = centerX(pf.cx);
                const y1 = PAD_TOP + pf.y; // person's top
                const x2 = centerX(pt.cx);
                const y2 = PAD_TOP + pt.y + NODE_H; // secondary lead's bottom
                const midY = (y1 + y2) / 2;
                return (
                  <path
                    key={`dotted-${from}-${to}`}
                    d={`M ${x1} ${y1} C ${x1} ${midY}, ${x2} ${midY}, ${x2} ${y2}`}
                    fill="none"
                    stroke={cssVar('--color-tag-purple', '#c27aff')}
                    strokeWidth={1.75}
                    strokeDasharray="1 5"
                    strokeLinecap="round"
                  />
                );
              })}
            </svg>

            {/* Nodes (HTML) */}
            {[...visibleIds].map((id) => {
              const n = byId.get(id);
              const p = rpos.get(id) ?? pos.get(id);
              if (!n || !p) return null;
              const isSelected = selectedId === id;
              const role = ROLE_COLOR[n.role];
              const cCol = clusterColor(n.cluster);
              const blocked = n.status === 'blocked';
              const stats = subtreeStats.get(id);
              const hasKids = (childrenOf.get(id)?.length ?? 0) > 0;
              const canFold = hasKids && id !== rootId;
              const isCollapsed = canFold && collapsed.has(id);
              // A folded node hiding blocked/slack reports flags the count in coral.
              const hiddenBelay = isCollapsed ? stats?.belay ?? 0 : 0;
              // Emphasis: search matches take priority, then the filter bar.
              // Search/filter use a neutral or the filter's own colour so brand pink
              // stays reserved for the single manager node (one pink per composition).
              const isMatch = matchIds?.has(id) ?? false;
              const isHighlight = highlightId === id;
              const passes = filterActive && passesFilter(n);
              const dimmed = matchIds !== null ? !isMatch : filterActive ? !passes : false;
              // Ring colour for a passing node: team hue if a team is chosen, else
              // the status colour, else lilac for membership, else white.
              const emphasis =
                teamFilter !== 'all'
                  ? clusterColor(teamFilter)
                  : statusFilter === 'blocked' || statusFilter === 'belay'
                    ? CORAL
                    : statusFilter === 'slack'
                      ? STATUS_COLOR.slack
                      : '#ffffff';
              const boxShadow = isHighlight
                ? '0 0 0 3px #ffffff, 0 0 18px rgba(255,255,255,0.4)'
                : isMatch
                  ? '0 0 0 2px rgba(255,255,255,0.85)'
                  : passes
                    ? `0 0 0 2px ${emphasis}, 0 0 14px ${emphasis}66`
                    : isSelected
                      ? '0 0 0 2px rgba(255,255,255,0.8), 0 8px 24px rgba(0,0,0,0.5)'
                      : undefined;
              // Extra teams (Case A) → small dots; dual-report (Case B) → dot count.
              const extraTeams = n.teams.filter((t) => t !== n.cluster);
              const hasDotted = (n.dottedParentIds?.length ?? 0) > 0;
              // Team hue tints the node — but the management spine (manager/director)
              // spans teams, so it stays neutral rather than borrowing a team colour.
              const isManagement = n.role === 'manager' || n.role === 'director';
              const tint = isManagement ? 'rgba(255,255,255,0.06)' : `${cCol}1f`;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => {
                    if (movedRef.current) return; // ignore the click that ends a drag
                    setSelectedId(id);
                  }}
                  onMouseEnter={() => setHoverId(id)}
                  onMouseLeave={() => setHoverId((h) => (h === id ? null : h))}
                  title={`${n.name} · ${n.role} · teams: ${n.teams.join(', ')} · ${STATUS_LABEL[n.status]}${hasDotted ? ' · dotted-line report' : ''}`}
                  className={
                    'group absolute flex flex-col items-center justify-center rounded-xl border-2 transition-[transform,box-shadow,opacity] duration-200 hover:z-10 hover:scale-[1.04] ' +
                    (blocked ? 'org-blocked-glow ' : '')
                  }
                  style={{
                    left: PAD_X + p.cx,
                    top: PAD_TOP + p.y,
                    width: NODE_W,
                    height: NODE_H,
                    borderColor: role,
                    background: `linear-gradient(160deg, ${tint} 0%, rgba(10,10,10,0.85) 70%)`,
                    boxShadow,
                    opacity: dimmed ? 0.28 : 1,
                  }}
                >
                  {/* Status dot — only for the two flagged states (blocked / slack) */}
                  {n.status !== 'active' && (
                    <span
                      className="absolute -right-1 -top-1 h-3 w-3 rounded-full border-2"
                      style={{ background: STATUS_COLOR[n.status], borderColor: '#0a0a0a' }}
                    />
                  )}
                  {/* Extra-team membership dots + dotted-line marker — bottom-left */}
                  {(extraTeams.length > 0 || hasDotted) && (
                    <span className="absolute -bottom-1 left-1 flex items-center gap-0.5">
                      {extraTeams.slice(0, 3).map((t) => (
                        <span
                          key={t}
                          className="h-2 w-2 rounded-full border border-surface"
                          style={{ background: clusterColor(t) }}
                          title={`also on ${t}`}
                        />
                      ))}
                      {hasDotted && (
                        <span
                          className="h-2 w-2 rounded-full border border-dashed"
                          style={{ borderColor: cssVar('--color-tag-purple', '#c27aff'), background: 'transparent' }}
                          title="dotted-line (dual) report — hover to see"
                        />
                      )}
                    </span>
                  )}
                  {/* Hidden-belay badge — top-left, only when folded over people who need one */}
                  {hiddenBelay > 0 && (
                    <span
                      className="absolute -left-1.5 -top-1.5 flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[10px] font-bold leading-none text-black"
                      style={{ background: STATUS_COLOR.blocked }}
                      title={`${hiddenBelay} hidden ${hiddenBelay === 1 ? 'person needs' : 'people need'} a belay`}
                    >
                      {hiddenBelay}
                    </span>
                  )}
                  <span className="n-h4 leading-none text-text-primary">{n.initials}</span>
                  <span className="mt-1 max-w-full truncate px-1 n-label-regular text-text-muted">
                    {n.name.split(' ')[0]}
                  </span>
                  {/* Fold / unfold toggle — straddles the bottom edge (org-chart pattern) */}
                  {canFold && (
                    <span
                      role="button"
                      tabIndex={0}
                      aria-label={isCollapsed ? `Expand ${stats?.count ?? 0} reports` : 'Collapse reports'}
                      onClick={(e) => {
                        e.stopPropagation();
                        toggleFold(id);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          e.stopPropagation();
                          toggleFold(id);
                        }
                      }}
                      className="absolute -bottom-2.5 left-1/2 z-10 flex -translate-x-1/2 cursor-pointer items-center gap-0.5 rounded-full border px-1.5 py-[3px] text-[10px] font-semibold leading-none text-text-primary transition-colors hover:brightness-125"
                      style={{ borderColor: role, background: '#0a0a0a' }}
                    >
                      {isCollapsed ? (
                        <>
                          <Plus size={9} />
                          {stats?.count ?? 0}
                        </>
                      ) : (
                        <Minus size={9} />
                      )}
                    </span>
                  )}
                </button>
              );
            })}
            </div>
          </div>
        </div>
      </div>

      {/* Legend */}
      <div className="flex flex-col gap-3 border-t border-white/10 pt-4">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
          <span className="n-label-semibold uppercase tracking-widest text-text-dim">Flags</span>
          <LegendDot color={STATUS_COLOR.blocked} label="Blocked" />
          <LegendDot color={STATUS_COLOR.slack} label="No recent activity" />
          <span className="n-label-regular text-text-muted">no dot = no flags</span>
        </div>
        <p className="n-label-regular text-text-muted">
          Only the two detectable states are flagged: a{' '}
          <span style={{ color: STATUS_COLOR.blocked }}>block signal</span> → Blocked; gone quiet
          past a threshold → <span style={{ color: STATUS_COLOR.slack }}>No recent activity</span>. Everyone
          else has no flag — a plain node, not a claim about how they're doing.
        </p>
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
          <span className="n-label-semibold uppercase tracking-widest text-text-dim">Layer</span>
          <LegendBorder color={ROLE_COLOR.manager} label="Manager" />
          <LegendBorder color={ROLE_COLOR.director} label="Director" />
          <LegendBorder color={ROLE_COLOR.lead} label="Team lead" />
          <LegendBorder color={ROLE_COLOR.engineer} label="Engineer" />
        </div>
      </div>

      {/* Detail drawer */}
      {selected && (
        <DetailPanel
          node={selected}
          byId={byId}
          childrenOf={childrenOf}
          depth={pos.get(selected.id)?.depth ?? 0}
          onClose={() => setSelectedId(null)}
        />
      )}
    </div>
  );
};

export default OrgTree;
