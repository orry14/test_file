import React, { useMemo } from 'react';
import type { DevSnapshot } from '@ropeteam/contracts';
import { belayStatus, fmtTokens } from '@ropeteam/core';
import { fmtInt, fmtUsd, sessionWhen, timeAgo } from './format.js';
import { ShotStrip, type StripShot } from './ShotStrip.js';

const GREEN = 'var(--success, #57a773)';
const ACCENT = 'var(--accent, #ececec)';

type RecentStatus = 'blocked' | 'on-track' | 'checked-in' | 'idle';

const RECENT_META: Record<RecentStatus, { label: string; color: string }> = {
  blocked: { label: 'Blocked', color: 'var(--belay, #e5484d)' },
  'on-track': { label: 'On track', color: 'var(--success, #57a773)' },
  'checked-in': { label: 'Checked in', color: 'var(--text-secondary, #9b9b9b)' },
  idle: { label: 'No signal', color: 'var(--text-secondary, #9b9b9b)' },
};

/** One colour per check-in type, same as everywhere else check-ins appear. */
export const CHECKIN_TYPE_COLOR: Record<string, string> = {
  blocker: 'var(--belay, #e5484d)',
  win: 'var(--success, #57a773)',
  doing: 'var(--accent, #ececec)',
  note: 'var(--text-secondary, #9b9b9b)',
};

/**
 * "Recent" — who is this, right now: current status, today's work, the latest
 * check-ins and sessions, the newest build shot. Everything reads the snapshot
 * the page already holds, and it is deliberately unwindowed: recent means
 * latest known, whatever tab the tiles are on.
 */
export const RecentCard: React.FC<{ member: DevSnapshot; showCost: boolean }> = ({
  member,
  showCost,
}) => {
  // Status in the dashboard's shared vocabulary: a live belay alert wins, an
  // active device reads on-track, a same-day check-in without one reads
  // checked-in, and anything else is honestly "no signal".
  const recentStatus: RecentStatus = useMemo(() => {
    if (belayStatus(member).blocked) return 'blocked';
    if (member.status === 'active') return 'on-track';
    const today = new Date().toDateString();
    if ((member.checkins ?? []).some((c) => c.ts && new Date(c.ts).toDateString() === today))
      return 'checked-in';
    return 'idle';
  }, [member]);

  const recentCheckins = useMemo(
    () =>
      [...(member.checkins ?? [])].sort((a, b) => (b.ts ?? '').localeCompare(a.ts ?? '')).slice(0, 4),
    [member],
  );

  const recentSessions = useMemo(
    () =>
      [...(member.sessions ?? [])]
        .sort((a, b) => (b.startedAt ?? '').localeCompare(a.startedAt ?? ''))
        .slice(0, 3),
    [member],
  );

  const recentProjects = useMemo(() => {
    const set = new Set<string>();
    if (member.live?.project) set.add(member.live.project);
    for (const s of member.sessions ?? []) if (s.project) set.add(s.project);
    return [...set].slice(0, 6);
  }, [member]);

  const lastCall = useMemo(
    () => [...(member.checkinCalls ?? [])].sort((a, b) => (b.ts ?? '').localeCompare(a.ts ?? ''))[0],
    [member],
  );

  // An away member's frozen live sitting is not "right now".
  const live = member.status === 'away' ? null : member.live;
  const todayWin = member.windows?.today;
  const todayHasWork = Boolean(
    todayWin && (todayWin.cost > 0 || todayWin.prompts > 0 || todayWin.tokens > 0),
  );
  const meta = RECENT_META[recentStatus];
  const lastShot: StripShot | null =
    member.lastShot && (member.lastShot.url || member.lastShot.dataUrl)
      ? { ...member.lastShot, dataUrl: member.lastShot.dataUrl ?? undefined }
      : null;

  return (
    <div className="flex flex-col gap-4 rounded-2xl border border-white/10 bg-white/[0.04] p-5 md:p-6">
      <p className="eyebrow">Recent</p>

      {/* Status line + today's work */}
      <div className="flex flex-col gap-2">
        <p className="flex items-center gap-2">
          <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: meta.color }} />
          <span className="n-p3-medium text-text-primary">{meta.label}</span>
          <span className="n-label-regular text-text-muted">
            · last active {member.lastActivity ? timeAgo(member.lastActivity) : 'never'}
          </span>
        </p>
        {live?.text?.trim() ? (
          <p className="n-p3 text-text-secondary">
            Right now — {live.text}
            {live.project && <span className="text-text-muted"> ({live.project})</span>}
          </p>
        ) : todayHasWork && todayWin ? (
          <p className="n-p3 text-text-secondary">
            Today — {fmtTokens(todayWin.tokens)} tokens · {fmtInt(todayWin.prompts)} prompts
            {showCost && ` · ${fmtUsd(todayWin.cost)}`}
          </p>
        ) : null}
      </div>

      <div className="grid grid-cols-1 gap-x-6 gap-y-4 lg:grid-cols-2">
        {/* Latest check-ins + the last recorded check-in call */}
        <div className="flex flex-col gap-2">
          <p className="n-label-semibold uppercase tracking-wide text-text-muted">Check-ins</p>
          {recentCheckins.length === 0 ? (
            <p className="n-label-regular text-text-dim">No check-ins yet.</p>
          ) : (
            recentCheckins.map((c, i) => (
              <p key={i} className="flex items-center gap-2">
                <span
                  className="h-1.5 w-1.5 shrink-0 rounded-full"
                  style={{ background: CHECKIN_TYPE_COLOR[c.type] ?? CHECKIN_TYPE_COLOR.note }}
                />
                <span className="min-w-0 flex-1 truncate n-p3 text-text-secondary">{c.text}</span>
                <span className="shrink-0 n-label-regular tabular-nums text-text-dim">
                  {timeAgo(c.ts)}
                </span>
              </p>
            ))
          )}
          {lastCall && (
            // Indented past the check-in bullets above it (dot + gap), so the
            // column reads as one left edge rather than two.
            <p className="line-clamp-2 pl-3.5 n-label-regular text-text-muted">
              Last check-in call · {timeAgo(lastCall.ts)}
              {lastCall.summary ? ` — ${lastCall.summary}` : ''}
            </p>
          )}
        </div>

        {/* Latest sessions + the projects they touch */}
        <div className="flex flex-col gap-2">
          <p className="n-label-semibold uppercase tracking-wide text-text-muted">Sessions</p>
          {recentSessions.length === 0 ? (
            <p className="n-label-regular text-text-dim">No sessions synced yet.</p>
          ) : (
            recentSessions.map((s) => (
              <p key={s.sessionId} className="flex items-baseline gap-3">
                <span className="min-w-0 flex-1 truncate n-p3 text-text-secondary">
                  {s.private ? 'Private session' : (s.title ?? 'Untitled session')}
                </span>
                {/* Each trailing column gets its own width, so the project and
                    date stay in line down the list instead of sliding left
                    whenever a figure is wider ($9.20 vs $1164.16). */}
                <span className="flex shrink-0 items-baseline gap-3 n-label-regular tabular-nums text-text-dim">
                  <span className="w-20 truncate text-right">{s.project ?? ''}</span>
                  <span className="w-24 text-right">
                    {(s.startedAt ?? s.endedAt) ? sessionWhen(s.startedAt ?? s.endedAt) : ''}
                  </span>
                  <span
                    className="w-20 text-right n-label-medium"
                    style={{ color: showCost ? GREEN : ACCENT }}
                  >
                    {showCost
                      ? fmtUsd(s.costUsd)
                      : s.tokens?.total
                        ? `${fmtTokens(s.tokens.total)} tok`
                        : ''}
                  </span>
                </span>
              </p>
            ))
          )}
          {recentProjects.length > 0 && (
            <div className="mt-0.5 flex flex-wrap gap-1.5">
              {recentProjects.map((p) => (
                <span
                  key={p}
                  className="rounded-full border border-white/10 bg-white/5 px-2.5 py-1 n-label-regular text-text-secondary"
                >
                  {p}
                </span>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Newest build screenshot — visible even before a report cites it. */}
      {lastShot && (
        <div className="flex flex-col gap-2">
          <p className="n-label-semibold uppercase tracking-wide text-text-muted">Latest build</p>
          <ShotStrip shots={[lastShot]} />
        </div>
      )}
    </div>
  );
};

export default RecentCard;
