import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ChevronRight,
  GitCommitHorizontal,
  MessageSquare,
  Sparkles,
  Trophy,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { fmtTokens } from '@data/format';
import { fmtUsd, useShowCost } from '@data/showCost';
import type { ApiDevSnapshot, ApiRopeSessionSummary, ApiRopeTrailPoint } from '@services/api';

/**
 * The whole team's activity, merged into one stream.
 *
 * The desktop app has always had a Feed for the person using it; a manager had
 * no equivalent for their team. This is that — sessions and check-ins from every
 * member, interleaved newest-first, so "what happened today" is one glance
 * rather than clicking through eight member pages.
 *
 * Built entirely from the team snapshot the Overview already polls, so it costs
 * no extra request. Blockers and wins are pulled out visually because they are
 * the two kinds of entry a manager acts on.
 *
 * Collapsed, every entry is one line, which is what makes the glance work. A
 * session line opens in place into the card shape the desktop Feed uses —
 * summary, meta chips, activity curve, sub-task stages — because that is as
 * deep as this data goes: prompts, replies, diffs and screenshots never leave
 * the member's machine, so nothing here can stand in for them.
 */

type EntryKind = 'session' | 'blocker' | 'win' | 'checkin';

interface FeedEntry {
  key: string;
  kind: EntryKind;
  at: string;
  memberId: string;
  memberName: string;
  initials: string;
  title: string;
  project?: string;
  /** The AI summary — carried only when it says something the title doesn't. */
  summary?: string;
  /** Set on session entries only; what the expanded card reads. Cost stays in
   *  here rather than on the entry so the collapsed line cannot print it. */
  session?: ApiRopeSessionSummary;
  /** The member's own hourly series, unsliced — the card windows it itself. */
  trail?: ApiRopeTrailPoint[];
}

const KIND_META: Record<
  EntryKind,
  { Icon: typeof Sparkles; className: string; label: string }
> = {
  session: { Icon: GitCommitHorizontal, className: 'text-text-secondary', label: 'worked on' },
  blocker: { Icon: AlertTriangle, className: 'text-error', label: 'is blocked' },
  win: { Icon: Trophy, className: 'text-success', label: 'logged a win' },
  checkin: { Icon: MessageSquare, className: 'text-text-secondary', label: 'checked in' },
};

const FILTERS: { key: 'all' | EntryKind; label: string }[] = [
  { key: 'all', label: 'Everything' },
  { key: 'blocker', label: 'Blockers' },
  { key: 'win', label: 'Wins' },
  { key: 'session', label: 'Work' },
  { key: 'checkin', label: 'Check-ins' },
];

const HOUR_MS = 3_600_000;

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
  trail: ApiRopeTrailPoint[] | undefined,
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

const Chip: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <span className="rounded-md border border-white/10 bg-white/5 px-2 py-1 n-label-regular text-text-secondary">
    {children}
  </span>
);

/**
 * Hand-drawn area sparkline. This component is on the Overview's critical path,
 * so a chart library here would ship to every manager whether or not anyone ever
 * expands a card. Two or fewer buckets is a stub that reads like a trend without
 * being one, so it draws nothing at all instead.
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

const SessionDetail: React.FC<{
  entry: FeedEntry;
  session: ApiRopeSessionSummary;
  domId: string;
}> = ({ entry, session, domId }) => {
  const showCost = useShowCost();
  const curve = useMemo(
    () => windowedTrail(entry.trail, session.startedAt, session.endedAt),
    [entry.trail, session.startedAt, session.endedAt],
  );

  const subTasks = session.subTasks ?? [];
  const span = fmtSpan(session.startedAt, session.endedAt);
  const tokens = session.tokens?.total ?? 0;
  const closed = subTasks.filter((t) => t.resolved).length;
  const stateKnown = subTasks.length > 0 && subTasks.every((t) => t.resolved !== undefined);

  return (
    <div
      id={domId}
      className="mb-3 ml-10 flex flex-col gap-3 rounded-xl border border-white/[0.07] bg-white/[0.03] p-3.5"
    >
      {entry.summary && (
        <p className="n-p3 leading-[150%] text-text-secondary">{entry.summary}</p>
      )}

      <div className="flex flex-wrap items-center gap-1.5">
        {entry.project && <Chip>{entry.project}</Chip>}
        {span && <Chip>{span}</Chip>}
        {tokens > 0 && <Chip>{fmtTokens(tokens)} tok</Chip>}
        {showCost && <Chip>{fmtUsd(session.costUsd)}</Chip>}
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
                  <span className="shrink-0 n-label-medium text-text-primary">
                    {fmtUsd(t.costUsd)}
                  </span>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};

export const TeamFeed: React.FC<{
  /** The team snapshot's per-member records, keyed by user id. */
  devices: Record<string, ApiDevSnapshot>;
  /** Restricts the feed to a scope — omit for everyone the caller can see. */
  memberIds?: string[];
  limit?: number;
  /**
   * What to render when nothing merges into the stream. Omitted, the panel
   * renders nothing — right for a section sitting among others, wrong for a page
   * whose whole body is this. Only the caller knows which it is, and only this
   * component knows whether there are entries, so the decision comes in as a
   * prop rather than being re-derived outside.
   */
  emptyState?: React.ReactNode;
}> = ({ devices, memberIds, limit = 40, emptyState }) => {
  const [filter, setFilter] = useState<'all' | EntryKind>('all');
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});

  const entries = useMemo(() => {
    const out: FeedEntry[] = [];
    for (const [id, dev] of Object.entries(devices)) {
      if (memberIds && !memberIds.includes(id)) continue;
      const name = dev.name || id;
      const initials = dev.initials || name.slice(0, 2).toUpperCase();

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
          initials,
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
          initials,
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
  }, [devices, memberIds]);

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
    <section className="glass flex flex-col gap-4 rounded-2xl p-5 md:p-6">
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
                  <span className="mt-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-full border border-white/10 bg-white/5 n-label-regular text-text-secondary">
                    {e.initials}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="n-p3 text-text-primary">
                      <Link
                        to={`/analytics/${e.memberId}`}
                        state={{ name: e.memberName }}
                        className="font-medium transition-colors hover:text-primary-light"
                      >
                        {e.memberName}
                      </Link>{' '}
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
                        <ChevronRight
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
                  <SessionDetail entry={e} session={e.session} domId={domId} />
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

export default TeamFeed;
