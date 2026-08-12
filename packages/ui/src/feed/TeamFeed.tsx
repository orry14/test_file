import React, { useMemo, useState } from 'react';
import type { DevSnapshot, SessionSummary, SubTask, TrailPoint, TranscriptTurn } from '@ropeteam/contracts';
import { displayIdentity, fmtTokens } from '@ropeteam/core';

/**
 * The whole team's activity, merged into one stream — one implementation for
 * the web dashboard and the desktop app. Purely presentational: it derives
 * every entry from the synced snapshot the caller already holds, so it needs
 * no data source of its own. Collapsed, every entry is one line; a session
 * line opens in place into the summary/chips/curve/sub-task card — that is as
 * deep as this stream goes. Conversations live behind the org transcript door,
 * not here.
 */

type EntryKind = 'session' | 'blocker' | 'win' | 'checkin';

interface FeedEntry {
  key: string;
  kind: EntryKind;
  at: string;
  memberId: string;
  memberName: string;
  avatarUrl?: string;
  title: string;
  project?: string;
  /** The AI summary — carried only when it says something the title doesn't. */
  summary?: string;
  /** Set on session entries only; what the expanded card reads. Cost stays in
   *  here rather than on the entry so the collapsed line cannot print it. */
  session?: SessionSummary;
  /** The member's own hourly series, unsliced — the card windows it itself. */
  trail?: TrailPoint[];
}

/** The stored conversation for one session — the same shape the read door returns. */
export interface FeedTranscript {
  turns: TranscriptTurn[];
  omittedTurns: number;
}

const FILTERS: { key: 'all' | EntryKind; label: string }[] = [
  { key: 'all', label: 'Everything' },
  { key: 'blocker', label: 'Blockers' },
  { key: 'win', label: 'Wins' },
  { key: 'session', label: 'Work' },
  { key: 'checkin', label: 'Check-ins' },
];

const HOUR_MS = 3_600_000;

const fmtUsd = (n: number): string =>
  `$${n >= 1000 ? n.toLocaleString('en-US', { maximumFractionDigits: 0 }) : n.toFixed(2)}`;

const fmtWhen = (iso: string): string => {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return '';
  const mins = Math.round((Date.now() - t) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  if (mins < 60 * 24) return `${Math.round(mins / 60)}h ago`;
  const d = new Date(t);
  return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
};

const fmtSpan = (from?: string, to?: string): string | null => {
  if (!from || !to) return null;
  const mins = Math.round((Date.parse(to) - Date.parse(from)) / 60000);
  if (!Number.isFinite(mins) || mins <= 0) return null;
  if (mins < 60) return `${mins}m`;
  const h = Math.floor(mins / 60);
  return mins % 60 === 0 ? `${h}h` : `${h}h ${mins % 60}m`;
};

const fmtClock = (ms: number): string =>
  new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

/** A session title that is a hash or random string tells a manager nothing. */
const looksLikeGibberish = (title: string): boolean => {
  const t = title.trim();
  if (!t || /\s/.test(t)) return false;
  const letters = t.replace(/[^a-zA-Z]/g, '');
  if (letters.length < 6) return false;
  return (letters.match(/[aeiou]/gi) ?? []).length / letters.length < 0.2;
};

/** Two-letter initials: "Hanif Mohammed" → HM, "Shyma" → SH. */
const initialsOf = (name: string): string => {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return '?';
  const letters = words.length >= 2 ? words[0][0] + words[1][0] : words[0].slice(0, 2);
  return letters.toUpperCase();
};

/** Older desktop builds synced sub-tasks as bare strings — accept both shapes. */
const normSubTask = (t: SubTask): SubTask =>
  typeof (t as unknown) === 'string' ? { summary: String(t), costUsd: 0 } : t;

/**
 * Sub-task summaries arrive in two shapes depending on how old the member's
 * desktop build is: "auth.service.ts, jwt.guard.ts · npm, git" — files, then
 * tools — from current ones, and a bare "10 files" from older ones. Split only
 * when the separator is actually there, so the old shape passes through whole;
 * `paths` is how the row knows whether it is holding filenames or a tally.
 */
const splitSubTask = (summary: string): { work: string; tools: string[]; paths: boolean } => {
  const at = summary.indexOf(' · ');
  if (at === -1) return { work: summary.trim(), tools: [], paths: false };
  return {
    work: summary.slice(0, at).trim(),
    tools: summary
      .slice(at + 3)
      .split(/\s*[·,]\s*/)
      .filter(Boolean),
    paths: true,
  };
};

interface CurvePoint {
  ms: number;
  tok: number;
}

/**
 * The snapshot carries no per-session token series — `trail` is the whole
 * member's hourly buckets. So the most a session card can honestly draw is that
 * member's activity over the hours its own window touches, which is what the
 * caption under the curve says. A bucket is stamped at its start, so the test is
 * overlap with [startedAt, endedAt], not containment.
 */
const windowedTrail = (
  trail: TrailPoint[] | undefined,
  startedAt?: string,
  endedAt?: string,
): CurvePoint[] => {
  const from = Date.parse(startedAt ?? '');
  const to = endedAt ? Date.parse(endedAt) : from;
  if (!trail || Number.isNaN(from) || Number.isNaN(to)) return [];
  const out: CurvePoint[] = [];
  for (const p of trail) {
    const ms = Date.parse(p.t);
    if (Number.isNaN(ms) || ms + HOUR_MS <= from || ms > to) continue;
    out.push({ ms, tok: p.tok ?? 0 });
  }
  return out.sort((a, b) => a.ms - b.ms);
};

// The two apps carry incompatible lucide majors, so the handful of glyphs the
// feed needs are inlined instead of imported.
const glyph = (paths: React.ReactNode): React.FC<{ size: number; className?: string }> =>
  function FeedGlyph({ size, className }) {
    return (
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
        {paths}
      </svg>
    );
  };

const CommitIcon = glyph(
  <>
    <circle cx="12" cy="12" r="3" />
    <line x1="3" x2="9" y1="12" y2="12" />
    <line x1="15" x2="21" y1="12" y2="12" />
  </>,
);
const AlertIcon = glyph(
  <>
    <path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3" />
    <path d="M12 9v4" />
    <path d="M12 17h.01" />
  </>,
);
const TrophyIcon = glyph(
  <>
    <path d="M6 9H4.5a2.5 2.5 0 0 1 0-5H6" />
    <path d="M18 9h1.5a2.5 2.5 0 0 0 0-5H18" />
    <path d="M4 22h16" />
    <path d="M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22" />
    <path d="M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22" />
    <path d="M18 2H6v7a6 6 0 0 0 12 0V2Z" />
  </>,
);
const MessageIcon = glyph(
  <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />,
);
const ChevronIcon = glyph(<path d="m9 18 6-6-6-6" />);

const KIND_META: Record<
  EntryKind,
  { Icon: React.FC<{ size: number; className?: string }>; className: string; label: string }
> = {
  session: { Icon: CommitIcon, className: 'text-text-secondary', label: 'worked on' },
  blocker: { Icon: AlertIcon, className: 'text-error', label: 'is blocked' },
  win: { Icon: TrophyIcon, className: 'text-success', label: 'logged a win' },
  checkin: { Icon: MessageIcon, className: 'text-text-secondary', label: 'checked in' },
};

const Avatar: React.FC<{ name: string; avatarUrl?: string }> = ({ name, avatarUrl }) =>
  avatarUrl ? (
    <img className="mt-0.5 h-7 w-7 shrink-0 rounded-full object-cover" src={avatarUrl} alt={name} />
  ) : (
    <span
      className="mt-0.5 grid h-7 w-7 shrink-0 select-none place-items-center rounded-full bg-primary-bg text-[10px] font-semibold text-primary-light"
      title={name}
      aria-hidden
    >
      {initialsOf(name)}
    </span>
  );

const Chip: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <span className="rounded-md border border-white/10 bg-white/5 px-2 py-1 n-label-regular text-text-secondary">
    {children}
  </span>
);

/**
 * Hand-drawn area sparkline — a chart library here would ship to every reader
 * whether or not anyone ever expands a card. Two or fewer buckets is a stub
 * that reads like a trend without being one, so it draws nothing at all.
 */
const ActivityCurve: React.FC<{ points: CurvePoint[]; gradientId: string }> = ({
  points,
  gradientId,
}) => {
  if (points.length < 3) return null;
  const peak = Math.max(...points.map((p) => p.tok));
  if (peak <= 0) return null;

  const x = (i: number) => (i / (points.length - 1)) * 100;
  const y = (tok: number) => 30 - (tok / peak) * 28;
  const line = points
    .map((p, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(2)} ${y(p.tok).toFixed(2)}`)
    .join(' ');

  return (
    <div>
      <svg
        viewBox="0 0 100 32"
        preserveAspectRatio="none"
        className="h-14 w-full"
        role="presentation"
      >
        <defs>
          <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--color-primary-400)" stopOpacity={0.45} />
            <stop offset="100%" stopColor="var(--color-primary-400)" stopOpacity={0.02} />
          </linearGradient>
        </defs>
        <path d={`${line} L100 32 L0 32 Z`} fill={`url(#${gradientId})`} />
        <path
          d={line}
          fill="none"
          stroke="var(--color-primary-400)"
          strokeWidth={1.5}
          strokeLinejoin="round"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
      <p className="n-label-regular mt-1.5 leading-[140%] text-text-dim">
        {fmtClock(points[0].ms)}–{fmtClock(points[points.length - 1].ms)} ·{' '}
        {fmtTokens(points.reduce((n, p) => n + p.tok, 0))} tok — everything this member ran during
        these hours, not this session alone
      </p>
    </div>
  );
};

const turnClock = (iso: string): string => {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? '' : fmtClock(t);
};

const TurnLine: React.FC<{ turn: TranscriptTurn }> = ({ turn }) => (
  <div className="mb-2.5">
    <span className="flex items-baseline gap-2">
      <span
        className={
          'n-label-medium ' + (turn.role === 'user' ? 'text-primary-light' : 'text-text-secondary')
        }
      >
        {turn.role === 'user' ? 'They asked' : 'Claude'}
      </span>
      <span className="n-label-regular text-text-muted">{turnClock(turn.ts)}</span>
    </span>
    <p className="whitespace-pre-wrap break-words n-p3 leading-[150%] text-text-primary">
      {turn.text}
    </p>
  </div>
);

const SessionDetail: React.FC<{
  entry: FeedEntry;
  session: SessionSummary;
  domId: string;
  showCost: boolean;
  getTranscript?: (memberId: string, sessionId: string) => Promise<FeedTranscript | null>;
}> = ({ entry, session, domId, showCost, getTranscript }) => {
  const curve = useMemo(
    () => windowedTrail(entry.trail, session.startedAt, session.endedAt),
    [entry.trail, session.startedAt, session.endedAt],
  );
  const [convoOpen, setConvoOpen] = useState(false);
  const [convo, setConvo] = useState<FeedTranscript | 'loading' | 'missing' | null>(null);

  // A private session never syncs its turns, so the door would refuse it — no
  // point offering a control that can only say no.
  const canView = Boolean(getTranscript) && session.private !== true;
  const openConvo = () => {
    const next = !convoOpen;
    setConvoOpen(next);
    // Refetch on open when we have no turns yet — 'missing' can be a transient
    // fetch failure the reader should be able to retry, not just a hard no.
    if (next && (convo === null || convo === 'missing') && getTranscript) {
      setConvo('loading');
      getTranscript(entry.memberId, session.sessionId)
        .then((r) => setConvo(r && r.turns.length ? r : 'missing'))
        .catch(() => setConvo('missing'));
    }
  };

  const subTasks = (session.subTasks ?? []).map(normSubTask);
  const span = fmtSpan(session.startedAt, session.endedAt);
  const tokens = session.tokens?.total ?? 0;
  const closed = subTasks.filter((t) => t.resolved).length;
  const stateKnown = subTasks.length > 0 && subTasks.every((t) => t.resolved !== undefined);

  return (
    <div
      id={domId}
      className="mb-3 ml-10 flex flex-col gap-3 rounded-xl border border-white/[0.07] bg-white/[0.03] p-3.5"
    >
      {entry.summary && <p className="n-p3 leading-[150%] text-text-secondary">{entry.summary}</p>}

      <div className="flex flex-wrap items-center gap-1.5">
        {entry.project && <Chip>{entry.project}</Chip>}
        {span && <Chip>{span}</Chip>}
        {tokens > 0 && <Chip>{fmtTokens(tokens)} tok</Chip>}
        {showCost && session.costUsd > 0 && <Chip>{fmtUsd(session.costUsd)}</Chip>}
        {subTasks.length > 0 && (
          <Chip>
            {subTasks.length} step{subTasks.length === 1 ? '' : 's'}
            {stateKnown ? ` · ${closed} closed` : ''}
          </Chip>
        )}
      </div>

      <ActivityCurve points={curve} gradientId={`${domId}-fill`} />

      {subTasks.length > 0 && (
        <div className="flex flex-col gap-1">
          {subTasks.map((t, i) => {
            const { work, tools, paths } = splitSubTask(t.summary ?? '');
            return (
              <div
                key={`${i}:${t.summary}`}
                className="flex items-center justify-between gap-3 rounded-lg border border-white/[0.06] bg-white/[0.03] px-2.5 py-1.5"
              >
                <span className="flex min-w-0 items-center gap-2">
                  <span
                    title={
                      t.resolved === undefined ? undefined : t.resolved ? 'resolved' : 'still open'
                    }
                    className={
                      'h-1.5 w-1.5 shrink-0 rounded-full ' +
                      (t.resolved === undefined
                        ? 'bg-white/20'
                        : t.resolved
                          ? 'bg-success'
                          : 'bg-accent-amber')
                    }
                  />
                  <span
                    className={
                      'truncate n-label-regular text-text-secondary' + (paths ? ' font-mono' : '')
                    }
                  >
                    {work || 'a step'}
                  </span>
                  {tools.map((tool) => (
                    <span
                      key={tool}
                      className="hidden shrink-0 rounded border border-white/10 px-1.5 py-0.5 n-label-regular text-text-muted sm:inline"
                    >
                      {tool}
                    </span>
                  ))}
                </span>
                {showCost && (
                  <span className="shrink-0 n-label-medium text-text-primary">{fmtUsd(t.costUsd)}</span>
                )}
              </div>
            );
          })}
        </div>
      )}

      {canView && (
        <div className="flex flex-col gap-2 border-t border-white/[0.06] pt-3">
          <button
            type="button"
            onClick={openConvo}
            aria-expanded={convoOpen}
            className="w-fit n-label-medium text-text-secondary transition-colors hover:text-text-primary"
          >
            {convoOpen ? 'Hide conversation' : 'View conversation'}
          </button>
          {convoOpen && (
            <div className="max-h-80 overflow-y-auto rounded-lg border border-white/10 bg-white/[0.02] p-3">
              {convo === 'loading' || convo === null ? (
                <p className="n-p3 text-text-secondary">Loading…</p>
              ) : convo === 'missing' ? (
                <p className="n-p3 text-text-secondary">
                  No conversation to show — it may not be stored (transcript sync off, or the
                  session predates their consent), or it didn't load just now. Close and reopen to
                  try again.
                </p>
              ) : (
                <>
                  {convo.omittedTurns > 0 && (
                    <p className="mb-2 italic n-label-regular text-text-muted">
                      {convo.omittedTurns} earlier turns not shown
                    </p>
                  )}
                  {convo.turns.map((t) => (
                    <TurnLine key={t.uuid} turn={t} />
                  ))}
                </>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export interface TeamFeedProps {
  /** The snapshot's per-member records — keyed by user id, or a plain array. */
  devices: Record<string, DevSnapshot> | DevSnapshot[];
  /** Adds dollar chips to expanded cards. Never shown on a collapsed line. */
  showCost?: boolean;
  /** Open this member's own view. Omitted, the name renders inert. */
  onOpenMember?: (memberId: string, memberName: string) => void;
  /** Restricts the feed to a scope — omit for everyone the caller can see. */
  memberIds?: string[];
  /** Fetch a session's stored conversation. Omitted, expanded cards show no
   *  "View conversation" control — the shared component holds no door of its
   *  own; each client injects the read it is allowed to make. */
  getTranscript?: (memberId: string, sessionId: string) => Promise<FeedTranscript | null>;
  limit?: number;
  /** What to render when nothing merges into the stream. Omitted, the panel
   *  renders nothing — right for a section among others, wrong for a page
   *  whose whole body is this. Only the caller knows which it is. */
  emptyState?: React.ReactNode;
}

export const TeamFeed: React.FC<TeamFeedProps> = ({
  devices,
  showCost = false,
  onOpenMember,
  memberIds,
  getTranscript,
  limit = 40,
  emptyState,
}) => {
  const [filter, setFilter] = useState<'all' | EntryKind>('all');
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});

  const byId = useMemo<Record<string, DevSnapshot>>(
    () =>
      Array.isArray(devices) ? Object.fromEntries(devices.map((d) => [d.id, d])) : devices,
    [devices],
  );

  const entries = useMemo(() => {
    const out: FeedEntry[] = [];
    for (const [id, dev] of Object.entries(byId)) {
      if (memberIds && !memberIds.includes(id)) continue;
      const name = dev.name || dev.email ? displayIdentity(dev).name : id;
      const avatarUrl = dev.avatarDataUrl;

      for (const s of dev.sessions ?? []) {
        const at = s.endedAt || s.startedAt;
        if (!at) continue;
        const raw = (s.title ?? '').trim();
        const named =
          Boolean(raw) && !looksLikeGibberish(raw) && !/^(Session|Subagent|Workflow) · /.test(raw);
        const description = (s.description ?? '').trim();
        out.push({
          key: `s:${id}:${s.sessionId}`,
          kind: 'session',
          at,
          memberId: id,
          memberName: name,
          avatarUrl,
          title: named
            ? raw
            : description.slice(0, 80) ||
              (s.project ? `something in ${s.project}` : 'a session'),
          // When the title already IS the description, repeating it on expand
          // makes opening the card look broken.
          summary: named ? description || undefined : undefined,
          project: s.project,
          session: s,
          trail: dev.trail,
        });
      }

      for (const c of dev.checkins ?? []) {
        if (!c.ts) continue;
        const kind: EntryKind =
          c.type === 'blocker' ? 'blocker' : c.type === 'win' ? 'win' : 'checkin';
        out.push({
          key: `c:${id}:${c.ts}:${(c.text ?? '').slice(0, 12)}`,
          kind,
          at: c.ts,
          memberId: id,
          memberName: name,
          avatarUrl,
          title: (c.text ?? '').trim() || 'checked in',
        });
      }
    }
    const sorted = out.sort((a, b) => b.at.localeCompare(a.at));
    // The same person, same title, back to back is one effort split across
    // sittings. Repeating the line adds nothing and pushes real news down.
    return sorted.filter(
      (e, i) =>
        i === 0 || e.memberId !== sorted[i - 1].memberId || e.title !== sorted[i - 1].title,
    );
  }, [byId, memberIds]);

  const shown = useMemo(
    () => (filter === 'all' ? entries : entries.filter((e) => e.kind === filter)).slice(0, limit),
    [entries, filter, limit],
  );

  const counts = useMemo(() => {
    const c = { blocker: 0, win: 0 };
    for (const e of entries) {
      if (e.kind === 'blocker') c.blocker += 1;
      if (e.kind === 'win') c.win += 1;
    }
    return c;
  }, [entries]);

  const toggle = (key: string) => setExpanded((o) => ({ ...o, [key]: !o[key] }));

  if (entries.length === 0) return emptyState ? <>{emptyState}</> : null;

  return (
    <section className="rt-feed glass flex flex-col gap-4 rounded-2xl p-5 md:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="eyebrow">Team feed</p>
          <p className="n-label-regular mt-0.5 text-text-muted">
            Everything the team has done, newest first
            {counts.blocker > 0 && <> · {counts.blocker} blocked</>}
            {counts.win > 0 && <> · {counts.win} wins</>}
          </p>
        </div>
        <div className="inline-flex w-fit rounded-full border border-white/10 bg-white/5 p-0.5">
          {FILTERS.map((f) => (
            <button
              key={f.key}
              type="button"
              onClick={() => setFilter(f.key)}
              className={
                'rounded-full px-3 py-1.5 n-label-medium transition-colors ' +
                (filter === f.key
                  ? 'bg-white/10 text-text-primary'
                  : 'text-text-secondary hover:text-text-primary')
              }
            >
              {f.label}
            </button>
          ))}
        </div>
      </div>

      {shown.length === 0 ? (
        <p className="n-p3 text-text-secondary">Nothing of that kind in the current data.</p>
      ) : (
        <div className="flex flex-col">
          {shown.map((e) => {
            const meta = KIND_META[e.kind];
            // Check-ins are already the member's own one line — there is
            // nothing underneath them to open.
            const openable = Boolean(e.session);
            const isOpen = openable && expanded[e.key] === true;
            const domId = `tf-${e.key.replace(/[^a-zA-Z0-9]/g, '-')}`;
            return (
              <div key={e.key} className="border-t border-white/[0.06] first:border-t-0">
                <div className="flex items-start gap-3 py-3">
                  <Avatar name={e.memberName} avatarUrl={e.avatarUrl} />
                  <div className="min-w-0 flex-1">
                    <p className="n-p3 text-text-primary">
                      {onOpenMember ? (
                        <button
                          type="button"
                          className="font-medium transition-colors hover:text-primary-light"
                          onClick={() => onOpenMember(e.memberId, e.memberName)}
                        >
                          {e.memberName}
                        </button>
                      ) : (
                        <span className="font-medium">{e.memberName}</span>
                      )}{' '}
                      <span className="text-text-muted">{meta.label}</span>{' '}
                      {openable ? (
                        <button
                          type="button"
                          onClick={() => toggle(e.key)}
                          aria-expanded={isOpen}
                          aria-controls={domId}
                          className="text-left n-p3 transition-colors hover:text-primary-light"
                        >
                          {e.title}
                        </button>
                      ) : (
                        e.title
                      )}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-2.5 n-label-regular text-text-dim">
                    {e.project && e.kind === 'session' && (
                      <span className="hidden font-mono sm:inline">{e.project}</span>
                    )}
                    <meta.Icon size={12} className={meta.className} />
                    <span className="w-14 text-right">{fmtWhen(e.at)}</span>
                    {openable ? (
                      <button
                        type="button"
                        onClick={() => toggle(e.key)}
                        aria-expanded={isOpen}
                        aria-controls={domId}
                        aria-label={isOpen ? 'Hide session detail' : 'Show session detail'}
                        className="transition-colors hover:text-text-secondary"
                      >
                        <ChevronIcon
                          size={14}
                          className={'transition-transform ' + (isOpen ? 'rotate-90' : '')}
                        />
                      </button>
                    ) : (
                      <span className="w-3.5" aria-hidden />
                    )}
                  </div>
                </div>
                {isOpen && e.session && (
                  <SessionDetail
                    entry={e}
                    session={e.session}
                    domId={domId}
                    showCost={showCost}
                    getTranscript={getTranscript}
                  />
                )}
              </div>
            );
          })}
        </div>
      )}

      {entries.length > shown.length && (
        <p className="n-label-regular text-text-dim">
          Showing {shown.length} of {entries.length} entries.
        </p>
      )}
    </section>
  );
};
