import React, { useMemo, useState } from 'react';
import { AlertTriangle, GitCommitHorizontal, MessageSquare, Sparkles, Trophy } from 'lucide-react';
import { Link } from 'react-router-dom';
import type { ApiDevSnapshot } from '@services/api';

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
  detail?: string;
  project?: string;
  costUsd?: number;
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

/** A session title that is a hash or random string tells a manager nothing. */
const looksLikeGibberish = (title: string): boolean => {
  const t = title.trim();
  if (!t || /\s/.test(t)) return false;
  const letters = t.replace(/[^a-zA-Z]/g, '');
  if (letters.length < 6) return false;
  return (letters.match(/[aeiou]/gi) ?? []).length / letters.length < 0.2;
};

export const TeamFeed: React.FC<{
  /** The team snapshot's per-member records, keyed by user id. */
  devices: Record<string, ApiDevSnapshot>;
  /** Restricts the feed to a scope — omit for everyone the caller can see. */
  memberIds?: string[];
  limit?: number;
}> = ({ devices, memberIds, limit = 40 }) => {
  const [filter, setFilter] = useState<'all' | EntryKind>('all');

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
        out.push({
          key: `s:${id}:${s.sessionId}`,
          kind: 'session',
          at,
          memberId: id,
          memberName: name,
          initials,
          title:
            raw && !looksLikeGibberish(raw) && !/^(Session|Subagent|Workflow) · /.test(raw)
              ? raw
              : (s.description ?? '').trim().slice(0, 80) ||
                (s.project ? `something in ${s.project}` : 'a session'),
          detail: s.description,
          project: s.project,
          costUsd: s.costUsd,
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

  if (entries.length === 0) return null;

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
            return (
              <div
                key={e.key}
                className="flex items-start gap-3 border-t border-white/[0.06] py-3 first:border-t-0"
              >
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
                    <span className="text-text-muted">{meta.label}</span> {e.title}
                  </p>
                  {e.detail && (
                    <p className="n-label-regular mt-1 line-clamp-2 text-text-secondary">
                      {e.detail}
                    </p>
                  )}
                </div>
                <div className="flex shrink-0 items-center gap-2.5 n-label-regular text-text-dim">
                  {e.project && e.kind === 'session' && (
                    <span className="hidden font-mono sm:inline">{e.project}</span>
                  )}
                  <meta.Icon size={12} className={meta.className} />
                  <span className="w-14 text-right">{fmtWhen(e.at)}</span>
                </div>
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
