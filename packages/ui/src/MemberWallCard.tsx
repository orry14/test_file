import React, { useEffect, useMemo, useRef, useState } from 'react';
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
 * sorting, the card owns everything inside its border. Tailwind utilities
 * throughout — the web wall's original classes; the desktop compiles the same
 * ones from its own sheet.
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

const BarsIcon: React.FC<{ className?: string }> = ({ className }) => (
  <svg
    width={13}
    height={13}
    className={className}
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
    <img
      className="avatar-pop h-10 w-10 shrink-0 rounded-full object-cover ring-1 ring-white/10"
      src={avatarUrl}
      alt={name}
    />
  ) : (
    <span
      className="grid h-10 w-10 shrink-0 select-none place-items-center rounded-full bg-primary-bg text-[14px] font-semibold text-primary-light ring-1 ring-white/10"
      title={name}
      aria-hidden
    >
      {initialsOf(name)}
    </span>
  );

const WindowTile: React.FC<{ label: string; win?: UsageWindow; showCost: boolean }> = ({
  label,
  win,
  showCost,
}) => (
  <div className="flex min-w-0 flex-col items-center gap-0.5 rounded-lg border border-white/[0.06] bg-white/[0.03] px-2 py-2 text-center">
    <span className="text-sm font-bold tabular-nums text-success">{fmtTokens(win?.tokens ?? 0)}</span>
    <span className="text-xs text-text-dim">tok{showCost ? ` · ${fmtUsd(win?.cost ?? 0)}` : ''}</span>
    <span className="text-xs tabular-nums text-success/70">✍ {(win?.words ?? 0).toLocaleString()}</span>
    <span className="mt-0.5 text-xs uppercase tracking-wide text-text-muted">{label}</span>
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
    <div className="flex items-center justify-between px-1 pb-1.5" onClick={(e) => e.stopPropagation()}>
      <span className="text-xs uppercase tracking-wide text-text-muted">Activity</span>
      <select
        value={day}
        onChange={(e) => setDay(e.target.value)}
        aria-label="Graph day"
        className="cursor-pointer rounded-md border border-white/10 bg-white/[0.04] px-1.5 py-0.5 text-xs text-text-dim outline-none focus:border-primary-border"
      >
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
      <div className="rounded-lg border border-white/[0.05] bg-white/[0.02] p-2">
        {picker}
        <div className="grid h-20 place-items-center">
          <span className="text-xs text-text-dim">
            {day === todayKey ? 'No activity yet today' : 'No recorded activity on this day'}
          </span>
        </div>
      </div>
    );
  }

  const clockOf = (ts: number) => devClock(new Date(ts).toISOString());
  return (
    <div className="rounded-lg border border-white/[0.05] bg-white/[0.02] p-2">
      {picker}
      <div className="h-20">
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
                  <div className="max-w-[260px] rounded-lg border border-(--border) bg-[color-mix(in_oklab,var(--bg)_92%,transparent)] px-[9px] py-1.5 text-[11px] text-(--text)">
                    <div className="font-semibold tabular-nums">
                      {clockOf(p.ts)} · {fmtTokens(p.tok)} tok
                    </div>
                    {p.top?.label && <div className="mt-0.5 text-(--text-dim)">“{p.top.label}”</div>}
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
      <div className="flex justify-between px-1 pt-1 text-xs tabular-nums text-text-dim">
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
  //
  // Prefer the freshest session that actually HAS a summary, not simply the
  // newest one: a session becomes newest-by-endedAt the instant it starts, but
  // its summary is generated a batch later, so keying the headline on the raw
  // newest made the card flip to a bare title every time a new session opened —
  // then snap back once the summary synced. Fall through to the newest title
  // only when nothing summarised exists at all.
  const byRecency = [...(dev.sessions ?? [])]
    .filter((s) => !s.private)
    .sort((a, b) => (b.endedAt ?? '').localeCompare(a.endedAt ?? ''));
  const summarised = byRecency.find((s) => s.description?.trim());
  // live.text carries the "working now" narration — but the desktop falls it
  // back to the live session's OWN title before that narration exists, and
  // live.text is read first, so a fresh prompt would flip the headline to the
  // bare claude title until the narration lands. A title echo is byte-identical
  // to its session's title; drop it and fall through to the real summary. A
  // genuine narration (2-3 sentences) never matches.
  const liveSession = live?.sessionId
    ? byRecency.find((s) => s.sessionId === live.sessionId)
    : undefined;
  const liveNarration =
    live?.text?.trim() && live.text.trim() !== (liveSession?.title ?? '').trim()
      ? live.text.trim()
      : '';
  const liveText =
    liveNarration ||
    summarised?.description ||
    byRecency[0]?.title ||
    (presence === 'active' ? 'Working now.' : 'No active session right now.');

  const dur = live?.startTs ? duration(live.startTs, live.endTs) : null;
  const w = dev.windows;

  // The summary is clamped to three lines so cards stay a uniform height; the
  // toggle only appears when there is more to read, and expanding keeps the
  // card in place rather than routing away. Re-measured on text and resize.
  const summaryRef = useRef<HTMLParagraphElement>(null);
  const [showFull, setShowFull] = useState(false);
  const [overflows, setOverflows] = useState(false);
  useEffect(() => {
    const measure = () => {
      const el = summaryRef.current;
      if (!el || showFull) return;
      setOverflows(el.scrollHeight - el.clientHeight > 1);
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [liveText, showFull]);

  // The whole card opens this person's full analytics; nested controls (the
  // day picker, the button) stop propagation.
  const open = onOpen ? () => onOpen(dev.id) : undefined;
  return (
    <div
      className={`rt-devcard flex min-w-0 flex-col gap-3 rounded-2xl border border-white/10 bg-white/[0.03] p-4 outline-none transition-all${
        open
          ? ' cursor-pointer hover:-translate-y-px hover:border-primary-border focus-visible:border-primary-border'
          : ''
      }`}
      style={
        presence === 'active'
          ? {
              borderColor: 'color-mix(in oklab, var(--success) 40%, transparent)',
              boxShadow:
                '0 0 0 1px color-mix(in oklab, var(--success) 8%, transparent), 0 6px 22px color-mix(in oklab, var(--success) 5%, transparent)',
            }
          : undefined
      }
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
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-3">
          <Avatar name={name} avatarUrl={dev.avatarDataUrl} />
          <div className="flex min-w-0 flex-col">
            <span className="truncate text-sm font-medium text-text-primary">{name}</span>
            <span className="truncate text-xs text-text-muted">
              {live?.project ? (
                <>
                  working in <span className="text-text-secondary">{live.project}</span> ·{' '}
                </>
              ) : null}
              updated {timeAgo(dev.updatedAt ?? dev.lastActivity ?? null)}
            </span>
          </div>
        </div>
        <span
          className={`mt-1 h-2.5 w-2.5 shrink-0 rounded-full ${
            presence === 'active' ? 'bg-success' : presence === 'idle' ? 'bg-accent-amber' : 'bg-text-muted'
          }`}
          title={presence}
        />
      </div>

      <div className="flex flex-col gap-1">
        <p
          ref={summaryRef}
          title={liveText}
          className={`wrap-anywhere text-sm text-text-secondary${showFull ? '' : ' line-clamp-3'}`}
        >
          {liveText}
        </p>
        {(overflows || showFull) && (
          <button
            type="button"
            aria-expanded={showFull}
            className="self-start text-[11px] font-semibold text-text-secondary hover:text-text-primary"
            onClick={(e) => {
              e.stopPropagation();
              setShowFull((v) => !v);
            }}
          >
            {showFull ? 'Show less' : 'Show more'}
          </button>
        )}
      </div>

      {/* The live sitting; today's effort lives in the pill below. */}
      <div className="flex flex-wrap items-center gap-x-2 text-xs tabular-nums text-text-dim">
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

      <div className="flex items-center justify-between gap-2 rounded-lg border border-success-border bg-success-bg px-3 py-1.5 text-xs text-text-secondary">
        <span>
          ✍ <b className="tabular-nums text-success">{(w?.today?.words ?? 0).toLocaleString()}</b>{' '}
          words typed today
        </span>
        <span>
          <b className="tabular-nums text-success">{w?.today?.prompts ?? 0}</b> prompts
        </span>
      </div>

      <TrailPanel trail={dev.trail ?? []} peers={peers} />

      <div className="grid grid-cols-4 gap-1.5">
        <WindowTile label="Today" win={w?.today} showCost={showCost} />
        <WindowTile label="Yesterday" win={w?.yesterday} showCost={showCost} />
        <WindowTile label="7 days" win={w?.week} showCost={showCost} />
        <WindowTile label="30 days" win={w?.month} showCost={showCost} />
      </div>

      {open && (
        <button
          type="button"
          className="inline-flex h-8 w-full items-center justify-center rounded-[10px] border border-white/10 bg-white/5 text-xs font-semibold text-text-primary transition-colors hover:bg-white/10"
          onClick={(e) => {
            e.stopPropagation();
            open();
          }}
        >
          <BarsIcon className="mr-1.5" />
          Full analytics
        </button>
      )}
    </div>
  );
};
