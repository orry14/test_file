import React, { useState } from 'react';
import { Area, AreaChart, ResponsiveContainer } from 'recharts';
import { fmtTokens } from '@ropeteam/core';
import type { MemberDetail, MemberDetailUsageWindow } from './model.js';

/**
 * The "click a name, see their snapshot" card — status, working on, summary,
 * tasks, activity, check-ins, latest build, usage, plus the desktop's
 * projects and recent-sessions sections gated on data presence. One
 * implementation for the web drawer/leaf/personal-snapshot placements and
 * the desktop Overview drill-down. Presentational: the apps own fetching and
 * hand over a MemberDetail (see devToMemberDetail) plus callbacks. Tailwind
 * utilities throughout — the web drawer's original classes; top-level nodes
 * keep an rt-md marker as the desktop preflight-shield scope.
 *
 * Deliberately leads with status and the work rather than raw activity
 * counts; usage sits one click away, and dollars only appear when the reader
 * has turned them on. No raw prompt text — ever.
 */

export interface MemberDetailCardProps {
  member: MemberDetail;
  /** Adds dollar figures. Off by default — money never leads. */
  showCost?: boolean;
  /** Open this member's full analytics. Omitted = no button. */
  onOpenAnalytics?: () => void;
  /** Drawer placements pass this to get the X button; inline ones don't. */
  onClose?: () => void;
  /** Open by default everywhere; pass `false` to collapse it behind its toggle. */
  defaultShowUsage?: boolean;
  /** App-owned extra section (the desktop's ProgressStory), rendered between
   *  Working-on and Summary. */
  progressSlot?: React.ReactNode;
}

const fmtUsd = (n: number): string =>
  `$${n >= 1000 ? n.toLocaleString('en-US', { maximumFractionDigits: 0 }) : n.toFixed(2)}`;

const timeAgo = (iso?: string | null): string => {
  if (!iso) return 'never';
  const mins = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.round(hrs / 24)}d ago`;
};

const dayLabel = (iso: string): string =>
  new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

const sessionWhen = (iso?: string): string =>
  iso
    ? new Date(iso).toLocaleString([], {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      })
    : '';

/** Two-letter initials: "Hanif Mohammed" → HM, "Shyma" → SH. */
const initialsOf = (name: string): string => {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return '?';
  const letters = words.length >= 2 ? words[0][0] + words[1][0] : words[0].slice(0, 2);
  return letters.toUpperCase();
};

const Icon: React.FC<{ size: number; children: React.ReactNode; className?: string }> = ({
  size,
  children,
  className,
}) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={2}
    strokeLinecap="round"
    strokeLinejoin="round"
    className={className}
    aria-hidden
  >
    {children}
  </svg>
);

const BarsIcon: React.FC<{ size?: number; className?: string }> = ({ size = 13, className }) => (
  <Icon size={size} className={className}>
    <path d="M3 3v18h18" />
    <path d="M18 17V9" />
    <path d="M13 17V5" />
    <path d="M8 17v-3" />
  </Icon>
);

const XIcon: React.FC = () => (
  <Icon size={18}>
    <path d="M18 6 6 18" />
    <path d="m6 6 12 12" />
  </Icon>
);

const ChevronIcon: React.FC<{ open: boolean }> = ({ open }) => (
  <Icon size={14}>{open ? <path d="m6 9 6 6 6-6" /> : <path d="m9 18 6-6-6-6" />}</Icon>
);

const FolderIcon: React.FC = () => (
  <Icon size={15} className="shrink-0 text-primary-light">
    <path d="M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z" />
    <path d="M8 10v4" />
    <path d="M12 10v2" />
    <path d="M16 10v6" />
  </Icon>
);

const BranchIcon: React.FC = () => (
  <Icon size={12}>
    <line x1="6" x2="6" y1="3" y2="15" />
    <circle cx="18" cy="6" r="3" />
    <circle cx="6" cy="18" r="3" />
    <path d="M18 9a9 9 0 0 1-9 9" />
  </Icon>
);

const CheckIcon: React.FC = () => (
  <Icon size={13} className="shrink-0 text-success">
    <path d="M20 6 9 17l-5-5" />
  </Icon>
);

const RetryIcon: React.FC = () => (
  <Icon size={12} className="shrink-0 text-text-dim">
    <path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8" />
    <path d="M21 3v5h-5" />
  </Icon>
);

const CHECKIN_COLOR: Record<string, string> = {
  blocker: 'var(--belay, #e5484d)',
  win: 'var(--success, #57a773)',
  doing: 'var(--accent, #ececec)',
  note: 'var(--text-secondary, #9b9b9b)',
};

const CheckinBadge: React.FC<{ type: string; label: string; resolved?: boolean }> = ({
  type,
  label,
  resolved,
}) => {
  const color = CHECKIN_COLOR[type] ?? CHECKIN_COLOR.note;
  return (
    <span
      className="shrink-0 rounded-full border px-2 py-0.5 n-label-regular uppercase"
      style={{
        borderColor: `color-mix(in srgb, ${color} 33%, transparent)`,
        background: `color-mix(in srgb, ${color} 10%, transparent)`,
        color,
      }}
    >
      {label}
      {resolved && <span className="normal-case"> · resolved</span>}
    </span>
  );
};

const Avatar: React.FC<{ name: string; avatarUrl?: string }> = ({ name, avatarUrl }) =>
  avatarUrl ? (
    <img className="h-16 w-16 shrink-0 rounded-full object-cover" src={avatarUrl} alt={name} />
  ) : (
    <span
      className="grid h-16 w-16 shrink-0 select-none place-items-center rounded-full bg-primary-bg text-[22px] font-semibold text-primary-light"
      title={name}
      aria-hidden
    >
      {initialsOf(name)}
    </span>
  );

/** Tokens are the measure; the dollar leads only when the reader asked for it. */
const UsageTile: React.FC<{ label: string; win: MemberDetailUsageWindow; showCost: boolean }> = ({
  label,
  win,
  showCost,
}) => (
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

/** Tiny axis-free trend line with a date-range caption — the web drawer's look. */
const Sparkline: React.FC<{ points: { t: string; value: number }[] }> = ({ points }) => {
  const first = points[0]?.t;
  const last = points[points.length - 1]?.t;
  return (
    <div>
      <div style={{ height: 56 }}>
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart data={points} margin={{ top: 2, right: 2, left: 2, bottom: 0 }}>
            <Area
              type="monotone"
              dataKey="value"
              stroke="var(--accent, #ececec)"
              strokeWidth={2}
              fill="var(--accent, #ececec)"
              fillOpacity={0.15}
              dot={false}
              isAnimationActive={false}
            />
          </AreaChart>
        </ResponsiveContainer>
      </div>
      {first && last && (
        <p className="mt-1 text-center text-[10px] leading-none text-text-dim">
          {dayLabel(first)} – {dayLabel(last)}
        </p>
      )}
    </div>
  );
};

export const MemberDetailCard: React.FC<MemberDetailCardProps> = ({
  member,
  showCost = false,
  onOpenAnalytics,
  onClose,
  defaultShowUsage = true,
  progressSlot,
}) => {
  const [showUsage, setShowUsage] = useState(defaultShowUsage);

  return (
    <>
      <div className="rt-md flex items-start justify-between gap-3">
        <div className="flex items-center gap-4">
          <Avatar name={member.name} avatarUrl={member.avatarUrl} />
          <div className="flex flex-col gap-1">
            <span className="flex items-center gap-2 n-h3 text-text-primary">
              {member.name}
              {member.presence && (
                <span
                  className={`h-2.5 w-2.5 shrink-0 rounded-full ${
                    member.presence === 'active'
                      ? 'bg-success'
                      : member.presence === 'idle'
                        ? 'bg-accent-amber'
                        : 'bg-text-muted'
                  }`}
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
          {onOpenAnalytics && (
            <button
              type="button"
              onClick={onOpenAnalytics}
              className="inline-flex h-8 items-center justify-center rounded-md border border-white/10 bg-white/5 px-2 text-sm font-semibold text-text-primary transition-colors hover:bg-white/10"
              title="View this member's full analytics"
            >
              <BarsIcon className="mr-1.5" />
              Analytics
            </button>
          )}
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-text-muted transition-colors hover:bg-white/5 hover:text-text-primary"
            >
              <XIcon />
            </button>
          )}
        </div>
      </div>

      {/* Status — leads the card, ahead of any usage number */}
      {(member.climbStage || member.blocked || member.needsInput) && (
        <div className="rt-md mt-5 flex flex-wrap items-center gap-2">
          {member.climbStage && (
            <span className="rounded-full border border-white/10 bg-white/5 px-2.5 py-1 n-label-regular text-text-secondary">
              climb: {member.climbStage}
            </span>
          )}
          {member.blocked && (
            <span
              className="rounded-full border px-2.5 py-1 n-label-regular"
              style={{
                borderColor: 'color-mix(in srgb, var(--belay, #e5484d) 35%, transparent)',
                background: 'color-mix(in srgb, var(--belay, #e5484d) 12%, transparent)',
                color: 'var(--belay, #e5484d)',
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
                color: 'var(--color-primary)',
              }}
            >
              needs input
            </span>
          )}
        </div>
      )}

      {/* Working on — current project; repo chip and live crumbs when present */}
      {(member.currentProject || member.repository) && (
        <div className="rt-md mt-5 flex items-center gap-2.5 rounded-xl border border-primary-border bg-primary-bg px-3 py-2.5">
          <FolderIcon />
          <div className="flex min-w-0 flex-col">
            <span className="n-label-regular text-primary-light">Working on</span>
            <span className="truncate n-p3-medium text-text-primary">
              {member.currentProject ?? 'Unknown project'}
            </span>
            {member.liveTrail && member.liveTrail.length > 0 && (
              <div className="mt-1.5 flex flex-col gap-1">
                {member.liveTrail.map((c, i) => (
                  <div className="flex gap-2 text-xs leading-[1.4] text-text-secondary" key={c.at ?? i}>
                    {c.at && (
                      <span className="shrink-0 tabular-nums text-text-dim">
                        {new Date(c.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                      </span>
                    )}
                    <span>{c.text}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
          {member.repository && (
            <span className="ml-auto flex shrink-0 items-center gap-1 rounded-full border border-white/10 bg-white/5 px-2 py-1 n-label-regular text-text-secondary">
              <BranchIcon />
              {member.repository}
            </span>
          )}
        </div>
      )}

      {progressSlot}

      {/* Summary — a computed blurb, never raw prompt/conversation text */}
      <div className="rt-md mt-6 flex flex-col gap-2">
        <h3 className="n-label-semibold uppercase tracking-wide text-text-muted">Summary</h3>
        <p className="n-p3 text-text-secondary">
          {member.summary ?? 'No summary yet — nothing synced this session.'}
        </p>
      </div>

      {/* Tasks — pulled from across their recent sessions, safe titles only */}
      <div className="rt-md mt-5 flex flex-col gap-2">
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
                  {t.resolved === true ? <CheckIcon /> : t.resolved === false ? <RetryIcon /> : null}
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
        <div className="rt-md mt-6 flex flex-col gap-2">
          <h3 className="n-label-semibold uppercase tracking-wide text-text-muted">Activity</h3>
          <div className="rounded-xl border border-white/[0.06] bg-white/[0.02] p-3">
            <Sparkline points={member.activity} />
          </div>
        </div>
      )}

      {/* Check-ins — the member's own words, self-reported */}
      <div className="rt-md mt-6 flex flex-col gap-2">
        <h3 className="n-label-semibold uppercase tracking-wide text-text-muted">
          Check-ins ({member.checkins.length})
        </h3>
        {member.checkins.length === 0 ? (
          <p className="n-label-regular text-text-dim">No check-ins yet.</p>
        ) : (
          <div className="flex flex-col gap-1.5">
            {member.checkins.map((c, i) => (
              <div key={i} className="flex items-start gap-2 n-p3 text-text-secondary">
                <CheckinBadge
                  type={
                    c.resolved ? 'note' : ['blocker', 'win', 'doing', 'note'].includes(c.type) ? c.type : 'note'
                  }
                  label={c.type}
                  resolved={c.resolved}
                />
                <span>{c.text}</span>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Latest build — what they built, captured by their own machine */}
      {member.shot && (
        <div className="rt-md mt-6 flex flex-col gap-2">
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

      {/* Usage detail — collapsed behind its toggle; context, not the headline */}
      {member.usage && (
        <div className="rt-md mt-6 flex flex-col gap-2 border-t border-white/[0.06] pt-4">
          <button
            type="button"
            onClick={() => setShowUsage((v) => !v)}
            className="flex items-center gap-1.5 n-label-semibold uppercase tracking-wide text-text-muted transition-colors hover:text-text-secondary"
          >
            <ChevronIcon open={showUsage} />
            Usage detail
          </button>
          {showUsage && (
            <div className="grid grid-cols-2 gap-2">
              <UsageTile label="Today" win={member.usage.today} showCost={showCost} />
              <UsageTile label="Yesterday" win={member.usage.yesterday} showCost={showCost} />
              <UsageTile label="This week" win={member.usage.week} showCost={showCost} />
              <UsageTile label="This month" win={member.usage.month} showCost={showCost} />
            </div>
          )}
        </div>
      )}

      {/* Trailing extras — synced session detail; hidden when the caller has none */}
      {member.projects && member.projects.length > 0 && (
        <div className="rt-md mt-6 flex flex-col gap-2">
          <h3 className="n-label-semibold uppercase tracking-wide text-text-muted">Projects</h3>
          <div className="flex flex-wrap gap-2">
            {member.projects.map((p) => (
              <span
                className="rounded-full border border-white/10 bg-white/5 px-2.5 py-1 n-label-regular text-text-secondary"
                key={p}
              >
                {p}
              </span>
            ))}
          </div>
        </div>
      )}

      {member.sessions && (
        <div className="rt-md mt-6 flex flex-col gap-2">
          <h3 className="n-label-semibold uppercase tracking-wide text-text-muted">Recent sessions</h3>
          {member.sessions.length === 0 ? (
            <p className="n-label-regular text-text-dim">No session summaries synced yet.</p>
          ) : (
            <div className="flex flex-col gap-1.5">
              {member.sessions.map((s) => (
                <div
                  className="flex items-center gap-2 rounded-lg border border-white/[0.06] bg-white/[0.03] px-3 py-2"
                  key={s.id || s.title}
                >
                  <span className="min-w-0 flex-1 truncate n-p3 text-text-secondary" title={s.title}>
                    {s.title}
                  </span>
                  {s.cowork && (
                    <span
                      className="shrink-0 rounded-full border px-2 py-[2px] text-[10px] leading-[96%] tracking-[-0.01em]"
                      style={{
                        borderColor: 'color-mix(in oklab, var(--accent, #ececec) 32%, transparent)',
                        background: 'color-mix(in oklab, var(--accent, #ececec) 9%, transparent)',
                        color: 'var(--accent, #ececec)',
                      }}
                    >
                      Cowork
                    </span>
                  )}
                  {s.project && <span className="shrink-0 n-label-regular text-text-muted">{s.project}</span>}
                  <span className="shrink-0 n-label-regular tabular-nums text-text-dim">
                    {sessionWhen(s.startedAt)}
                  </span>
                  <span className="shrink-0 n-label-regular tabular-nums text-text-muted">
                    {showCost ? fmtUsd(s.costUsd) : `${fmtTokens(s.tokens)} tok`}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </>
  );
};

export default MemberDetailCard;
