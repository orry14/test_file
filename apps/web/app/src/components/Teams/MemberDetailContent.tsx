import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { fmtTokens } from '@data/format';
import { fmtUsd, useShowCost } from '@data/showCost';
import {
  X,
  ChevronDown,
  ChevronRight,
  FolderKanban,
  GitBranch,
  Check,
  RotateCw,
  BarChart3,
} from 'lucide-react';
import { CORAL } from '@components/Dashboard/TeamOverviewGraph';
import { ScoreSparkline, CheckinTypeBadge } from '@components/Dashboard';
import { UserAvatar } from '@components/UserAvatar';
import type { DrawerMember, DrawerUsageWindow } from './MemberDrawer';
import { cssVar, withAlpha } from '@services/theme';

/**
 * The actual "click a name, see their snapshot" content — status, working on,
 * summary, tasks, activity, check-ins, usage. Shared by two placements:
 * `MemberDrawer` wraps this in a slide-in overlay (peek without leaving your
 * place); the hierarchy drill-down's leaf page renders it inline instead,
 * since landing there already *is* the destination — no backdrop, no close
 * button needed.
 */

const PRESENCE_DOT: Record<'active' | 'idle' | 'away', string> = {
  active: cssVar('--success', '#57a773'),
  idle: cssVar('--color-accent-amber', '#f59e0b'),
  away: cssVar('--color-text-muted', '#5E657E'),
};

const timeAgo = (iso?: string | null): string => {
  if (!iso) return 'never';
  const ms = Date.now() - new Date(iso).getTime();
  const mins = Math.round(ms / 60_000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.round(hrs / 24)}d ago`;
};

/** Tokens are the measure; the dollar leads only when the reader asked for it. */
const UsageTile: React.FC<{ label: string; win: DrawerUsageWindow }> = ({ label, win }) => {
  const showCost = useShowCost();
  return (
    <div className="flex flex-col gap-0.5 rounded-lg border border-white/[0.06] bg-white/[0.03] px-3 py-2">
      <span className="n-label-regular text-text-muted">{label}</span>
      <span className="n-p3-medium text-text-primary">
        {showCost ? fmtUsd(win.cost) : `${fmtTokens(win.tokens)} tok`}
      </span>
      <span className="n-label-regular text-text-dim">
        {showCost ? `${fmtTokens(win.tokens)} tok · ` : ''}
        {win.prompts} prompts
      </span>
    </div>
  );
};

export const MemberDetailContent: React.FC<{
  member: DrawerMember;
  onClose?: () => void;
  /** Open by default everywhere; pass `false` to collapse it behind its toggle. */
  defaultShowUsage?: boolean;
}> = ({ member, onClose, defaultShowUsage = true }) => {
  const [showUsage, setShowUsage] = useState(defaultShowUsage);
  const showCost = useShowCost();
  const navigate = useNavigate();

  return (
    <>
      {/* Header */}
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-4">
          <UserAvatar name={member.name} avatarUrl={member.avatarUrl} size={64} />
          <div className="flex flex-col gap-1">
            <span className="flex items-center gap-2 n-h3 text-text-primary">
              {member.name}
              {member.presence && (
                <span
                  className="h-2.5 w-2.5 rounded-full"
                  style={{ background: PRESENCE_DOT[member.presence] }}
                  title={member.presence}
                />
              )}
            </span>
            <span className="n-p3 text-text-muted">
              {member.team ? `${member.team} · ` : ''}
              {member.presence === 'active' ? 'recently active' : 'last active'}{' '}
              {timeAgo(member.lastActivity)}
            </span>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {/* Full analytics — the synced Ropeteam charts for this person */}
          <button
            type="button"
            onClick={() =>
              navigate(`/analytics/${member.id}`, {
                state: { name: member.name, team: member.team },
              })
            }
            className="inline-flex h-8 items-center justify-center rounded-md border border-white/10 bg-white/5 px-2 text-sm font-semibold text-text-primary transition-colors hover:bg-white/10"
            title="View this member's full analytics"
          >
            <BarChart3 size={13} className="mr-1.5" />
            Analytics
          </button>
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-text-muted transition-colors hover:bg-white/5 hover:text-text-primary"
            >
              <X size={18} />
            </button>
          )}
        </div>
      </div>

      {/* Status — leads the drawer, ahead of any usage number */}
      {(member.climbStage || member.blocked || member.needsInput) && (
        <div className="mt-5 flex flex-wrap items-center gap-2">
          {member.climbStage && (
            <span className="rounded-full border border-white/10 bg-white/5 px-2.5 py-1 n-label-regular text-text-secondary">
              climb: {member.climbStage}
            </span>
          )}
          {member.blocked && (
            <span
              className="rounded-full border px-2.5 py-1 n-label-regular"
              style={{
                borderColor: withAlpha(CORAL, 0.35),
                background: withAlpha(CORAL, 0.12),
                color: CORAL,
              }}
            >
              needs help{member.blockedReason ? ` — ${member.blockedReason}` : ''}
            </span>
          )}
          {member.needsInput && (
            <span
              className="rounded-full border px-2.5 py-1 n-label-regular"
              style={{
                borderColor: 'color-mix(in oklab, var(--accent, #ececec) 35%, transparent)',
                background: 'color-mix(in oklab, var(--accent, #ececec) 12%, transparent)',
                color: cssVar('--color-primary', '#ececec'),
              }}
            >
              needs input
            </span>
          )}
        </div>
      )}

      {/* Working on — current project, repo optional */}
      {(member.currentProject || member.repository) && (
        <div className="mt-5 flex items-center gap-2.5 rounded-xl border border-primary-border bg-primary-bg px-3 py-2.5">
          <FolderKanban size={15} className="shrink-0 text-primary-light" />
          <div className="flex min-w-0 flex-col">
            <span className="n-label-regular text-primary-light">Working on</span>
            <span className="truncate n-p3-medium text-text-primary">
              {member.currentProject ?? 'Unknown project'}
            </span>
          </div>
          {member.repository && (
            <span className="ml-auto flex shrink-0 items-center gap-1 rounded-full border border-white/10 bg-white/5 px-2 py-1 n-label-regular text-text-secondary">
              <GitBranch size={12} />
              {member.repository}
            </span>
          )}
        </div>
      )}

      {/* Summary — a computed blurb, never raw prompt/conversation text */}
      <div className="mt-6 flex flex-col gap-2">
        <h3 className="n-label-semibold uppercase tracking-wide text-text-muted">Summary</h3>
        <p className="n-p3 text-text-secondary">
          {member.summary ?? 'No summary yet — nothing synced this session.'}
        </p>
      </div>

      {/* Tasks — pulled from across their recent sessions, safe titles only */}
      <div className="mt-5 flex flex-col gap-2">
        <h3 className="n-label-semibold uppercase tracking-wide text-text-muted">
          Tasks ({member.tasks.length})
        </h3>
        {member.tasks.length === 0 ? (
          <p className="n-label-regular text-text-dim">No tasks extracted yet.</p>
        ) : (
          <div className="flex flex-col gap-1.5">
            {member.tasks.map((t) => (
              <div
                key={t.id}
                className="flex items-center justify-between gap-2 rounded-lg border border-white/[0.06] bg-white/[0.03] px-3 py-2"
              >
                <span className="flex min-w-0 items-center gap-1.5 truncate n-p3 text-text-secondary">
                  {t.resolved === true ? (
                    <Check size={13} className="shrink-0 text-success" />
                  ) : t.resolved === false ? (
                    <RotateCw size={12} className="shrink-0 text-text-dim" />
                  ) : null}
                  <span className="truncate">{t.title}</span>
                </span>
                {showCost && typeof t.costUsd === 'number' && (
                  <span className="shrink-0 n-label-regular text-text-muted">{fmtUsd(t.costUsd)}</span>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Activity — trend, not a raw-number headline */}
      {member.activity && member.activity.length > 0 && (
        <div className="mt-6 flex flex-col gap-2">
          <h3 className="n-label-semibold uppercase tracking-wide text-text-muted">Activity</h3>
          <div className="rounded-xl border border-white/[0.06] bg-white/[0.02] p-3">
            <ScoreSparkline
              values={member.activity.map((p) => p.value)}
              dates={member.activity.map((p) => p.t)}
              color={cssVar('--accent', '#ececec')}
              height={56}
            />
          </div>
        </div>
      )}

      {/* Check-ins — the member's own words, self-reported */}
      <div className="mt-6 flex flex-col gap-2">
        <h3 className="n-label-semibold uppercase tracking-wide text-text-muted">
          Check-ins ({member.checkins.length})
        </h3>
        {member.checkins.length === 0 ? (
          <p className="n-label-regular text-text-dim">No check-ins yet.</p>
        ) : (
          <div className="flex flex-col gap-1.5">
            {member.checkins.map((c, i) => (
              <div key={i} className="flex items-start gap-2 n-p3 text-text-secondary">
                <CheckinTypeBadge type={c.type} resolved={c.resolved} />
                <span>{c.text}</span>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Latest build — what they built, captured by their own machine */}
      {member.shot && (
        <div className="mt-6 flex flex-col gap-2">
          <h3 className="n-label-semibold uppercase tracking-wide text-text-muted">Latest build</h3>
          <figure className="m-0 overflow-hidden rounded-xl border border-white/[0.06] bg-white/[0.02]">
            <img
              src={member.shot.src}
              alt={member.shot.caption || 'Latest build screenshot'}
              loading="lazy"
              className="block w-full object-cover"
            />
            {member.shot.caption && (
              <figcaption className="px-3 py-2 n-label-regular text-text-muted">
                {member.shot.caption}
              </figcaption>
            )}
          </figure>
        </div>
      )}

      {/* Usage detail — collapsed by default; context, not the headline */}
      {member.usage && (
        <div className="mt-6 flex flex-col gap-2 border-t border-white/[0.06] pt-4">
          <button
            type="button"
            onClick={() => setShowUsage((v) => !v)}
            className="flex items-center gap-1.5 n-label-semibold uppercase tracking-wide text-text-muted transition-colors hover:text-text-secondary"
          >
            {showUsage ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
            Usage detail
          </button>
          {showUsage && (
            <div className="grid grid-cols-2 gap-2">
              <UsageTile label="Today" win={member.usage.today} />
              <UsageTile label="Yesterday" win={member.usage.yesterday} />
              <UsageTile label="This week" win={member.usage.week} />
              <UsageTile label="This month" win={member.usage.month} />
            </div>
          )}
        </div>
      )}
    </>
  );
};

export default MemberDetailContent;
