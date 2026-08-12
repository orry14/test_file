import React, { useMemo, useState } from 'react';
import type { TeamInsight } from '@ropeteam/contracts';
import { fmtTokens } from '@ropeteam/core';
import {
  CLIMB_EDGE_STYLE,
  CLIMB_TONE_COLOR,
  ClimbField,
  climbInsightTone,
} from './ClimbField.js';
import {
  AlertTriangleIcon,
  CheckCircleIcon,
  CheckIcon,
  GraduationCapIcon,
  PartyPopperIcon,
  SproutIcon,
} from './icons.js';
import type {
  ClimbDataSource,
  ClimbEdgeKind,
  ClimbInsightTone,
  ClimbMember,
  ClimbSignals,
} from './types.js';

/**
 * The Climb — the org as a spatial insight layer, shared by the web dashboard
 * and the desktop app. The wall, the legend + stat tiles, the edge toggles and
 * the "Needs you now" rail; each app supplies members already shaped, its own
 * digest-derived signals (buildClimbSignals), and a ClimbDataSource for the
 * mark-handled write. The web app's rendering is the reference look.
 */

const EDGE_FILTERS: { kind: ClimbEdgeKind; label: string }[] = [
  { kind: 'work', label: 'Worked together' },
  { kind: 'team', label: 'Team' },
  { kind: 'report', label: 'Reporting' },
  { kind: 'belay', label: 'Blockers' },
];

const CORAL = 'var(--belay, #e5484d)';

/** The web dashboard's INSIGHT_TONE row tints. */
const INSIGHT_TONE: Record<TeamInsight['kind'], string> = {
  'repeat-blocker': 'border-error/35 bg-error/[0.09]',
  'aging-blocker': 'border-error/30 bg-error/[0.07]',
  'quiet-risk': 'border-error/25 bg-error/[0.05]',
  'coverage-gap': 'border-accent-amber/30 bg-accent-amber/[0.07]',
  'systemic-churn': 'border-accent-amber/30 bg-accent-amber/[0.07]',
  collision: 'border-accent-amber/30 bg-accent-amber/[0.07]',
  fragmentation: 'border-accent-amber/25 bg-accent-amber/[0.05]',
  concentration: 'border-white/10 bg-white/[0.03]',
  ramping: 'border-white/10 bg-white/[0.03]',
  'model-fit': 'border-white/10 bg-white/[0.03]',
  'knowledge-spread': 'border-success/20 bg-success/[0.05]',
  'unacknowledged-win': 'border-success/25 bg-success/[0.06]',
};

/** Positive and contextual findings get their own mark — not every row is a problem. */
const insightIcon = (kind: TeamInsight['kind'], severity: string): React.ReactNode => {
  if (kind === 'unacknowledged-win')
    return <PartyPopperIcon size={14} className="mt-0.5 shrink-0 text-success" />;
  if (kind === 'knowledge-spread')
    return <SproutIcon size={14} className="mt-0.5 shrink-0 text-success" />;
  if (kind === 'ramping')
    return <GraduationCapIcon size={14} className="mt-0.5 shrink-0 text-text-secondary" />;
  return (
    <AlertTriangleIcon
      size={14}
      className={`mt-0.5 shrink-0 ${severity === 'high' ? 'text-error' : 'text-accent-amber'}`}
    />
  );
};

const fmtUsd = (n: number): string =>
  `$${n >= 1000 ? n.toLocaleString('en-US', { maximumFractionDigits: 0 }) : n.toFixed(2)}`;

/** A blocked member with no insight row still deserves a rail entry. */
interface RailRow {
  key: string;
  tone: ClimbInsightTone;
  title: string;
  detail?: string;
  action?: string;
  memberIds: string[];
  insight?: TeamInsight;
}

export interface ClimbSurfaceProps {
  members: ClimbMember[];
  signals?: ClimbSignals | null;
  dataSource: ClimbDataSource;
  colorOf: (group: string) => string;
  mountainSrc: string;
  showCost?: boolean;
  /** Devices actually reporting — 0 renders the tokens tile as an em dash. */
  deviceCount?: number;
  loading?: boolean;
  error?: boolean;
  /** The page's title block, rendered left of the edge toggles. */
  header?: React.ReactNode;
  /** Replaces the grid while the roster itself is still loading. */
  loadingState?: React.ReactNode;
  /** Empty-wall copy once loading settled without an error. */
  emptyText?: React.ReactNode;
  onOpenMember?: (id: string) => void;
}

export const ClimbSurface: React.FC<ClimbSurfaceProps> = ({
  members,
  signals,
  dataSource,
  colorOf,
  mountainSrc,
  showCost = false,
  deviceCount = 0,
  loading = false,
  error = false,
  header,
  loadingState,
  emptyText = 'The wall fills in as your team works — install the desktop app to put them on it.',
  onOpenMember,
}) => {
  const [visible, setVisible] = useState<Record<ClimbEdgeKind, boolean>>({
    work: true,
    team: false,
    report: true,
    belay: true,
  });
  const [focusIds, setFocusIds] = useState<string[] | null>(null);
  // Findings ticked off in this session, hidden ahead of the server's answer.
  const [dismissed, setDismissed] = useState<Set<string>>(new Set());

  // With one team the org chart gives the ropes nothing to say, so the wall
  // ropes by each climber's dominant project this week instead.
  const ropeBasis = useMemo<'team' | 'project'>(() => {
    const teams = new Set(members.map((m) => m.team).filter((t) => t && t !== 'No team'));
    return teams.size <= 1 ? 'project' : 'team';
  }, [members]);

  // The queue the pulses point at: findings ranked worst-first, then blocked
  // members the detectors didn't already name — help call never hides.
  const rail = useMemo<RailRow[]>(() => {
    const order: Record<ClimbInsightTone, number> = { danger: 0, warn: 1, calm: 2, good: 3 };
    const rows: RailRow[] = (signals?.insights ?? [])
      .filter((i) => i.key && !dismissed.has(i.key))
      .map((i) => ({
        key: i.key,
        tone: climbInsightTone(i.kind),
        title: i.title,
        detail: i.detail,
        action: i.action,
        memberIds: i.memberIds ?? [],
        insight: i,
      }))
      .sort(
        (a, b) =>
          Number(b.insight?.severity === 'high') - Number(a.insight?.severity === 'high') ||
          order[a.tone] - order[b.tone],
      );
    const named = new Set(rows.flatMap((r) => r.memberIds));
    for (const m of members) {
      if (!m.blocked || named.has(m.id)) continue;
      rows.unshift({
        key: `belay-${m.id}`,
        tone: 'danger',
        title: `${m.name} needs help`,
        detail: m.reason || undefined,
        action: 'Reach out privately',
        memberIds: [m.id],
      });
    }
    return rows;
  }, [signals, dismissed, members]);

  const markHandled = (ins: TeamInsight): void => {
    setDismissed((prev) => new Set(prev).add(ins.key));
    dataSource
      .markInsightHandled({
        insightKey: ins.key,
        windowFrom: signals?.windowFrom,
        ...(ins.kind === 'unacknowledged-win' ? { acknowledge: true } : { handled: true }),
      })
      .catch(() => {
        setDismissed((prev) => {
          const next = new Set(prev);
          next.delete(ins.key);
          return next;
        });
      });
  };

  const activeNow = members.filter((m) => m.active).length;
  const belayCount = members.filter((m) => m.blocked).length;
  const spendToday = members.reduce((s, m) => s + (m.costToday || 0), 0);
  const tokensToday = members.reduce((s, m) => s + (m.tokensToday || 0), 0);
  const allClear = Boolean(signals?.allClear) && belayCount === 0 && rail.length === 0;

  const emptyMessage = loading
    ? 'Loading your team…'
    : error
      ? 'Couldn’t load your team right now.'
      : emptyText;

  const toggles = (
    <div className="flex flex-wrap items-center gap-2">
      {EDGE_FILTERS.map(({ kind, label }) => (
        <button
          key={kind}
          type="button"
          aria-pressed={visible[kind]}
          onClick={() => setVisible((v) => ({ ...v, [kind]: !v[kind] }))}
          className={
            'flex items-center gap-2 rounded-full border px-3.5 py-1.5 n-label-medium transition-colors ' +
            (visible[kind]
              ? 'border-primary-border bg-primary-bg text-primary-light'
              : 'border-white/10 bg-white/[0.03] text-text-secondary hover:text-text-primary')
          }
        >
          <span
            className="inline-block h-1 w-4 rounded-full"
            style={{ background: CLIMB_EDGE_STYLE[kind].color, opacity: visible[kind] ? 1 : 0.35 }}
          />
          {label}
        </button>
      ))}
    </div>
  );

  return (
    <div className="rt-climb flex flex-col gap-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        {header}
        {toggles}
      </div>

      {loadingState ?? (
        <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_340px]">
          {/* self-start: the rail can be far taller than the wall — stretched, the
              mountain top-aligns over a void and the legend sinks to the card's
              bottom. Sticky keeps the wall in view while the rail scrolls. */}
          <div className="relative self-start rounded-2xl border border-white/10 bg-white/[0.03] p-2 sm:p-4 xl:sticky xl:top-4">
            <ClimbField
              members={members}
              ropeBasis={ropeBasis}
              visible={visible}
              signals={signals}
              focusIds={focusIds}
              colorOf={colorOf}
              mountainSrc={mountainSrc}
              emptyMessage={emptyMessage}
              onSelect={onOpenMember ? (m) => onOpenMember(m.id) : undefined}
            />

            {/* Legend + stat tiles: in-flow below the wall on small screens,
                overlaid on the faded bottom corners from md up. */}
            <div className="pointer-events-none mt-3 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between md:absolute md:inset-x-4 md:bottom-4 md:mt-0">
              <div className="pointer-events-auto w-fit rounded-xl border border-white/10 bg-black/40 p-3 backdrop-blur-md">
                <p className="n-label-semibold text-text-secondary">Legend</p>
                <div className="mt-2 flex flex-col gap-1.5">
                  <span className="n-label-regular text-text-muted">
                    {ropeBasis === 'project' ? 'Rope = project · this week' : 'Rope = team'}
                  </span>
                  {EDGE_FILTERS.map(({ kind }) => (
                    <span key={kind} className="flex items-center gap-2 n-label-regular text-text-muted">
                      <span
                        className="inline-block w-5 border-t border-dashed"
                        style={{ borderColor: CLIMB_EDGE_STYLE[kind].color }}
                      />
                      {CLIMB_EDGE_STYLE[kind].label}
                    </span>
                  ))}
                  <span className="flex items-center gap-2 n-label-regular text-text-muted">
                    <span
                      className="inline-block h-3 w-3 rounded-full border"
                      style={{ borderColor: CORAL }}
                    />
                    Needs help / urgent finding
                  </span>
                  {signals && (
                    <>
                      <span className="flex items-center gap-2 n-label-regular text-text-muted">
                        <span className="inline-block h-3 w-3 rounded-full border border-dashed border-white/30" />
                        No report in the digest
                      </span>
                      <span className="n-label-regular text-text-muted">
                        Bigger disc = more shipped impact
                      </span>
                    </>
                  )}
                </div>
              </div>

              <div className="pointer-events-auto grid grid-cols-3 gap-2">
                <div className="rounded-xl border border-white/10 bg-black/40 px-3.5 py-2.5 backdrop-blur-md">
                  <p className="whitespace-nowrap n-label-regular text-text-muted">Active now</p>
                  <p className="mt-1 n-h3 text-text-primary">{activeNow}</p>
                </div>
                <div
                  className="rounded-xl border px-3.5 py-2.5 backdrop-blur-md"
                  style={{
                    borderColor: `color-mix(in srgb, ${CORAL} 35%, transparent)`,
                    background: `color-mix(in srgb, ${CORAL} 10%, transparent)`,
                  }}
                >
                  <p className="whitespace-nowrap n-label-regular" style={{ color: CORAL }}>
                    Needs help
                  </p>
                  <p className="mt-1 n-h3" style={{ color: CORAL }}>
                    {belayCount}
                  </p>
                </div>
                <div className="rounded-xl border border-white/10 bg-black/40 px-3.5 py-2.5 backdrop-blur-md">
                  <p className="whitespace-nowrap n-label-regular text-text-muted">
                    {showCost ? 'AI spend today' : 'Tokens today'}
                  </p>
                  <p className="mt-1 font-mono n-h3 text-text-primary">
                    {deviceCount === 0 ? '—' : showCost ? fmtUsd(spendToday) : fmtTokens(tokensToday)}
                  </p>
                </div>
              </div>
            </div>
          </div>

          {/* Needs you now — the queue the pulses point at. Hover a row and the
              wall dims to the people it's about; the tick is the same
              mark-handled the Overview records. */}
          <div className="flex flex-col gap-3 rounded-2xl border border-white/10 bg-white/[0.03] p-4">
            <p className="n-label-semibold uppercase tracking-wide text-text-muted">
              {allClear ? 'All clear' : 'Needs you now'}
            </p>

            {allClear && (
              <div className="flex items-start gap-2.5 rounded-xl border border-success/25 bg-success/[0.06] px-3.5 py-3">
                <CheckCircleIcon size={15} className="mt-0.5 shrink-0 text-success" />
                <p className="n-p3 text-text-secondary">
                  Nothing needs you — no blockers, no findings. The wall below is just the team
                  working.
                </p>
              </div>
            )}

            {!signals && !allClear && rail.length === 0 && (
              <p className="n-p3 text-text-muted">
                Findings appear once a team digest exists — open Overview to generate one, then this
                rail ranks what to act on and lights up who it's about.
              </p>
            )}

            {rail.slice(0, 8).map((row) => {
              const clickable = row.memberIds.length > 0;
              const open = () => {
                if (row.memberIds[0]) onOpenMember?.(row.memberIds[0]);
              };
              return (
                <div
                  key={row.key}
                  role={clickable ? 'button' : undefined}
                  tabIndex={clickable ? 0 : undefined}
                  onMouseEnter={() => setFocusIds(clickable ? row.memberIds : null)}
                  onMouseLeave={() => setFocusIds(null)}
                  onClick={open}
                  onKeyDown={(e) => {
                    if ((e.key === 'Enter' || e.key === ' ') && row.memberIds[0]) {
                      e.preventDefault();
                      open();
                    }
                  }}
                  className={
                    'flex items-start gap-2.5 rounded-xl border px-3.5 py-3 text-left transition-colors ' +
                    (clickable ? 'cursor-pointer hover:border-white/25 ' : '') +
                    (row.insight ? INSIGHT_TONE[row.insight.kind] : 'border-error/35 bg-error/[0.09]')
                  }
                >
                  {row.insight ? (
                    insightIcon(row.insight.kind, row.insight.severity)
                  ) : (
                    <span
                      className="mt-1 inline-block h-2.5 w-2.5 shrink-0 rounded-full"
                      style={{ background: CORAL }}
                    />
                  )}
                  <div className="min-w-0 flex-1">
                    <p className="n-p3-medium text-text-primary">{row.title}</p>
                    {row.detail && (
                      <p className="mt-0.5 line-clamp-2 n-label-regular text-text-secondary">{row.detail}</p>
                    )}
                    {row.action && <p className="mt-1 n-label-medium text-text-muted">→ {row.action}</p>}
                  </div>
                  {row.insight && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        markHandled(row.insight as TeamInsight);
                      }}
                      title={
                        row.insight.kind === 'unacknowledged-win'
                          ? 'Mark as acknowledged'
                          : 'Mark as handled'
                      }
                      aria-label="Mark as handled"
                      className="grid h-6 w-6 shrink-0 place-items-center rounded-full border border-white/15 text-text-muted transition-colors hover:border-success/60 hover:text-success"
                    >
                      <CheckIcon size={12} />
                    </button>
                  )}
                </div>
              );
            })}

            {rail.length > 8 && (
              <p className="n-label-regular text-text-muted">+{rail.length - 8} more on the Overview page.</p>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
