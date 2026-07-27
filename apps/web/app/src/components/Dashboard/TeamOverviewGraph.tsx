import React, { useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { fmtTokens } from '@data/format';
import { UserAvatar } from '@components/UserAvatar';
import {
  AlertTriangle,
  BarChart3,
  Check,
  ChevronDown,
  MoreHorizontal,
  Search,
  X,
} from 'lucide-react';

/**
 * Team overview — the manager dashboard's lead visual. One bar per member,
 * sorted by consumption (context tokens) or closure rate; coral bars are people
 * who "need a belay" (blocked / circling / gone quiet). Below the chart, those
 * people are listed with a private, non-punitive framing.
 *
 * Sample data for now (52 members across 6 teams) so the shape is real while the
 * live token/closure/blocked feeds are wired — the metaphor is qualitative
 * (states, not a 0-100 score), never a leaderboard.
 */

/**
 * A team name. Open, not a closed union: in real mode teams are rows in the
 * database ("Team-India"), created and renamed by admins at runtime, so the set
 * can't be known at compile time. The demo fixture's six names are just the
 * values it happens to use.
 */
export type TeamKey = string;

/** Reads a theme CSS var at runtime — Chart.js/SVG/inline-style color values
 *  are plain JS strings and can't reference Tailwind utility classes, so this
 *  is how the palette below stays token-backed (module load happens
 *  client-side, so the DOM already exists). */
const cssVar = (name: string, fallback: string): string =>
  (typeof document !== 'undefined'
    ? getComputedStyle(document.documentElement).getPropertyValue(name).trim()
    : '') || fallback;

/** The demo fixture's teams keep their hand-picked colours — the data-vis
 *  palette from the design mock, distinct from the semantic tokens so team
 *  tints never collide with status colours. */
const TEAMS: { key: TeamKey; color: string }[] = [
  { key: 'Growth', color: '#3FB27F' },
  { key: 'Infra', color: '#E0A83E' },
  { key: 'Data', color: '#A87BE8' },
  { key: 'Design', color: '#7B8BE8' },
  { key: 'Platform', color: '#4A88C7' },
  { key: 'Mobile', color: '#E86A8A' },
];

/** Same hues, for teams the palette above doesn't name. */
const FALLBACK_COLORS = ['#3FB27F', '#E0A83E', '#A87BE8', '#7B8BE8', '#4A88C7', '#E86A8A'];

/** Palette the rest of this module draws from — resolved from the theme
 *  tokens at load. `SLATE` is exported because the check-in table's "All"
 *  chip needs the same neutral. */
const ACCENT = cssVar('--accent', '#4E6BFF');
const TEAL = cssVar('--success', '#7FD1AE');
export const SLATE = cssVar('--text-muted', '#5E657E');

/**
 * Colour for a team. Named teams keep their fixed colour; anything else — a
 * real team from the database, or a management division like "Product" — gets a
 * stable colour derived from its name, so the same team is the same colour on
 * every render and across pages without a central registry.
 */
export const teamColor = (t: string): string => {
  const named = TEAMS.find((x) => x.key === t);
  if (named) return named.color;
  if (!t) return SLATE;
  let hash = 0;
  for (let i = 0; i < t.length; i++) hash = (hash * 31 + t.charCodeAt(i)) >>> 0;
  return FALLBACK_COLORS[hash % FALLBACK_COLORS.length];
};

export const CORAL = cssVar('--belay', '#FF6B6B');

// Daily check-in status — drives the per-member table below the graph.
export type CheckinStatus = 'blocked' | 'needs-input' | 'in-progress' | 'checked-in' | 'idle';
export const STATUS_META: Record<CheckinStatus, { color: string; label: string; detail: string }> = {
  blocked: { color: CORAL, label: 'Blocked', detail: 'Blocked — needs a belay' },
  'needs-input': { color: ACCENT, label: 'Needs input', detail: 'Flagged by the twin for a decision' },
  'in-progress': { color: '#E0A83E', label: 'Checking in', detail: 'Check-in in progress' },
  'checked-in': { color: TEAL, label: 'Checked in', detail: 'Checked in today' },
  idle: { color: SLATE, label: 'No check-in', detail: 'Hasn’t checked in yet today' },
};
export const STATUS_ORDER: CheckinStatus[] = [
  'blocked',
  'needs-input',
  'in-progress',
  'checked-in',
  'idle',
];

export interface Member {
  id: string;
  name: string;
  team: TeamKey;
  /**
   * Profile photo — a `data:` URL from the roster (real mode). Absent (or empty)
   * → the hover card's UserAvatar falls back to initials, so it never breaks.
   */
  avatarUrl?: string;
  /** "Consumption" — context tokens burned over a rolling 7 days. */
  tokens: number;
  /**
   * The same figure over the calendar week (Monday 00:00 → now), which is what
   * the graph shows by default. Kept separate rather than replacing `tokens`
   * because the consumption leaderboard and other callers still rank on the
   * rolling span — absent when the device is too old to report it, in which
   * case the basis toggle falls back to `tokens`.
   */
  tokensCalendar?: number;
  /** Closure rate 0–100. */
  closure: number;
  blocked: boolean;
  status: CheckinStatus;
  /** What they're currently working on — shown in the table's "Working on" column. */
  work?: string;
  reason?: string;
  /**
   * How far up the climb they are. Real mode fills this from Ropeteam's own
   * `signals.climbStage`; absent means no device is reporting, so there is no
   * signal and the climb view should not place them on a floor.
   */
  climbStage?: 'asking' | 'delegating' | 'orchestrating' | 'verifying';
}

/**
 * The six who need a belay — named, with a human reason + closure rate.
 *
 * Ids here are the SAME ids @data/orgHierarchy gives these people (`b0`…`b5`
 * for the belay list, `f0`…`f45` for the filler below, in the same order). One
 * id space for one person: anything that joins the roster to the hierarchy —
 * or links out to a person's page — can key on the id instead of matching on
 * name. If you add or reorder people, change both files together.
 */
const BLOCKED: Member[] = [
  { id: 'b0', name: 'Maya P.', team: 'Growth', tokens: 231_000_000, closure: 41, blocked: true, status: 'blocked', reason: 'deploy pipeline — 3 retries' },
  { id: 'b1', name: 'Nia G.', team: 'Data', tokens: 118_000_000, closure: 42, blocked: true, status: 'blocked', reason: 'circling on flaky test' },
  { id: 'b2', name: 'Leo L.', team: 'Infra', tokens: 112_000_000, closure: 55, blocked: true, status: 'blocked', reason: 'same auth error, reopened 4×' },
  { id: 'b3', name: 'Tara S.', team: 'Design', tokens: 74_000_000, closure: 39, blocked: true, status: 'blocked', reason: 'cost climbing, no closure' },
  { id: 'b4', name: 'Bo M.', team: 'Data', tokens: 46_000_000, closure: 48, blocked: true, status: 'blocked', reason: 'stuck on migration' },
  { id: 'b5', name: 'Kai S.', team: 'Infra', tokens: 21_000_000, closure: 43, blocked: true, status: 'blocked', reason: 'rope slack — quiet 9 days' },
];

const FILLER_NAMES = [
  'Ana R.', 'Ben T.', 'Cara V.', 'Dev N.', 'Eli K.', 'Fay O.', 'Gus P.', 'Hana W.',
  'Ike J.', 'Jo A.', 'Kim D.', 'Lars M.', 'Mira B.', 'Ned C.', 'Ozzy F.', 'Priya S.',
  'Quin L.', 'Rae H.', 'Sam E.', 'Tom Y.', 'Uma G.', 'Vik R.', 'Wes T.', 'Xan P.',
  'Yara N.', 'Zed K.', 'Ava C.', 'Bao L.', 'Cy M.', 'Dara O.', 'Emi T.', 'Finn R.',
  'Gia H.', 'Hugo B.', 'Ira D.', 'Jax W.', 'Kira P.', 'Lena F.', 'Milo S.', 'Nell A.',
  'Omar V.', 'Pax N.', 'Rhea G.', 'Soren K.', 'Tess R.', 'Uri M.',
];

// What each (non-blocked) member is currently working on — the "Working on" column.
const WORK = [
  'Reviewing PR #482',
  'OTP rate-limit fix',
  'Onboarding wizard copy',
  'Digest endpoint tests',
  'Session-cache refactor',
  'Webhook flakiness on staging',
  'Jira sync polish',
  'Twin voice-call overlay',
  'Bitbucket connector cleanup',
  'Gmail extraction tweaks',
  'Dashboard graph polish',
  'Roster table pagination',
  'Auth guard hardening',
  'Cosmos query tuning',
  'Design tokens pass',
  'Mobile nav rework',
  'Notification badges',
  'Search-bar wiring',
  'Closure-rate metric',
  'Heatmap deprecation',
];

/** Deterministic pseudo-random in [0,1) — stable across reloads (no Math.random). */
const rand = (i: number) => {
  const x = Math.sin((i + 1) * 12.9898) * 43758.5453;
  return x - Math.floor(x);
};

export const buildMembers = (): Member[] => {
  const filler: Member[] = FILLER_NAMES.map((name, i) => {
    const r = rand(i);
    const r2 = rand(i + 100);
    const r3 = rand(i + 200);
    const status: CheckinStatus =
      r3 < 0.5 ? 'checked-in' : r3 < 0.72 ? 'in-progress' : r3 < 0.86 ? 'needs-input' : 'idle';
    return {
      // Same id the org hierarchy gives this person — see BLOCKED above.
      id: `f${i}`,
      name,
      team: TEAMS[i % TEAMS.length].key,
      // Long-tail distribution: a few heavy consumers, a long low tail.
      tokens: Math.round(2.6e8 * Math.pow(0.945, i) * (0.65 + 0.7 * r)),
      closure: Math.round(45 + 45 * r2),
      blocked: false,
      status,
      work: WORK[i % WORK.length],
    };
  });
  return [...BLOCKED, ...filler];
};

// Re-exported for the pages that already import it from here.
export { fmtTokens };

type ShowMode = 'all' | 'blocked';
type HeightMode = 'tokens' | 'closure';
type OrderMode = 'dist' | 'az';
/**
 * Which span "tokens" means. Calendar (Monday 00:00 → now) is the default so
 * the graph agrees with the Analytics page and the desktop app; `rolling` is
 * the trailing 7 days this widget used to show unconditionally, kept as an
 * explicit choice rather than a silent default.
 */
type BasisMode = 'calendar' | 'rolling';

/** Segmented two-option toggle, themed for the widget. */
const Segmented = <T extends string>({
  value,
  options,
  onChange,
}: {
  value: T;
  options: { key: T; label: string }[];
  onChange: (v: T) => void;
}) => (
  <div className="inline-flex rounded-full border border-white/10 bg-white/5 p-0.5">
    {options.map((o) => (
      <button
        key={o.key}
        type="button"
        onClick={() => onChange(o.key)}
        className={
          'rounded-full px-3.5 py-1.5 n-label-medium transition-colors ' +
          (value === o.key
            ? 'bg-white/10 text-text-primary'
            : 'text-text-secondary hover:text-text-primary')
        }
      >
        {o.label}
      </button>
    ))}
  </div>
);

export interface TeamOverviewGraphProps {
  /** Pre-scoped roster (e.g. one manager's subtree). Defaults to the full org. */
  members?: Member[];
  /** Overrides the "Team overview" heading — used when scoped to one person's subtree. */
  title?: string;
  /** Restricts the Team filter to these keys — used when scoped to one person's subtree. */
  teamOptions?: string[];
}

export const TeamOverviewGraph: React.FC<TeamOverviewGraphProps> = ({
  members: membersProp,
  title,
  teamOptions,
}) => {
  const [team, setTeam] = useState<'All' | TeamKey>('All');
  const [show, setShow] = useState<ShowMode>('all');
  const [height, setHeight] = useState<HeightMode>('tokens');
  const [basis, setBasis] = useState<BasisMode>('calendar');
  const [order, setOrder] = useState<OrderMode>('dist');
  const [teamMenu, setTeamMenu] = useState(false);
  const [search, setSearch] = useState('');
  // Hover-to-zoom: the bar under the cursor enlarges and a detail card is
  // anchored just above its tip. The bars live in an overflow-x container, so
  // the card is positioned with `fixed` (viewport coords) to avoid clipping.
  const [hovered, setHovered] = useState<Member | null>(null);
  const [anchor, setAnchor] = useState<{ cx: number; top: number } | null>(null);
  const navigate = useNavigate();

  // The card is now interactive (it has an Analytics button), so leaving the bar
  // gives a short grace period to cross the gap into the card — otherwise it'd
  // vanish the moment the cursor left the bar and the button would be unclickable.
  const dismissRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelDismiss = () => {
    if (dismissRef.current) clearTimeout(dismissRef.current);
    dismissRef.current = null;
  };
  const scheduleDismiss = () => {
    cancelDismiss();
    dismissRef.current = setTimeout(() => setHovered(null), 200);
  };

  const members = useMemo(() => membersProp ?? buildMembers(), [membersProp]);

  /**
   * The Team filter offers the teams actually present in `members`, rather than
   * a declared list. This used to read the six fixture team names, which meant
   * real mode offered six teams that don't exist while the real ones — sitting
   * right there in the data — never appeared at all. `teamOptions` still narrows
   * the list when the page is scoped to one person's subtree.
   */
  const teamKeysToShow = useMemo(() => {
    // 'No team' (orgSource's fallback label for someone with no team
    // assignment) isn't a real team — counting it here made the header read
    // "all 2 teams" when only one real team existed, and offered it as a
    // bogus filter option.
    const present = new Set(members.map((m) => m.team).filter((t) => t && t !== 'No team'));
    const named = TEAMS.map((t) => t.key).filter((k) => present.has(k));
    const rest = [...present].filter((k) => !TEAMS.some((t) => t.key === k)).sort();
    const all = [...named, ...rest];
    return teamOptions ? all.filter((k) => teamOptions.includes(k)) : all;
  }, [members, teamOptions]);
  // Tokens under the selected basis. A member whose device predates the
  // calendar window has no `tokensCalendar`, and falling back to the rolling
  // figure keeps their bar at its old height rather than collapsing it to
  // zero — a missing measurement, not an idle week.
  const tokensOf = (m: Member) => (basis === 'calendar' ? (m.tokensCalendar ?? m.tokens) : m.tokens);
  const metricOf = (m: Member) => (height === 'tokens' ? tokensOf(m) : m.closure);

  const scoped = useMemo(
    () => (team === 'All' ? members : members.filter((m) => m.team === team)),
    [members, team],
  );
  const blockedList = useMemo(() => scoped.filter((m) => m.blocked), [scoped]);
  const totalTokens = useMemo(
    () => scoped.reduce((s, m) => s + tokensOf(m), 0),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [scoped, basis],
  );

  const q = search.trim().toLowerCase();
  const isMatch = (m: Member) => q.length > 0 && m.name.toLowerCase().includes(q);

  const bars = useMemo(() => {
    const base = show === 'blocked' ? scoped.filter((m) => m.blocked) : scoped;
    const sorted = [...base].sort((a, b) =>
      order === 'az' ? a.name.localeCompare(b.name) : metricOf(b) - metricOf(a),
    );
    return sorted;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scoped, show, order, height, basis]);

  // Scale bar heights against the whole scoped team's max — so heights stay
  // consistent when toggling "Blocked only", and a lone blocked bar isn't
  // forced to full height just because it's the only one shown.
  const maxMetric = Math.max(1, ...scoped.map(metricOf));
  // A couple of bars don't earn a tall chart — shrink it so the "Needs a belay"
  // list becomes the focus instead of a lonely bar in empty space.
  const sparse = bars.length > 0 && bars.length < 3;
  const matchCount = useMemo(() => (q ? bars.filter(isMatch).length : 0), [bars, q]);

  return (
    <div className="flex flex-col gap-5 rounded-2xl border border-white/10 bg-white/[0.04] p-5 md:p-6">
      {/* Header */}
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="n-h4 text-text-primary">
            {title ?? 'Team overview'}{' '}
            <span className="n-p3 text-text-muted">
              ·{' '}
              {teamOptions
                ? `${teamKeysToShow.length} team${teamKeysToShow.length === 1 ? '' : 's'}`
                : `all ${teamKeysToShow.length} team${teamKeysToShow.length === 1 ? '' : 's'}`}
            </span>
          </h2>
          <p className="mt-0.5 n-label-regular text-text-muted">each bar is one member</p>
        </div>
        <button
          type="button"
          className="grid h-8 w-8 place-items-center rounded-lg border border-white/10 text-text-muted transition-colors hover:text-text-primary"
          aria-label="Widget options"
        >
          <MoreHorizontal size={16} />
        </button>
      </div>

      {/* Stat tiles */}
      <div className="grid grid-cols-3 gap-3">
        <div className="rounded-xl border border-white/10 bg-white/5 px-4 py-3">
          <p className="n-label-regular text-text-muted">Members</p>
          <p className="mt-1 n-h3 text-text-primary">{scoped.length}</p>
        </div>
        <div
          className="rounded-xl border px-4 py-3"
          style={{ borderColor: `${CORAL}59`, background: `${CORAL}1f` }}
        >
          <p className="n-label-regular" style={{ color: CORAL }}>
            Need a belay
          </p>
          <p className="mt-1 n-h3" style={{ color: CORAL }}>
            {blockedList.length}
          </p>
        </div>
        <div className="rounded-xl border border-white/10 bg-white/5 px-4 py-3">
          <p className="n-label-regular text-text-muted">Tokens (context)</p>
          <p className="mt-1 n-h3 font-mono text-text-primary">{fmtTokens(totalTokens)}</p>
        </div>
      </div>

      {/* Controls */}
      <div className="flex flex-wrap items-end gap-x-6 gap-y-4">
        {/* Team custom dropdown */}
        <div className="flex flex-col gap-1.5">
          <span className="n-label-regular text-text-muted">Team</span>
          <div className="relative">
            <button
              type="button"
              onClick={() => setTeamMenu((v) => !v)}
              className="flex min-w-[150px] items-center justify-between gap-2 rounded-lg border border-white/10 bg-white/5 px-3 py-2 n-p3 text-text-primary transition-colors hover:border-white/20"
            >
              <span className="flex items-center gap-2">
                <span
                  className="h-2.5 w-2.5 rounded-full"
                  style={{ background: team === 'All' ? 'transparent' : teamColor(team), border: team === 'All' ? '1.5px solid currentColor' : 'none' }}
                />
                {team === 'All' ? 'All teams' : team}
              </span>
              <ChevronDown size={15} className="text-text-muted" />
            </button>
            {teamMenu && (
              <>
                <div className="fixed inset-0 z-10" onClick={() => setTeamMenu(false)} />
                <div className="glass-dropdown absolute left-0 top-full z-20 mt-1 min-w-[170px] rounded-xl p-1">
                  {(['All', ...teamKeysToShow] as ('All' | TeamKey)[]).map((opt) => (
                    <button
                      key={opt}
                      type="button"
                      onClick={() => {
                        setTeam(opt);
                        setTeamMenu(false);
                      }}
                      className="flex w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-left n-p3 text-text-primary transition-colors hover:bg-white/5"
                    >
                      <span className="flex items-center gap-2">
                        <span
                          className="h-2.5 w-2.5 rounded-full"
                          style={{ background: opt === 'All' ? 'transparent' : teamColor(opt), border: opt === 'All' ? '1.5px solid currentColor' : 'none' }}
                        />
                        {opt === 'All' ? 'All teams' : opt}
                      </span>
                      {team === opt && <Check size={14} className="text-primary-light" />}
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
        </div>

        {/* Name search */}
        <div className="flex flex-col gap-1.5">
          <span className="n-label-regular text-text-muted">Find</span>
          <div className="relative w-[190px]">
            <Search
              size={14}
              className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-text-muted"
            />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Find a member…"
              aria-label="Find a member"
              className="w-full rounded-lg border border-white/10 bg-white/5 py-2 pl-8 pr-7 n-p3 text-text-primary placeholder-text-dim transition-colors focus:border-primary-border focus:bg-white/[0.08] focus:outline-none"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch('')}
                aria-label="Clear search"
                className="absolute right-2 top-1/2 grid h-5 w-5 -translate-y-1/2 place-items-center rounded text-text-muted transition-colors hover:text-text-primary"
              >
                <X size={13} />
              </button>
            )}
          </div>
        </div>

        <div className="flex flex-col gap-1.5">
          <span className="n-label-regular text-text-muted">Show</span>
          <Segmented
            value={show}
            onChange={setShow}
            options={[
              { key: 'all', label: 'All members' },
              { key: 'blocked', label: 'Blocked only' },
            ]}
          />
        </div>

        <div className="flex flex-col gap-1.5">
          <span className="n-label-regular text-text-muted">Height shows</span>
          <Segmented
            value={height}
            onChange={setHeight}
            options={[
              { key: 'tokens', label: 'Tokens' },
              { key: 'closure', label: 'Closure rate' },
            ]}
          />
        </div>

        {/* Governs the Total-tokens stat as well as bar height, so it stays
            visible even when height is showing closure rate. */}
        <div className="flex flex-col gap-1.5">
          <span className="n-label-regular text-text-muted">Tokens span</span>
          <Segmented
            value={basis}
            onChange={setBasis}
            options={[
              { key: 'calendar', label: 'This week' },
              { key: 'rolling', label: 'Last 7 days' },
            ]}
          />
        </div>

        <div className="flex flex-col gap-1.5">
          <span className="n-label-regular text-text-muted">Order</span>
          <Segmented
            value={order}
            onChange={setOrder}
            options={[
              { key: 'dist', label: 'Distribution' },
              { key: 'az', label: 'A–Z' },
            ]}
          />
        </div>

        {/* Metric legend — what the bar height means (kept out of the graph) */}
        <div className="ml-auto flex max-w-xs flex-col gap-1 self-end rounded-lg border border-white/10 bg-white/[0.03] px-3 py-2 n-label-regular leading-snug">
          <span className="text-text-muted">
            <span className="text-text-secondary">Tokens</span> — effort burned ·{' '}
            <span className="text-text-secondary">Closure</span> — % of work closed (vs reopened)
          </span>
          <span style={{ color: CORAL }}>coral — needs a belay (high effort, low closure)</span>
        </div>
      </div>

      {/* Bar chart */}
      <div className="flex flex-col gap-1.5">
        <div
          className={
            // Left-align on mobile: with many bars the row overflows, and
            // `justify-center` scrolls the TALLEST bars (sorted first) off the
            // left edge, leaving only short middle bars visible under a tall
            // empty void. Start-aligned, the tall bars show first and fill the
            // chart; center only once the bars actually fit (sm+). Shorter on
            // phones too, so a chart of mostly-small bars doesn't tower.
            'flex items-end justify-start sm:justify-center overflow-x-auto overflow-y-visible transition-[height] duration-200 ' +
            (sparse ? 'h-28 sm:h-32 ' : 'h-40 sm:h-56 ') +
            'gap-[3px] pt-6 sm:pt-8'
          }
        >
          {bars.map((m) => {
            // Height scaling. A few heavy users (200M+ tokens) used to flatten
            // everyone else against a linear max, so a real 35M contributor drew
            // the same 3% floor as someone with zero — an admin couldn't tell
            // "did a little" from "did nothing". Two fixes:
            //  • sqrt-compress token consumption so small-but-real usage gets a
            //    visibly taller bar while the whales stay tallest (ordering is
            //    preserved; exact figures live in the hover card). Closure is a
            //    0–100 rate already, so it stays linear.
            //  • anyone with real usage gets a solid bar floored at 8%; only a
            //    genuine zero/no-device member renders the short hollow stub
            //    below — so "did something" always reads differently from "nothing".
            const raw = metricOf(m);
            const isEmpty = raw <= 0;
            const frac = maxMetric > 0 ? raw / maxMetric : 0;
            const scaled = height === 'tokens' ? Math.sqrt(frac) : frac;
            const pct = isEmpty ? 4 : Math.max(8, scaled * 100);
            const isHovered = hovered?.id === m.id;
            const matched = isMatch(m);
            // A search highlights its match(es) the same way hover does, rather
            // than filtering the rest away — everyone else dims instead.
            const emphasize = isHovered || matched;
            const dimmed = q.length > 0 && !emphasize;
            // Only a search match labels its bar. Picking a team used to label
            // every bar, but the tip labels truncate to a few characters at this
            // width — so a scoped team now reads exactly like the all-teams view,
            // and the hover card stays the place you get a name.
            const namesVisible = matched;
            const barColor = m.blocked ? CORAL : ACCENT;
            return (
              <div
                key={m.id}
                onMouseEnter={(e) => {
                  cancelDismiss();
                  // Anchor above the bar's TIP: column bottom minus the bar's
                  // pixel height (measured before the zoom transform applies).
                  const r = e.currentTarget.getBoundingClientRect();
                  setAnchor({ cx: r.left + r.width / 2, top: r.bottom - (pct / 100) * r.height });
                  setHovered(m);
                }}
                onMouseLeave={scheduleDismiss}
                // The bar itself is the shortcut the hover card's button offers —
                // the cursor already promised it was clickable.
                onClick={() => navigate(`/analytics/${m.id}`, { state: { name: m.name } })}
                role="button"
                tabIndex={0}
                aria-label={`Open ${m.name}'s analytics`}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    navigate(`/analytics/${m.id}`, { state: { name: m.name } });
                  }
                }}
                className="relative flex h-full min-w-[7px] flex-1 cursor-pointer flex-col items-center justify-end"
                style={{ zIndex: emphasize ? 20 : undefined, maxWidth: namesVisible ? 72 : 44 }}
              >
                {/* Blocked marker: "person" head — team shows on hover (below), same
                    as everyone else's name; an always-on chip here used to overlap
                    its neighbors whenever two blocked bars from the same team sat
                    close together. */}
                {m.blocked && (
                  <div
                    className="pointer-events-none absolute flex flex-col items-center"
                    style={{ bottom: `${pct}%` }}
                  >
                    <span className="h-2.5 w-2.5 rounded-full" style={{ background: CORAL }} />
                  </div>
                )}

                {/* Member name above each bar — scoped to one team, or a search match */}
                {namesVisible && (
                  <span
                    className="pointer-events-none absolute inset-x-0 truncate px-0.5 text-center text-[10px] font-medium leading-tight text-text-secondary"
                    style={{
                      bottom: `calc(${pct}% + ${m.blocked ? 16 : 4}px)`,
                      color: m.blocked ? CORAL : matched ? '#EEF0F8' : undefined,
                    }}
                  >
                    {m.name}
                  </span>
                )}
                <div
                  className="w-full rounded-t-[3px] transition-all duration-150"
                  style={{
                    height: `${pct}%`,
                    // Empty = no usage/no device: a hollow stub (transparent
                    // fill) with a solid outline — blue normally, coral if they
                    // need a belay — so it reads as a real empty slot, never a
                    // solid coloured bar that looks like real work.
                    background: isEmpty ? 'transparent' : barColor,
                    border: isEmpty ? `1.5px solid ${barColor}` : undefined,
                    borderBottom: isEmpty
                      ? `1.5px solid ${barColor}`
                      : `3px solid ${matched ? '#EEF0F8' : teamColor(m.team)}`,
                    opacity: dimmed ? 0.25 : emphasize ? 1 : isEmpty ? 0.9 : m.blocked ? 1 : 0.85,
                    filter: emphasize ? 'brightness(1.32) saturate(1.05)' : 'none',
                    boxShadow: emphasize ? `0 4px 14px ${matched ? '#EEF0F8' : barColor}55` : 'none',
                  }}
                />
              </div>
            );
          })}
        </div>
        <div className="flex items-center justify-between n-label-regular text-text-muted">
          <span>← higher consumption</span>
          <span>lower consumption →</span>
        </div>
        {q && matchCount === 0 ? (
          <p className="mt-0.5 n-label-regular text-text-muted">No one matches “{search.trim()}” in this view.</p>
        ) : q ? (
          <p className="mt-0.5 n-label-regular" style={{ color: ACCENT }}>
            {matchCount} {matchCount === 1 ? 'match' : 'matches'} highlighted
          </p>
        ) : (
          sparse &&
          show === 'blocked' && (
            <p className="mt-0.5 n-label-regular text-text-muted">
              {bars.length} of {scoped.length} in {team === 'All' ? 'the org' : team}{' '}
              {bars.length === 1 ? 'needs' : 'need'} a belay — the list below has the detail.
            </p>
          )
        )}
      </div>

      {/* Hover detail card — anchored above the bar's tip, clamped to viewport */}
      {hovered &&
        anchor &&
        (() => {
          const W = 236;
          const left = Math.max(8, Math.min(anchor.cx - W / 2, window.innerWidth - W - 8));
          const top = Math.max(8, anchor.top - 190);
          const caretLeft = Math.max(12, Math.min(anchor.cx - left - 5, W - 20));
          return (
            <div
              className="glass-dropdown fixed z-50 rounded-xl p-3.5"
              style={{ width: W, left, top }}
              onMouseEnter={cancelDismiss}
              onMouseLeave={scheduleDismiss}
            >
              {/* caret pointing down at the bar */}
              <span
                aria-hidden
                className="glass-dropdown absolute h-2.5 w-2.5 rotate-45 rounded-[2px]"
                style={{ bottom: -5, left: caretLeft }}
              />
              <div className="flex items-center gap-2">
            <UserAvatar name={hovered.name} avatarUrl={hovered.avatarUrl} size={28} />
            <span className="n-p3-medium text-text-primary">{hovered.name}</span>
            <span
              className="rounded-md px-2 py-0.5 text-[11px] font-medium leading-none"
              style={{ background: `${teamColor(hovered.team)}22`, color: teamColor(hovered.team) }}
            >
              {hovered.team}
            </span>
          </div>
          <div className="mt-2.5 flex flex-col gap-1.5">
            <div className="flex items-center justify-between">
              <span className="n-label-regular text-text-muted">Consumption</span>
              <span className="n-label-medium text-text-primary">{fmtTokens(tokensOf(hovered))} tokens</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="n-label-regular text-text-muted">Closure rate</span>
              <span className="n-label-medium text-text-primary">{hovered.closure}%</span>
            </div>
          </div>
          <div
            className="mt-2.5 rounded-lg px-2.5 py-1.5 n-label-regular"
            style={
              hovered.blocked
                ? { background: `${CORAL}1f`, color: CORAL }
                : { background: `${TEAL}1f`, color: TEAL }
            }
          >
            {hovered.blocked ? `Needs a belay — ${hovered.reason}` : 'On track'}
              </div>

              {/* Straight into this person's full analytics */}
              <button
                type="button"
                onClick={() =>
                  navigate(`/analytics/${hovered.id}`, {
                    state: { name: hovered.name, team: hovered.team },
                  })
                }
                className="n-btn n-btn-secondary n-btn-sm mt-2.5 w-full"
              >
                <BarChart3 size={13} className="mr-1.5" />
                Analytics
              </button>
            </div>
          );
        })()}

      {/* Needs a belay list */}
      <div className="flex flex-col gap-2">
        <div className="flex items-center gap-2">
          <AlertTriangle size={16} style={{ color: CORAL }} />
          <h3 className="n-p3-medium text-text-primary">Needs a belay</h3>
          <span className="n-label-regular text-text-muted">— reach out privately, never public</span>
        </div>
        {blockedList.length === 0 ? (
          <p className="rounded-xl border border-dashed border-white/10 bg-white/[0.02] px-4 py-4 n-p3 text-text-muted">
            Nobody needs a belay in this view.
          </p>
        ) : (
          <div className="flex flex-col gap-2">
            {blockedList.map((m) => (
              // Fixed-column grid so name / team / reason / closure line up across
              // every row, regardless of how long any name or team label is.
              <div
                key={m.id}
                className="grid grid-cols-[11rem_5.5rem_minmax(0,1fr)_auto] items-center gap-3 rounded-xl border border-white/[0.07] bg-white/[0.03] px-4 py-3"
                style={{ borderLeft: `3px solid ${CORAL}` }}
              >
                <span className="flex min-w-0 items-center gap-2" title={m.name}>
                  <UserAvatar name={m.name} avatarUrl={m.avatarUrl} size={24} />
                  <span className="truncate n-p3-medium text-text-primary">{m.name}</span>
                </span>
                <span
                  className="max-w-full justify-self-start truncate rounded-md px-2 py-0.5 text-[11px] font-medium leading-none"
                  style={{ background: `${teamColor(m.team)}22`, color: teamColor(m.team) }}
                  title={m.team}
                >
                  {m.team}
                </span>
                <span className="truncate n-p3 text-text-secondary" title={m.reason}>
                  {m.reason}
                </span>
                <span className="justify-self-end whitespace-nowrap font-mono n-label-regular text-text-muted">
                  {m.closure}% closure
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};

export default TeamOverviewGraph;
