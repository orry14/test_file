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

const CORAL = 'var(--rtc-coral, #e5484d)';
const mix = (color: string, pct: number): string =>
  `color-mix(in srgb, ${color} ${pct}%, transparent)`;

/** Web's INSIGHT_TONE row tints, translated off Tailwind. */
const ROW_TONE: Record<TeamInsight['kind'], { bc: string; bg: string }> = {
  'repeat-blocker': { bc: mix(CORAL, 35), bg: mix(CORAL, 9) },
  'aging-blocker': { bc: mix(CORAL, 30), bg: mix(CORAL, 7) },
  'quiet-risk': { bc: mix(CORAL, 25), bg: mix(CORAL, 5) },
  'coverage-gap': { bc: mix('var(--rtc-amber)', 30), bg: mix('var(--rtc-amber)', 7) },
  'systemic-churn': { bc: mix('var(--rtc-amber)', 30), bg: mix('var(--rtc-amber)', 7) },
  fragmentation: { bc: mix('var(--rtc-amber)', 25), bg: mix('var(--rtc-amber)', 5) },
  concentration: { bc: 'rgba(255,255,255,0.1)', bg: 'rgba(255,255,255,0.03)' },
  ramping: { bc: 'rgba(255,255,255,0.1)', bg: 'rgba(255,255,255,0.03)' },
  'model-fit': { bc: 'rgba(255,255,255,0.1)', bg: 'rgba(255,255,255,0.03)' },
  'knowledge-spread': { bc: mix('var(--rtc-green)', 20), bg: mix('var(--rtc-green)', 5) },
  'unacknowledged-win': { bc: mix('var(--rtc-green)', 25), bg: mix('var(--rtc-green)', 6) },
};
const BELAY_ROW_TONE = { bc: mix(CORAL, 35), bg: mix(CORAL, 9) };

/** Positive and contextual findings get their own mark — not every row is a problem. */
const insightIcon = (kind: TeamInsight['kind'], severity: string): React.ReactNode => {
  if (kind === 'unacknowledged-win')
    return <PartyPopperIcon size={14} className="rt-climb-icn" style={{ color: 'var(--rtc-green)' }} />;
  if (kind === 'knowledge-spread')
    return <SproutIcon size={14} className="rt-climb-icn" style={{ color: 'var(--rtc-green)' }} />;
  if (kind === 'ramping')
    return <GraduationCapIcon size={14} className="rt-climb-icn" style={{ color: 'var(--rtc-text2)' }} />;
  return (
    <AlertTriangleIcon
      size={14}
      className="rt-climb-icn"
      style={{ color: severity === 'high' ? CORAL : 'var(--rtc-amber)' }}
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
    <div className="rt-climb-toggles">
      {EDGE_FILTERS.map(({ kind, label }) => (
        <button
          key={kind}
          type="button"
          aria-pressed={visible[kind]}
          onClick={() => setVisible((v) => ({ ...v, [kind]: !v[kind] }))}
          className={`rt-climb-toggle${visible[kind] ? ' active' : ''}`}
        >
          <span
            className="rt-climb-toggle-swatch"
            style={{ background: CLIMB_EDGE_STYLE[kind].color, opacity: visible[kind] ? 1 : 0.35 }}
          />
          {label}
        </button>
      ))}
    </div>
  );

  return (
    <div className="rt-climb">
      <div className="rt-climb-head">
        {header}
        {toggles}
      </div>

      {loadingState ?? (
        <div className="rt-climb-grid">
          <div className="rt-climb-wall">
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
            <div className="rt-climb-foot">
              <div className="rt-climb-legend">
                <p className="rt-climb-legend-title">Legend</p>
                <div className="rt-climb-legend-rows">
                  <span className="rt-climb-legend-row">
                    {ropeBasis === 'project' ? 'Rope = project · this week' : 'Rope = team'}
                  </span>
                  {EDGE_FILTERS.map(({ kind }) => (
                    <span key={kind} className="rt-climb-legend-row">
                      <span
                        className="rt-climb-legend-line"
                        style={{ borderColor: CLIMB_EDGE_STYLE[kind].color }}
                      />
                      {CLIMB_EDGE_STYLE[kind].label}
                    </span>
                  ))}
                  <span className="rt-climb-legend-row">
                    <span className="rt-climb-legend-dot" style={{ borderColor: CORAL }} />
                    Needs help / urgent finding
                  </span>
                  {signals && (
                    <>
                      <span className="rt-climb-legend-row">
                        <span
                          className="rt-climb-legend-dot"
                          style={{ borderStyle: 'dashed', borderColor: 'rgba(255,255,255,0.3)' }}
                        />
                        No report in the digest
                      </span>
                      <span className="rt-climb-legend-row">
                        Bigger disc = more shipped impact
                      </span>
                    </>
                  )}
                </div>
              </div>

              <div className="rt-climb-tiles">
                <div className="rt-climb-tile">
                  <p className="rt-climb-tile-k">Active now</p>
                  <p className="rt-climb-tile-v">{activeNow}</p>
                </div>
                <div
                  className="rt-climb-tile"
                  style={{ borderColor: mix(CORAL, 35), background: mix(CORAL, 10) }}
                >
                  <p className="rt-climb-tile-k" style={{ color: CORAL }}>
                    Needs help
                  </p>
                  <p className="rt-climb-tile-v" style={{ color: CORAL }}>
                    {belayCount}
                  </p>
                </div>
                <div className="rt-climb-tile">
                  <p className="rt-climb-tile-k">{showCost ? 'AI spend today' : 'Tokens today'}</p>
                  <p className="rt-climb-tile-v mono">
                    {deviceCount === 0 ? '—' : showCost ? fmtUsd(spendToday) : fmtTokens(tokensToday)}
                  </p>
                </div>
              </div>
            </div>
          </div>

          {/* Needs you now — the queue the pulses point at. Hover a row and the
              wall dims to the people it's about; the tick is the same
              mark-handled the Overview records. */}
          <div className="rt-climb-rail">
            <p className="rt-climb-rail-title">{allClear ? 'All clear' : 'Needs you now'}</p>

            {allClear && (
              <div className="rt-climb-allclear">
                <CheckCircleIcon size={15} className="rt-climb-icn" style={{ color: 'var(--rtc-green)' }} />
                <p>
                  Nothing needs you — no blockers, no findings. The wall below is just the team
                  working.
                </p>
              </div>
            )}

            {!signals && !allClear && rail.length === 0 && (
              <p className="rt-climb-hint">
                Findings appear once a team digest exists — open Overview to generate one, then this
                rail ranks what to act on and lights up who it's about.
              </p>
            )}

            {rail.slice(0, 8).map((row) => {
              const tone = row.insight ? ROW_TONE[row.insight.kind] : BELAY_ROW_TONE;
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
                  className={`rt-climb-row${clickable ? ' clickable' : ''}`}
                  style={
                    {
                      '--rt-climb-row-bc': tone.bc,
                      '--rt-climb-row-bg': tone.bg,
                    } as React.CSSProperties
                  }
                >
                  {row.insight ? (
                    insightIcon(row.insight.kind, row.insight.severity)
                  ) : (
                    <span className="rt-climb-dot" />
                  )}
                  <div className="rt-climb-row-body">
                    <p className="rt-climb-row-title">{row.title}</p>
                    {row.detail && <p className="rt-climb-row-detail">{row.detail}</p>}
                    {row.action && <p className="rt-climb-row-action">→ {row.action}</p>}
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
                      className="rt-climb-tick"
                    >
                      <CheckIcon size={12} />
                    </button>
                  )}
                </div>
              );
            })}

            {rail.length > 8 && (
              <p className="rt-climb-more">+{rail.length - 8} more on the Overview page.</p>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
