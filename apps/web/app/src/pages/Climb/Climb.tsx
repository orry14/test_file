import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import clsx from 'clsx';
import { Check, CheckCircle2 } from 'lucide-react';
import { useAppSelector } from '@store/store';
import { selectActiveOrg } from '@store/slices/userSlice';
import { useOrgSource } from '@data/orgSource';
import { LoadingState } from '@components/Feedback/LoadingState';
import { CORAL } from '@components/Dashboard/TeamOverviewGraph';
import { INSIGHT_TONE, insightIcon } from '@components/Dashboard/TeamStoryCard';
import {
  ClimbField,
  EDGE_STYLE,
  insightTone,
  type ClimbSignals,
  type EdgeKind,
} from '@components/Climb/ClimbField';
import { fmtTokens } from '@data/format';
import { fmtUsd, useShowCost } from '@data/showCost';
import { ropeteamApi, type ApiTeamDigest, type ApiTeamInsight } from '@services/api';
import { withAlpha } from '@services/theme';

/**
 * The Climb — the org as a spatial insight layer. The same digest Overview
 * reads (one cached fetch, no new generation) pins its findings to the people
 * they're about: climbers sized by shipped impact, one rope per team, work
 * edges where two people touched the same project, a pulse where attention is
 * needed, and a ranked "Needs you now" rail that highlights who each finding
 * points at.
 */

const EDGE_FILTERS: { kind: EdgeKind; label: string }[] = [
  { kind: 'work', label: 'Worked together' },
  { kind: 'team', label: 'Team' },
  { kind: 'report', label: 'Reporting' },
  { kind: 'belay', label: 'Blockers' },
];

const DAY_MS = 86_400_000;

/** A blocked member with no insight row still deserves a rail entry. */
interface RailRow {
  key: string;
  tone: 'danger' | 'warn' | 'good' | 'calm';
  title: string;
  detail?: string;
  action?: string;
  memberIds: string[];
  insight?: ApiTeamInsight;
}

export const Climb: React.FC = () => {
  const org = useOrgSource();
  const activeOrg = useAppSelector(selectActiveOrg);
  const navigate = useNavigate();
  const showCost = useShowCost();
  const [visible, setVisible] = useState<Record<EdgeKind, boolean>>({
    work: true,
    team: false,
    report: true,
    belay: true,
  });
  const [digest, setDigest] = useState<ApiTeamDigest | null>(null);
  const [focusIds, setFocusIds] = useState<string[] | null>(null);
  // Findings ticked off in this session, hidden ahead of the server's answer.
  const [dismissed, setDismissed] = useState<Set<string>>(new Set());
  const cancelled = useRef(false);

  useEffect(() => {
    cancelled.current = false;
    // No args → the same cached This-Week digest Overview shows. A 403 (not a
    // manager) or a missing digest both land as null and the wall still works.
    ropeteamApi
      .teamDigest({})
      .then((d) => {
        if (!cancelled.current && d && (d.headline || (d.items ?? []).length)) setDigest(d);
      })
      .catch(() => undefined);
    return () => {
      cancelled.current = true;
    };
  }, []);

  const signals = useMemo<ClimbSignals | null>(() => {
    if (!digest) return null;
    const facts = new Map<string, { shipped: number; doing: number; blocked: number; impact: number }>();
    for (const it of digest.items ?? []) {
      const f = facts.get(it.memberId) ?? { shipped: 0, doing: 0, blocked: 0, impact: 0 };
      if (it.status === 'shipped') {
        f.shipped += 1;
        f.impact += it.rubric?.impact ?? 0;
      } else if (it.status === 'blocked') f.blocked += 1;
      else f.doing += 1;
      facts.set(it.memberId, f);
    }
    const insightsBy = new Map<string, ApiTeamInsight[]>();
    for (const ins of digest.insights ?? []) {
      for (const id of ins.memberIds ?? []) {
        const list = insightsBy.get(id) ?? [];
        list.push(ins);
        insightsBy.set(id, list);
      }
    }
    // Who touched the same project: the digest's calibrated view, unioned with
    // live synced sessions so the wiring stays current between digests.
    const byProject = new Map<string, { ids: Set<string>; churn: boolean }>();
    for (const p of digest.projects ?? []) {
      byProject.set(p.name, { ids: new Set(p.memberIds ?? []), churn: p.trend === 'churning' });
    }
    const weekAgo = Date.now() - 7 * DAY_MS;
    for (const [id, dev] of Object.entries(org.devices)) {
      for (const s of dev.sessions ?? []) {
        if (!s.project || !s.startedAt || Date.parse(s.startedAt) < weekAgo) continue;
        const entry = byProject.get(s.project) ?? { ids: new Set<string>(), churn: false };
        entry.ids.add(id);
        byProject.set(s.project, entry);
      }
    }
    const pairs = new Map<string, { a: string; b: string; projects: string[]; churn: boolean }>();
    for (const [name, entry] of byProject) {
      const ids = [...entry.ids].sort();
      for (let i = 0; i < ids.length; i++) {
        for (let j = i + 1; j < ids.length; j++) {
          const key = `${ids[i]}:${ids[j]}`;
          const pair = pairs.get(key) ?? { a: ids[i], b: ids[j], projects: [], churn: false };
          pair.projects.push(name);
          pair.churn = pair.churn || entry.churn;
          pairs.set(key, pair);
        }
      }
    }
    let maxImpact = 0;
    for (const f of facts.values()) maxImpact = Math.max(maxImpact, f.impact);
    return {
      facts,
      insightsBy,
      workPairs: [...pairs.values()],
      covered: new Set(digest.coveredMemberIds ?? []),
      maxImpact,
      windowLabel: digest.windowLabel || 'This Week',
    };
  }, [digest, org.devices]);

  const rail = useMemo<RailRow[]>(() => {
    const rows: RailRow[] = [];
    const insights = (digest?.insights ?? []).filter((i) => i.key && !dismissed.has(i.key));
    const order = { danger: 0, warn: 1, calm: 2, good: 3 };
    for (const ins of insights) {
      rows.push({
        key: ins.key,
        tone: insightTone(ins.kind),
        title: ins.title,
        detail: ins.detail,
        action: ins.action,
        memberIds: ins.memberIds ?? [],
        insight: ins,
      });
    }
    rows.sort(
      (a, b) =>
        Number(b.insight?.severity === 'high') - Number(a.insight?.severity === 'high') ||
        order[a.tone] - order[b.tone],
    );
    // Blocked people the detectors didn't already cover still make the list —
    // help call is never allowed to hide below the fold.
    const named = new Set(rows.flatMap((r) => r.memberIds));
    for (const m of org.members) {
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
  }, [digest, dismissed, org.members]);

  const markHandled = (ins: ApiTeamInsight): void => {
    setDismissed((prev) => new Set(prev).add(ins.key));
    ropeteamApi
      .adjustItem({
        insightKey: ins.key,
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

  const activeNow = useMemo(
    () =>
      org.members.filter((m) => {
        const dev = org.devices[m.id];
        return dev ? dev.status === 'active' : m.status === 'in-progress';
      }).length,
    [org.members, org.devices],
  );
  const belayCount = useMemo(() => org.members.filter((m) => m.blocked).length, [org.members]);
  const deviceList = useMemo(() => Object.values(org.devices), [org.devices]);
  const spendToday = useMemo(
    () => deviceList.reduce((s, d) => s + (d.windows?.today?.cost ?? 0), 0),
    [deviceList],
  );
  const tokensToday = useMemo(
    () => deviceList.reduce((s, d) => s + (d.windows?.today?.tokens ?? 0), 0),
    [deviceList],
  );

  const orgName = activeOrg?.name ?? 'Ropeteam';
  const liveWord = !org.isReal ? 'demo data' : org.telemetryError ? 'telemetry unavailable' : 'live';
  const allClear = Boolean(digest?.allClear) && belayCount === 0 && rail.length === 0;

  // With one team the org chart gives the ropes nothing to say, so the wall
  // ropes by each climber's dominant project this week instead.
  const ropeBasis = useMemo<'team' | 'project'>(() => {
    const teams = new Set(org.members.map((m) => m.team).filter((t) => t && t !== 'No team'));
    return teams.size <= 1 ? 'project' : 'team';
  }, [org.members]);

  const header = (
    <div className="flex flex-wrap items-end justify-between gap-4">
      <div className="flex flex-col gap-1">
        <p className="eyebrow">The Climb</p>
        <h1 className="h-title text-text-primary">Where the work is happening.</h1>
        <p className="n-p3 mt-1 text-text-muted">
          {orgName} · {org.members.length} {org.members.length === 1 ? 'member' : 'members'} ·{' '}
          {liveWord}
          {signals ? ` · sized by shipped impact · ${signals.windowLabel}` : ''}
        </p>
      </div>

      {/* Edge-type toggles — filter the wiring, never the people */}
      <div className="flex flex-wrap items-center gap-2">
        {EDGE_FILTERS.map(({ kind, label }) => (
          <button
            key={kind}
            type="button"
            aria-pressed={visible[kind]}
            onClick={() => setVisible((v) => ({ ...v, [kind]: !v[kind] }))}
            className={clsx(
              'flex items-center gap-2 rounded-full border px-3.5 py-1.5 n-label-medium transition-colors',
              visible[kind]
                ? 'border-primary-border bg-primary-bg text-primary-light'
                : 'border-white/10 bg-white/[0.03] text-text-secondary hover:text-text-primary',
            )}
          >
            <span
              className="inline-block h-1 w-4 rounded-full"
              style={{ background: EDGE_STYLE[kind].color, opacity: visible[kind] ? 1 : 0.35 }}
            />
            {label}
          </button>
        ))}
      </div>
    </div>
  );

  if (org.loading) {
    return (
      <div className="flex flex-col gap-6">
        {header}
        <LoadingState label="Loading the team…" />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      {header}

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_340px]">
        <div className="relative rounded-2xl border border-white/10 bg-white/[0.03] p-2 sm:p-4">
          <ClimbField
            members={org.members}
            nodes={org.nodes}
            devices={org.devices}
            ropeBasis={ropeBasis}
            visible={visible}
            signals={signals}
            focusIds={focusIds}
            onSelect={(m) =>
              // Same destination the Overview graph's hover card opens.
              navigate(`/analytics/${m.id}`, { state: { name: m.name, team: m.team } })
            }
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
                  <span
                    key={kind}
                    className="flex items-center gap-2 n-label-regular text-text-muted"
                  >
                    <span
                      className="inline-block w-5 border-t border-dashed"
                      style={{ borderColor: EDGE_STYLE[kind].color }}
                    />
                    {EDGE_STYLE[kind].label}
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
                style={{ borderColor: withAlpha(CORAL, 0.35), background: withAlpha(CORAL, 0.1) }}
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
                  {deviceList.length === 0
                    ? '—'
                    : showCost
                      ? fmtUsd(spendToday)
                      : fmtTokens(tokensToday)}
                </p>
              </div>
            </div>
          </div>
        </div>

        {/* Needs you now — the queue the pulses point at. Hover a row and the
            wall dims to the people it's about; the ✓ is the same mark-handled
            the Overview records. */}
        <div className="flex flex-col gap-3 rounded-2xl border border-white/10 bg-white/[0.03] p-4">
          <p className="n-label-semibold uppercase tracking-wide text-text-muted">
            {allClear ? 'All clear' : 'Needs you now'}
          </p>

          {allClear && (
            <div className="flex items-start gap-2.5 rounded-xl border border-success/25 bg-success/[0.06] px-3.5 py-3">
              <CheckCircle2 size={15} className="mt-0.5 shrink-0 text-success" />
              <p className="n-p3 text-text-secondary">
                Nothing needs you — no blockers, no findings. The wall below is just the team
                working.
              </p>
            </div>
          )}

          {!digest && !allClear && rail.length === 0 && (
            <p className="n-p3 text-text-muted">
              Findings appear once a team digest exists — open Overview to generate one, then this
              rail ranks what to act on and lights up who it's about.
            </p>
          )}

          {rail.slice(0, 8).map((row) => (
            <div
              key={row.key}
              role={row.memberIds.length ? 'button' : undefined}
              tabIndex={row.memberIds.length ? 0 : undefined}
              onMouseEnter={() => setFocusIds(row.memberIds.length ? row.memberIds : null)}
              onMouseLeave={() => setFocusIds(null)}
              onClick={() => {
                const id = row.memberIds[0];
                if (id) navigate(`/analytics/${id}`);
              }}
              onKeyDown={(e) => {
                if ((e.key === 'Enter' || e.key === ' ') && row.memberIds[0]) {
                  e.preventDefault();
                  navigate(`/analytics/${row.memberIds[0]}`);
                }
              }}
              className={clsx(
                'flex items-start gap-2.5 rounded-xl border px-3.5 py-3 text-left transition-colors',
                row.memberIds.length ? 'cursor-pointer hover:border-white/25' : '',
                row.insight
                  ? INSIGHT_TONE[row.insight.kind]
                  : 'border-error/35 bg-error/[0.09]',
              )}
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
                  <p className="mt-0.5 line-clamp-2 n-label-regular text-text-secondary">
                    {row.detail}
                  </p>
                )}
                {row.action && (
                  <p className="mt-1 n-label-medium text-text-muted">→ {row.action}</p>
                )}
              </div>
              {row.insight && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    markHandled(row.insight as ApiTeamInsight);
                  }}
                  title={
                    row.insight.kind === 'unacknowledged-win'
                      ? 'Mark as acknowledged'
                      : 'Mark as handled'
                  }
                  aria-label="Mark as handled"
                  className="grid h-6 w-6 shrink-0 place-items-center rounded-full border border-white/15 text-text-muted transition-colors hover:border-success/60 hover:text-success"
                >
                  <Check size={12} />
                </button>
              )}
            </div>
          ))}

          {rail.length > 8 && (
            <p className="n-label-regular text-text-muted">
              +{rail.length - 8} more on the Overview page.
            </p>
          )}
        </div>
      </div>
    </div>
  );
};

export default Climb;
