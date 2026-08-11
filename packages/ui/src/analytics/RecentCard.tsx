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
    <div className="rt-ana-card rt-ana-recent">
      <p className="rt-ana-eyebrow">Recent</p>

      {/* Status line + today's work */}
      <div className="rt-ana-recent-status">
        <p className="rt-ana-status">
          <span className="rt-ana-dot8" style={{ background: meta.color }} />
          <span className="rt-ana-p3m rt-ana-tp">{meta.label}</span>
          <span className="rt-ana-lab-rg rt-ana-tm">
            · last active {member.lastActivity ? timeAgo(member.lastActivity) : 'never'}
          </span>
        </p>
        {live ? (
          <p className="rt-ana-p3 rt-ana-ts">
            Right now — {live.text}
            {live.project && <span className="rt-ana-tm"> ({live.project})</span>}
          </p>
        ) : todayHasWork && todayWin ? (
          <p className="rt-ana-p3 rt-ana-ts">
            Today — {fmtTokens(todayWin.tokens)} tokens · {fmtInt(todayWin.prompts)} prompts
            {showCost && ` · ${fmtUsd(todayWin.cost)}`}
          </p>
        ) : null}
      </div>

      <div className="rt-ana-recent-cols">
        {/* Latest check-ins + the last recorded check-in call */}
        <div className="rt-ana-col">
          <p className="rt-ana-lab-sb rt-ana-up rt-ana-tm">Check-ins</p>
          {recentCheckins.length === 0 ? (
            <p className="rt-ana-lab-rg rt-ana-td">No check-ins yet.</p>
          ) : (
            recentCheckins.map((c, i) => (
              <p key={i} className="rt-ana-row">
                <span
                  className="rt-ana-dot6"
                  style={{ background: CHECKIN_TYPE_COLOR[c.type] ?? CHECKIN_TYPE_COLOR.note }}
                />
                <span className="rt-ana-flex1 rt-ana-trunc rt-ana-p3 rt-ana-ts">{c.text}</span>
                <span className="rt-ana-shrink0 rt-ana-lab-rg rt-ana-num rt-ana-td">
                  {timeAgo(c.ts)}
                </span>
              </p>
            ))
          )}
          {lastCall && (
            // Indented past the check-in bullets above it, so the column reads
            // as one left edge rather than two.
            <p className="rt-ana-lastcall rt-ana-clamp2 rt-ana-lab-rg rt-ana-tm">
              Last check-in call · {timeAgo(lastCall.ts)}
              {lastCall.summary ? ` — ${lastCall.summary}` : ''}
            </p>
          )}
        </div>

        {/* Latest sessions + the projects they touch */}
        <div className="rt-ana-col">
          <p className="rt-ana-lab-sb rt-ana-up rt-ana-tm">Sessions</p>
          {recentSessions.length === 0 ? (
            <p className="rt-ana-lab-rg rt-ana-td">No sessions synced yet.</p>
          ) : (
            recentSessions.map((s) => (
              <p key={s.sessionId} className="rt-ana-sess-row">
                <span className="rt-ana-flex1 rt-ana-trunc rt-ana-p3 rt-ana-ts">
                  {s.private ? 'Private session' : (s.title ?? 'Untitled session')}
                </span>
                {/* Fixed trailing columns, so project and date stay in line
                    down the list instead of sliding with figure width. */}
                <span className="rt-ana-sess-meta rt-ana-lab-rg rt-ana-num rt-ana-td">
                  <span className="rt-ana-w20 rt-ana-trunc">{s.project ?? ''}</span>
                  <span className="rt-ana-w24">
                    {(s.startedAt ?? s.endedAt) ? sessionWhen(s.startedAt ?? s.endedAt) : ''}
                  </span>
                  <span
                    className="rt-ana-w20 rt-ana-lab-md"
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
            <div className="rt-ana-projpills">
              {recentProjects.map((p) => (
                <span key={p} className="rt-ana-pill rt-ana-lab-rg rt-ana-ts">
                  {p}
                </span>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Newest build screenshot — visible even before a report cites it. */}
      {lastShot && (
        <div className="rt-ana-col">
          <p className="rt-ana-lab-sb rt-ana-up rt-ana-tm">Latest build</p>
          <ShotStrip shots={[lastShot]} />
        </div>
      )}
    </div>
  );
};

export default RecentCard;
