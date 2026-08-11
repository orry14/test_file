import React, { useMemo, useState } from 'react';
import {
  Area,
  AreaChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
} from 'recharts';
import type { DevSnapshot, TrailPoint, UsageWindow } from '@ropeteam/contracts';
import { devClock, displayIdentity, fmtTokens } from '@ropeteam/core';

/**
 * The Team wall's member card — one implementation for the web dashboard and
 * the desktop app. Presentational: the page owns fetching, filtering and
 * sorting, the card owns everything inside its border. Styles live in
 * member-wall-card.css (plain CSS on tokens.css vars, since Tailwind can't
 * compile inside this package).
 *
 * The live-text fallback chain is computed HERE from the snapshot rather than
 * by each caller — both apps were deriving the same chain from the same
 * fields, so the card is the one place it can't fork.
 */

type Presence = 'active' | 'idle' | 'away';

/** A member as the card needs it — a shaped DevSnapshot; `updatedAt` is the
 *  alias shapeMember stamps, and either name works. */
export type WallDev = DevSnapshot & { updatedAt?: string | null };

/** Peers only contribute their trails — the pool behind the team band. */
export interface WallPeer {
  trail?: TrailPoint[] | null;
}

export interface MemberWallCardProps {
  dev: WallDev;
  /** Everyone on the wall (subject included) — pools the per-day team band.
   *  Omit to draw no reference lines. */
  peers?: readonly WallPeer[];
  /** Adds dollar figures to the live row and window tiles. Off by default —
   *  the web wall deliberately never puts money under a name. */
  showCost?: boolean;
  /** Open this member's full analytics. Omitted = card renders inert. */
  onOpen?: (memberId: string) => void;
  /** Relative-age formatter; defaults to the web wall's rounding. */
  timeAgo?: (iso: string | null) => string;
}

const defaultTimeAgo = (iso: string | null): string => {
  if (!iso) return 'never';
  const mins = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.round(hrs / 24)}d ago`;
};

const fmtUsd = (n: number): string => {
  if (n == null) return '$0.00';
  if (n >= 1000) return '$' + n.toLocaleString('en-US', { maximumFractionDigits: 0 });
  return '$' + n.toFixed(2);
};

/** Two-letter initials: "Hanif Mohammed" → HM, "Shyma" → SH. */
const initialsOf = (name: string): string => {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return '?';
  const letters = words.length >= 2 ? words[0][0] + words[1][0] : words[0].slice(0, 2);
  return letters.toUpperCase();
};

/** Live-session duration, e.g. "1h 27m". */
const duration = (start: string, end?: string | null): string => {
  const endMs = end ? new Date(end).getTime() : Date.now();
  const mins = Math.max(0, Math.round((endMs - new Date(start).getTime()) / 60_000));
  const h = Math.floor(mins / 60);
  return h > 0 ? `${h}h ${mins % 60}m` : `${mins}m`;
};

/** Local calendar-day key, e.g. "2026-07-15" — buckets trail points per day. */
const dayKeyOf = (d: string | number | Date) => new Date(d).toLocaleDateString('en-CA');

interface Band {
  p10: number;
  p50: number;
  p90: number;
}

const effortBaseline = (values: number[]): Band | null => {
  const active = values.filter((v) => v > 0).sort((a, b) => a - b);
  if (active.length < 5) return null; // percentiles on 4 points are noise
  const at = (q: number) => active[Math.min(active.length - 1, Math.floor(q * active.length))];
  return { p10: at(0.1), p50: at(0.5), p90: at(0.9) };
};

// Pooled across the wall for ONE day — the band tracks the day picker instead
// of describing a different span than the area it sits behind. Under two
// contributing members it draws nothing: a "team" line from one person is that
// person's own line wearing a team label.
const teamTrailBaseline = (peers: readonly WallPeer[] | undefined, day: string): Band | null => {
  const perMember = (peers ?? [])
    .map((d) => (d.trail ?? []).filter((p) => dayKeyOf(p.t) === day).map((p) => p.tok || 0))
    .filter((vals) => vals.some((v) => v > 0));
  if (perMember.length < 2) return null;
  return effortBaseline(perMember.flat());
};

const BarsIcon: React.FC = () => (
  <svg
    width={13}
    height={13}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={2}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden
  >
    <path d="M3 3v18h18" />
    <path d="M18 17V9" />
    <path d="M13 17V5" />
    <path d="M8 17v-3" />
  </svg>
);

const Avatar: React.FC<{ name: string; avatarUrl?: string }> = ({ name, avatarUrl }) =>
  avatarUrl ? (
    <img className="rt-devcard-avatar" src={avatarUrl} alt={name} />
  ) : (
    <span className="rt-devcard-avatar" title={name} aria-hidden>
      {initialsOf(name)}
    </span>
  );

const WindowTile: React.FC<{ label: string; win?: UsageWindow; showCost: boolean }> = ({
  label,
  win,
  showCost,
}) => (
  <div className="rt-devcard-tile">
    <span className="rt-devcard-tile-v">{fmtTokens(win?.tokens ?? 0)}</span>
    <span className="rt-devcard-tile-t">tok{showCost ? ` · ${fmtUsd(win?.cost ?? 0)}` : ''}</span>
    <span className="rt-devcard-tile-w">✍ {(win?.words ?? 0).toLocaleString()}</span>
    <span className="rt-devcard-tile-k">{label}</span>
  </div>
);

interface Bucket {
  ts: number;
  tok: number;
  top: TrailPoint | null;
}

/**
 * Per-day token trail as a filled area, with a day picker (Today default,
 * newest first). Points are re-bucketed onto a time-scaled axis so gaps in
 * the day render as gaps, and each bucket remembers its biggest point's label
 * for the hover tooltip. The team band pools everyone's same-day buckets.
 */
const TrailPanel: React.FC<{ trail: TrailPoint[]; peers?: readonly WallPeer[] }> = ({
  trail,
  peers,
}) => {
  const todayKey = dayKeyOf(new Date());
  const [day, setDay] = useState(todayKey);

  const days = useMemo(() => {
    const keys = new Set(trail.map((p) => dayKeyOf(p.t)));
    keys.add(todayKey); // today is always offered, even before any data
    return [...keys].sort().reverse().slice(0, 31);
  }, [trail, todayKey]);

  const dayLabel = (k: string) => {
    if (k === todayKey) return 'Today';
    if (k === dayKeyOf(Date.now() - 24 * 3600e3)) return 'Yesterday';
    return new Date(`${k}T12:00:00`).toLocaleDateString([], {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
    });
  };

  // Pooled for the day this card is showing, so the band moves with the picker.
  const band = useMemo(() => teamTrailBaseline(peers, day), [peers, day]);

  const data = useMemo<Bucket[] | null>(() => {
    const pts = trail.filter((p) => dayKeyOf(p.t) === day);
    if (pts.length === 0) return null;
    const t0 = new Date(pts[0].t).getTime();
    const t1 = new Date(pts[pts.length - 1].t).getTime();
    const step = Math.max(15 * 60e3, Math.ceil((t1 - t0) / 56) || 1);
    const m = new Map<number, Bucket>();
    for (const p of pts) {
      const bt = Math.floor(new Date(p.t).getTime() / step) * step;
      const b = m.get(bt) ?? { ts: bt, tok: 0, top: null };
      b.tok += p.tok;
      if (!b.top || p.tok > b.top.tok) b.top = p;
      m.set(bt, b);
    }
    const points = [...m.values()].sort((a, b) => a.ts - b.ts);
    // A single bucket (e.g. just after midnight) can't draw an area — pad a
    // flat hour so early-morning or one-burst days are visible, not blank.
    if (points.length === 1) points.push({ ...points[0], ts: points[0].ts + 3600e3 });
    return points;
  }, [trail, day]);

  const picker = (
    <div className="rt-devcard-trail-head" onClick={(e) => e.stopPropagation()}>
      <span className="rt-devcard-trail-title">Activity</span>
      <select value={day} onChange={(e) => setDay(e.target.value)} aria-label="Graph day">
        {days.map((k) => (
          <option key={k} value={k}>
            {dayLabel(k)}
          </option>
        ))}
      </select>
    </div>
  );

  if (!data) {
    return (
      <div className="rt-devcard-trail">
        {picker}
        <div className="rt-devcard-chart rt-devcard-chart-empty">
          <span>
            {day === todayKey ? 'No activity yet today' : 'No recorded activity on this day'}
          </span>
        </div>
      </div>
    );
  }

  const clockOf = (ts: number) => devClock(new Date(ts).toISOString());
  return (
    <div className="rt-devcard-trail">
      {picker}
      <div className="rt-devcard-chart">
        <ResponsiveContainer width="100%" height="100%">
          {/* The right margin holds the reference labels in full — "team
              median" loses its last letter any tighter. The bottom margin is
              for "team low": its line sits near zero and half of a label
              centred on it hangs below the plot. */}
          <AreaChart data={data} margin={{ top: 4, right: 66, bottom: 6, left: 2 }}>
            <defs>
              <linearGradient id="rt-devcard-fill" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" style={{ stopColor: 'var(--accent)', stopOpacity: 0.35 }} />
                <stop offset="100%" style={{ stopColor: 'var(--accent)', stopOpacity: 0 }} />
              </linearGradient>
            </defs>
            <XAxis dataKey="ts" type="number" scale="time" domain={['dataMin', 'dataMax']} hide />
            <Tooltip
              content={({ active, payload }) => {
                if (!active || !payload?.length) return null;
                const p = payload[0].payload as Bucket;
                return (
                  <div className="rt-devcard-tt">
                    <div className="rt-devcard-tt-b">
                      {clockOf(p.ts)} · {fmtTokens(p.tok)} tok
                    </div>
                    {p.top?.label && <div className="rt-devcard-tt-row">“{p.top.label}”</div>}
                  </div>
                );
              }}
            />
            {/* extendDomain: recharts discards a reference line above the
                plotted day's max, which would drop the band from exactly the
                quiet days it explains. Returned as an array — recharts matches
                chart children by component type. */}
            {band &&
              [
                { y: band.p90, label: 'team top', op: 0.45 },
                { y: band.p50, label: 'team median', op: 0.4 },
                { y: band.p10, label: 'team low', op: 0.3 },
              ].map((l) => (
                <ReferenceLine
                  key={l.label}
                  y={l.y}
                  ifOverflow="extendDomain"
                  stroke="var(--text-dim)"
                  strokeDasharray="4 4"
                  strokeOpacity={l.op}
                  label={{ value: l.label, position: 'right', fill: 'var(--text-dim)', fontSize: 9 }}
                />
              ))}
            <Area
              type="monotone"
              dataKey="tok"
              stroke="var(--accent)"
              strokeWidth={1.5}
              fill="url(#rt-devcard-fill)"
              isAnimationActive={false}
              // Sparse days: visible dots so one or two buckets read as activity.
              dot={data.length <= 4 ? { r: 2.5, fill: 'var(--accent)', strokeWidth: 0 } : false}
            />
          </AreaChart>
        </ResponsiveContainer>
      </div>
      <div className="rt-devcard-times">
        <span>{clockOf(data[0].ts)}</span>
        <span>{clockOf(data[data.length - 1].ts)}</span>
      </div>
    </div>
  );
};

export const MemberWallCard: React.FC<MemberWallCardProps> = ({
  dev,
  peers,
  showCost = false,
  onOpen,
  timeAgo = defaultTimeAgo,
}) => {
  const presence: Presence =
    dev.status === 'active' || dev.status === 'idle' ? dev.status : 'away';
  // A stale live sitting (the member's app stopped syncing mid-session) must
  // not read as "working on X" long after they've actually stopped.
  const live = presence === 'away' ? null : dev.live;
  const name = displayIdentity(dev).name;

  // The card used to read `live.text` and nothing else, so a member with the
  // app open but no sitting in the last ten minutes got a placeholder that
  // asserted something the payload does not say. Their most recent shared
  // session is already here, and its description is the AI summary.
  const newest = [...(dev.sessions ?? [])]
    .filter((s) => !s.private)
    .sort((a, b) => (b.endedAt ?? '').localeCompare(a.endedAt ?? ''))[0];
  const liveText =
    live?.text?.trim() ||
    newest?.description ||
    newest?.title ||
    (presence === 'active' ? 'Working now.' : 'No active session right now.');

  const dur = live?.startTs ? duration(live.startTs, live.endTs) : null;
  const w = dev.windows;

  // The whole card opens this person's full analytics; nested controls (the
  // day picker, the button) stop propagation.
  const open = onOpen ? () => onOpen(dev.id) : undefined;
  return (
    <div
      className={`rt-devcard ${presence}${open ? ' clickable' : ''}`}
      role={open ? 'button' : undefined}
      tabIndex={open ? 0 : undefined}
      onClick={open}
      onKeyDown={
        open
          ? (e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                open();
              }
            }
          : undefined
      }
      aria-label={open ? `Open ${name}'s analytics` : undefined}
    >
      <div className="rt-devcard-head">
        <div className="rt-devcard-who">
          <Avatar name={name} avatarUrl={dev.avatarDataUrl} />
          <div className="rt-devcard-id">
            <span className="rt-devcard-name">{name}</span>
            <span className="rt-devcard-sub">
              {live?.project ? (
                <>
                  working in <span className="rt-devcard-proj">{live.project}</span> ·{' '}
                </>
              ) : null}
              updated {timeAgo(dev.updatedAt ?? dev.lastActivity ?? null)}
            </span>
          </div>
        </div>
        <span className={`rt-devcard-dot ${presence}`} title={presence} />
      </div>

      <p className="rt-devcard-now">{liveText}</p>

      {/* The live sitting; today's effort lives in the pill below. */}
      <div className="rt-devcard-meta">
        {live && dur ? (
          <span>
            session {dur}
            {typeof live.tokens === 'number' ? ` · ${fmtTokens(live.tokens)} tok` : ''}
            {showCost && typeof live.cost === 'number' ? ` · ${fmtUsd(live.cost)}` : ''}
          </span>
        ) : (
          <span>{fmtTokens(w?.today?.tokens ?? 0)} tok today</span>
        )}
      </div>

      <div className="rt-devcard-pill">
        <span>
          ✍ <b>{(w?.today?.words ?? 0).toLocaleString()}</b> words typed today
        </span>
        <span>
          <b>{w?.today?.prompts ?? 0}</b> prompts
        </span>
      </div>

      <TrailPanel trail={dev.trail ?? []} peers={peers} />

      <div className="rt-devcard-tiles">
        <WindowTile label="Today" win={w?.today} showCost={showCost} />
        <WindowTile label="Yesterday" win={w?.yesterday} showCost={showCost} />
        <WindowTile label="7 days" win={w?.week} showCost={showCost} />
        <WindowTile label="30 days" win={w?.month} showCost={showCost} />
      </div>

      {open && (
        <button
          type="button"
          className="rt-devcard-btn"
          onClick={(e) => {
            e.stopPropagation();
            open();
          }}
        >
          <BarsIcon />
          Full analytics
        </button>
      )}
    </div>
  );
};
