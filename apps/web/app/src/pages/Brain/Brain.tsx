import React, { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import clsx from 'clsx';
import { useAppSelector } from '@store/store';
import { selectActiveOrg } from '@store/slices/userSlice';
import { useOrgSource } from '@data/orgSource';
import { LoadingState } from '@components/Feedback/LoadingState';
import { CORAL } from '@components/Dashboard/TeamOverviewGraph';
import { BrainField, EDGE_STYLE, fmtUsd, type EdgeKind } from '@components/Brain/BrainField';

/**
 * Team Brain — the org as a brain-shaped field of member nodes wired by real
 * activity. Same data as Overview (useOrgSource: roster + Ropeteam telemetry),
 * same audience (admins + team managers), just spatial instead of tabular:
 * the brain lights up where the work is happening.
 */

const EDGE_FILTERS: { kind: EdgeKind; label: string }[] = [
  { kind: 'team', label: 'Team' },
  { kind: 'report', label: 'Reporting' },
  { kind: 'belay', label: 'Blockers' },
];

export const Brain: React.FC = () => {
  const org = useOrgSource();
  const activeOrg = useAppSelector(selectActiveOrg);
  const navigate = useNavigate();
  const [visible, setVisible] = useState<Record<EdgeKind, boolean>>({
    team: true,
    report: true,
    belay: true,
  });

  const activeNow = useMemo(
    () =>
      org.members.filter((m) => {
        const dev = org.devices[m.id];
        // Real mode: the device says so. Demo (no devices): a check-in in
        // progress is the closest real thing to "working right now".
        return dev ? dev.status === 'active' : m.status === 'in-progress';
      }).length,
    [org.members, org.devices],
  );
  const belayCount = useMemo(() => org.members.filter((m) => m.blocked).length, [org.members]);
  const deviceList = useMemo(() => Object.values(org.devices), [org.devices]);
  // Sum of the same per-device `windows.today.cost` TeamAnalytics' Spend tile
  // reads. No devices → no figure, shown as a dash rather than a fake $0.00.
  const spendToday = useMemo(
    () => deviceList.reduce((s, d) => s + (d.windows?.today?.cost ?? 0), 0),
    [deviceList],
  );

  const orgName = activeOrg?.name ?? 'Ropeteam';
  const liveWord = !org.isReal ? 'demo data' : org.telemetryError ? 'telemetry unavailable' : 'live';

  const header = (
    <div className="flex flex-wrap items-end justify-between gap-4">
      <div className="flex flex-col gap-1">
        <p className="eyebrow">Team brain</p>
        <h1 className="h-title text-text-primary">Where the work is happening.</h1>
        <p className="n-p3 mt-1 text-text-muted">
          {orgName} · {org.members.length} {org.members.length === 1 ? 'member' : 'members'} ·{' '}
          {liveWord}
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

      <div className="relative rounded-2xl border border-white/10 bg-white/[0.03] p-2 sm:p-4">
        <BrainField
          members={org.members}
          nodes={org.nodes}
          devices={org.devices}
          visible={visible}
          onSelect={(m) =>
            // Same destination the Overview graph's hover card opens.
            navigate(`/analytics/${m.id}`, { state: { name: m.name, team: m.team } })
          }
        />

        {/* Legend + stat tiles: in-flow below the field on small screens,
            overlaid on the (empty) bottom corners from md up. */}
        <div className="pointer-events-none mt-3 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between md:absolute md:inset-x-4 md:bottom-4 md:mt-0">
          <div className="pointer-events-auto w-fit rounded-xl border border-white/10 bg-black/40 p-3 backdrop-blur-md">
            <p className="n-label-semibold text-text-secondary">Legend</p>
            <div className="mt-2 flex flex-col gap-1.5">
              {EDGE_FILTERS.map(({ kind }) => (
                <span key={kind} className="flex items-center gap-2 n-label-regular text-text-muted">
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
                  style={{ borderColor: 'var(--accent)' }}
                />
                In a session
              </span>
              <span className="flex items-center gap-2 n-label-regular text-text-muted">
                <span
                  className="inline-block h-3 w-3 rounded-full border"
                  style={{ borderColor: CORAL }}
                />
                Needs a belay
              </span>
              <span className="flex items-center gap-2 n-label-regular text-text-muted">
                <span className="inline-block h-2.5 w-2.5 rounded-full bg-white/20" />
                Quiet today
              </span>
            </div>
          </div>

          <div className="pointer-events-auto grid grid-cols-3 gap-2">
            <div className="rounded-xl border border-white/10 bg-black/40 px-3.5 py-2.5 backdrop-blur-md">
              <p className="whitespace-nowrap n-label-regular text-text-muted">Active now</p>
              <p className="mt-1 n-h3 text-text-primary">{activeNow}</p>
            </div>
            <div
              className="rounded-xl border px-3.5 py-2.5 backdrop-blur-md"
              style={{ borderColor: `${CORAL}59`, background: `${CORAL}1a` }}
            >
              <p className="whitespace-nowrap n-label-regular" style={{ color: CORAL }}>
                Need a belay
              </p>
              <p className="mt-1 n-h3" style={{ color: CORAL }}>
                {belayCount}
              </p>
            </div>
            <div className="rounded-xl border border-white/10 bg-black/40 px-3.5 py-2.5 backdrop-blur-md">
              <p className="whitespace-nowrap n-label-regular text-text-muted">AI spend today</p>
              <p className="mt-1 font-mono n-h3 text-text-primary">
                {deviceList.length > 0 ? fmtUsd(spendToday) : '—'}
              </p>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default Brain;
