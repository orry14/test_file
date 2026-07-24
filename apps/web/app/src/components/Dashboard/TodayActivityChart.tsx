import React, { useEffect, useMemo, useState } from 'react';
import { BarChart3, Table2 } from 'lucide-react';
import { activityApi, type ApiMemberActivityToday } from '@services/api';
import type { TeamMember } from '@appTypes/models';

/**
 * "Today's work" — one horizontal stacked bar per member: tasks touched +
 * Jira updates + commits (commits stay 0 until Bitbucket ingest lands).
 *
 * Palette validated with the dataviz six-checks (dark + light surfaces):
 * Tasks primary · Jira info · Commits success — fixed order, never cycled.
 * Commits deliberately uses the theme's green (not Bitbucket's usual blue
 * elsewhere in the app) so it stays CVD-distinguishable next to Jira's blue
 * in this specific 3-series legend.
 * Marks: thin bars, 2px surface gaps between segments, 4px rounded data-end,
 * per-bar hover tooltip, legend (3 series), value labels in text tokens,
 * table view toggle for accessibility.
 */

const SERIES = [
  { key: 'tasks' as const, label: 'Tasks', color: 'var(--color-primary)' },
  { key: 'jira' as const, label: 'Jira', color: 'var(--color-info)' },
  { key: 'commits' as const, label: 'Commits', color: 'var(--color-success)' },
];

interface Row {
  member: TeamMember;
  counts: ApiMemberActivityToday;
  total: number;
}

export const TodayActivityChart: React.FC<{ members: TeamMember[] }> = ({ members }) => {
  const [activity, setActivity] = useState<ApiMemberActivityToday[]>();
  const [error, setError] = useState<string | null>(null);
  const [showTable, setShowTable] = useState(false);
  const [hover, setHover] = useState<{ row: Row; x: number; y: number } | null>(null);

  useEffect(() => {
    activityApi
      .today()
      .then(setActivity)
      .catch((err) =>
        setError(err instanceof Error ? err.message : 'Could not load today’s activity'),
      );
  }, []);

  const rows = useMemo<Row[]>(() => {
    if (!activity) return [];
    const byId = new Map(activity.map((a) => [a.userId, a]));
    return members
      .map((member) => {
        const counts = byId.get(member.id) ?? {
          userId: member.id,
          tasks: 0,
          jira: 0,
          commits: 0,
        };
        return { member, counts, total: counts.tasks + counts.jira + counts.commits };
      })
      .sort((a, b) => b.total - a.total || a.member.name.localeCompare(b.member.name));
  }, [activity, members]);

  const max = Math.max(1, ...rows.map((r) => r.total));
  const active = rows.filter((r) => r.total > 0).length;

  return (
    <div className="relative flex flex-col gap-4 rounded-2xl border border-white/10 bg-white/5 p-5 md:p-6">
      {/* Header + legend + table toggle */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="n-h4 text-text-primary">Today’s work</h3>
          <p className="n-label-regular mt-0.5 text-text-muted">
            Tasks touched · Jira updates · commits — {active} of {rows.length} active today
          </p>
        </div>
        <div className="flex items-center gap-4">
          {/* Legend — 3 series, fixed order */}
          <div className="flex items-center gap-3">
            {SERIES.map((s) => (
              <span key={s.key} className="flex items-center gap-1.5 n-label-regular text-text-secondary">
                <span className="h-2.5 w-2.5 rounded-sm" style={{ backgroundColor: s.color }} />
                {s.label}
              </span>
            ))}
          </div>
          <button
            type="button"
            onClick={() => setShowTable((v) => !v)}
            title={showTable ? 'Chart view' : 'Table view'}
            aria-label={showTable ? 'Switch to chart view' : 'Switch to table view'}
            className="grid h-8 w-8 place-items-center rounded-lg border border-white/10 bg-white/5 text-text-muted transition-colors hover:text-text-primary"
          >
            {showTable ? <BarChart3 size={14} /> : <Table2 size={14} />}
          </button>
        </div>
      </div>

      {error && <p className="n-p3 text-error">{error}</p>}

      {!activity && !error ? (
        <p className="py-6 text-center n-p3 text-text-secondary">Loading activity…</p>
      ) : rows.length === 0 ? (
        <p className="py-6 text-center n-p3 text-text-secondary">No members in this scope.</p>
      ) : showTable ? (
        /* ── Table view (accessibility / exact numbers) ─────────────────── */
        <div className="overflow-x-auto">
          <table className="w-full min-w-[420px] border-collapse text-left">
            <thead>
              <tr className="border-b border-white/[0.08]">
                <th className="py-2 pr-4 n-label-semibold uppercase tracking-wide text-text-muted">Person</th>
                {SERIES.map((s) => (
                  <th key={s.key} className="px-3 py-2 text-right n-label-semibold uppercase tracking-wide text-text-muted">
                    {s.label}
                  </th>
                ))}
                <th className="px-3 py-2 text-right n-label-semibold uppercase tracking-wide text-text-muted">Total</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ member, counts, total }) => (
                <tr key={member.id} className="border-b border-white/[0.04] last:border-0">
                  <td className="py-2 pr-4 n-p3 text-text-primary">{member.name}</td>
                  {SERIES.map((s) => (
                    <td key={s.key} className="px-3 py-2 text-right n-p3 text-text-secondary">
                      {counts[s.key]}
                    </td>
                  ))}
                  <td className="px-3 py-2 text-right n-p3-medium text-text-primary">{total}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        /* ── Bars ───────────────────────────────────────────────────────── */
        <div className="flex max-h-[420px] flex-col gap-2 overflow-y-auto pr-1">
          {rows.map((row) => {
            const { member, counts, total } = row;
            return (
              <div
                key={member.id}
                className="flex items-center gap-3"
                onMouseMove={(e) => {
                  const rect = e.currentTarget.closest('.relative')!.getBoundingClientRect();
                  setHover({ row, x: e.clientX - rect.left, y: e.clientY - rect.top });
                }}
                onMouseLeave={() => setHover(null)}
              >
                <span className="w-36 shrink-0 truncate text-right n-label-regular text-text-secondary">
                  {member.name}
                </span>
                {/* Track — hit target taller than the mark */}
                <div className="flex h-5 flex-1 items-center">
                  {total > 0 ? (
                    <div className="flex h-3 items-center" style={{ width: `${(total / max) * 100}%`, minWidth: 12, gap: 2 }}>
                      {SERIES.filter((s) => counts[s.key] > 0).map((s, i, visible) => (
                        <div
                          key={s.key}
                          className="h-full"
                          style={{
                            backgroundColor: s.color,
                            flexGrow: counts[s.key],
                            flexBasis: 0,
                            // Data-end rounded 4px; baseline end stays square.
                            borderRadius:
                              i === visible.length - 1 ? '0 4px 4px 0' : i === 0 ? '2px 0 0 2px' : 0,
                          }}
                        />
                      ))}
                    </div>
                  ) : (
                    <div className="h-[3px] w-3 rounded-full bg-white/10" title="No activity yet today" />
                  )}
                  {/* Value label — text token, never series color */}
                  {total > 0 && (
                    <span className="ml-2 n-label-regular tabular-nums text-text-muted">{total}</span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Tooltip — follows the hovered bar */}
      {hover && !showTable && (
        <div
          className="glass-dropdown pointer-events-none absolute z-20 rounded-xl px-3.5 py-2.5"
          style={{ left: Math.min(hover.x + 12, 560), top: hover.y + 14 }}
        >
          <p className="n-p3-medium text-text-primary">{hover.row.member.name}</p>
          <div className="mt-1 flex flex-col gap-0.5">
            {SERIES.map((s) => (
              <span key={s.key} className="flex items-center gap-1.5 n-label-regular text-text-secondary">
                <span className="h-2 w-2 rounded-sm" style={{ backgroundColor: s.color }} />
                {s.label}: <span className="tabular-nums text-text-primary">{hover.row.counts[s.key]}</span>
              </span>
            ))}
            <span className="mt-0.5 n-label-medium text-text-primary">
              Total: {hover.row.total}
            </span>
          </div>
        </div>
      )}
    </div>
  );
};
