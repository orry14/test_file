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
 * hand over a MemberDetail (see devToMemberDetail) plus callbacks. Styles in
 * styles/member-detail.css — the web's Tailwind rendering is the reference.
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
  <Icon size={15} className="rt-md-working-icon">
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
  <Icon size={13} className="rt-md-task-done">
    <path d="M20 6 9 17l-5-5" />
  </Icon>
);

const RetryIcon: React.FC = () => (
  <Icon size={12} className="rt-md-task-retry">
    <path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8" />
    <path d="M21 3v5h-5" />
  </Icon>
);

const Avatar: React.FC<{ name: string; avatarUrl?: string }> = ({ name, avatarUrl }) =>
  avatarUrl ? (
    <img className="rt-md-avatar" src={avatarUrl} alt={name} />
  ) : (
    <span className="rt-md-avatar rt-md-avatar-fallback" title={name} aria-hidden>
      {initialsOf(name)}
    </span>
  );

/** Tokens are the measure; the dollar leads only when the reader asked for it. */
const UsageTile: React.FC<{ label: string; win: MemberDetailUsageWindow; showCost: boolean }> = ({
  label,
  win,
  showCost,
}) => (
  <div className="rt-md-tile">
    <span className="rt-md-tile-label">{label}</span>
    <span className="rt-md-tile-v">{showCost ? fmtUsd(win.cost) : `${fmtTokens(win.tokens)} tok`}</span>
    <span className="rt-md-tile-sub">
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
        <p className="rt-md-spark-caption">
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
      <div className="rt-md-head">
        <div className="rt-md-who">
          <Avatar name={member.name} avatarUrl={member.avatarUrl} />
          <div className="rt-md-id">
            <span className="rt-md-name">
              {member.name}
              {member.presence && (
                <span className={`rt-md-dot ${member.presence}`} title={member.presence} />
              )}
            </span>
            <span className="rt-md-sub">
              {member.team ? `${member.team} · ` : ''}
              {member.presence === 'active' ? 'recently active' : 'last active'}{' '}
              {timeAgo(member.lastActivity)}
            </span>
          </div>
        </div>
        <div className="rt-md-actions">
          {onOpenAnalytics && (
            <button
              type="button"
              onClick={onOpenAnalytics}
              className="rt-md-analytics-btn"
              title="View this member's full analytics"
            >
              <BarsIcon className="rt-md-analytics-icon" />
              Analytics
            </button>
          )}
          {onClose && (
            <button type="button" onClick={onClose} aria-label="Close" className="rt-md-close">
              <XIcon />
            </button>
          )}
        </div>
      </div>

      {/* Status — leads the card, ahead of any usage number */}
      {(member.climbStage || member.blocked || member.needsInput) && (
        <div className="rt-md-status">
          {member.climbStage && <span className="rt-md-chip">climb: {member.climbStage}</span>}
          {member.blocked && (
            <span className="rt-md-chip rt-md-chip--blocked">
              needs help{member.blockedReason ? ` — ${member.blockedReason}` : ''}
            </span>
          )}
          {member.needsInput && <span className="rt-md-chip rt-md-chip--input">needs input</span>}
        </div>
      )}

      {/* Working on — current project; repo chip and live crumbs when present */}
      {(member.currentProject || member.repository) && (
        <div className="rt-md-working">
          <FolderIcon />
          <div className="rt-md-working-col">
            <span className="rt-md-working-label">Working on</span>
            <span className="rt-md-working-title">{member.currentProject ?? 'Unknown project'}</span>
            {member.liveTrail && member.liveTrail.length > 0 && (
              <div className="rt-md-crumbs">
                {member.liveTrail.map((c, i) => (
                  <div className="rt-md-crumb" key={c.at ?? i}>
                    {c.at && (
                      <span className="rt-md-crumb-time">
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
            <span className="rt-md-repo">
              <BranchIcon />
              {member.repository}
            </span>
          )}
        </div>
      )}

      {progressSlot}

      {/* Summary — a computed blurb, never raw prompt/conversation text */}
      <div className="rt-md-sec">
        <h3 className="rt-md-sec-title">Summary</h3>
        <p className="rt-md-summary">
          {member.summary ?? 'No summary yet — nothing synced this session.'}
        </p>
      </div>

      {/* Tasks — pulled from across their recent sessions, safe titles only */}
      <div className="rt-md-sec rt-md-sec--tight">
        <h3 className="rt-md-sec-title">Tasks ({member.tasks.length})</h3>
        {member.tasks.length === 0 ? (
          <p className="rt-md-empty">No tasks extracted yet.</p>
        ) : (
          <div className="rt-md-list">
            {member.tasks.map((t) => (
              <div key={t.id} className="rt-md-task">
                <span className="rt-md-task-title">
                  {t.resolved === true ? <CheckIcon /> : t.resolved === false ? <RetryIcon /> : null}
                  <span className="rt-md-truncate">{t.title}</span>
                </span>
                {showCost && typeof t.costUsd === 'number' && (
                  <span className="rt-md-task-cost">{fmtUsd(t.costUsd)}</span>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Activity — trend, not a raw-number headline */}
      {member.activity && member.activity.length > 0 && (
        <div className="rt-md-sec">
          <h3 className="rt-md-sec-title">Activity</h3>
          <div className="rt-md-activity-panel">
            <Sparkline points={member.activity} />
          </div>
        </div>
      )}

      {/* Check-ins — the member's own words, self-reported */}
      <div className="rt-md-sec">
        <h3 className="rt-md-sec-title">Check-ins ({member.checkins.length})</h3>
        {member.checkins.length === 0 ? (
          <p className="rt-md-empty">No check-ins yet.</p>
        ) : (
          <div className="rt-md-list">
            {member.checkins.map((c, i) => (
              <div key={i} className="rt-md-checkin">
                <span
                  className={`rt-md-checkin-badge ${
                    c.resolved ? 'note' : ['blocker', 'win', 'doing', 'note'].includes(c.type) ? c.type : 'note'
                  }`}
                >
                  {c.type}
                  {c.resolved && <span className="rt-md-checkin-resolved"> · resolved</span>}
                </span>
                <span>{c.text}</span>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Latest build — what they built, captured by their own machine */}
      {member.shot && (
        <div className="rt-md-sec">
          <h3 className="rt-md-sec-title">Latest build</h3>
          <figure className="rt-md-shot">
            <img
              src={member.shot.src}
              alt={member.shot.caption || 'Latest build screenshot'}
              loading="lazy"
            />
            {member.shot.caption && <figcaption>{member.shot.caption}</figcaption>}
          </figure>
        </div>
      )}

      {/* Usage detail — collapsed behind its toggle; context, not the headline */}
      {member.usage && (
        <div className="rt-md-usage">
          <button type="button" onClick={() => setShowUsage((v) => !v)} className="rt-md-usage-toggle">
            <ChevronIcon open={showUsage} />
            Usage detail
          </button>
          {showUsage && (
            <div className="rt-md-usage-grid">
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
        <div className="rt-md-sec">
          <h3 className="rt-md-sec-title">Projects</h3>
          <div className="rt-md-pills">
            {member.projects.map((p) => (
              <span className="rt-md-chip" key={p}>
                {p}
              </span>
            ))}
          </div>
        </div>
      )}

      {member.sessions && (
        <div className="rt-md-sec">
          <h3 className="rt-md-sec-title">Recent sessions</h3>
          {member.sessions.length === 0 ? (
            <p className="rt-md-empty">No session summaries synced yet.</p>
          ) : (
            <div className="rt-md-list">
              {member.sessions.map((s) => (
                <div className="rt-md-session" key={s.id || s.title}>
                  <span className="rt-md-session-title" title={s.title}>
                    {s.title}
                  </span>
                  {s.cowork && <span className="rt-md-chip rt-md-chip--cowork">Cowork</span>}
                  {s.project && <span className="rt-md-session-proj">{s.project}</span>}
                  <span className="rt-md-session-when">{sessionWhen(s.startedAt)}</span>
                  <span className="rt-md-session-cost">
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
