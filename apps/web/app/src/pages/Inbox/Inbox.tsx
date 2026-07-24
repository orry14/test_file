import React, { useMemo } from 'react';
import { ListChecks, GitCommit, Ticket, type LucideIcon } from 'lucide-react';
import { useAppDispatch, useAppSelector } from '@store/store';
import { selectCurrentUser } from '@store/slices/userSlice';
import { resolveTeamMember } from '@data/resolveMember';
import { buildMemberHistory, toActionItem } from '@data/activitySource';
import { makeSelectExtractedItems, toggleExtractedItem } from '@store/slices/extractedActivitySlice';
import { dayLabel } from '@components/Dashboard/chartUtils';
import { ActionItemList } from '@components/MyDay';
import type { IngestSource, MemberDay } from '@appTypes/models';

const FEED_LIMIT = 20;

/** Reads a theme CSS var at runtime — FeedSection's `accent` prop feeds an
 *  inline `style` (with an alpha suffix appended), so it needs a resolved hex. */
const cssVar = (name: string, fallback: string): string =>
  (typeof document !== 'undefined'
    ? getComputedStyle(document.documentElement).getPropertyValue(name).trim()
    : '') || fallback;

interface FeedRow {
  date: string;
  detail: string;
  count: number;
  unit: string;
}

/** Bitbucket's headline number is commits, not PRs — matches the convention elsewhere. */
const buildFeed = (history: MemberDay[], source: 'Bitbucket' | 'Jira'): FeedRow[] =>
  history
    .filter((day) => day.sources[source])
    .slice(-FEED_LIMIT)
    .map((day) => {
      const entry = day.sources[source as IngestSource]!;
      const count = source === 'Bitbucket' ? (entry.secondaryCount ?? 0) : entry.count;
      const unit = source === 'Bitbucket' ? (entry.secondaryUnit ?? 'commit') : entry.unit;
      return { date: day.date, detail: entry.detail ?? `${source} activity`, count, unit };
    })
    .reverse(); // most recent first

/**
 * Member-only feed (FR-3.1/AUT-1): every task, commit, and ticket extracted
 * from the member's own connected sources (Integrations → "Extract now") —
 * nothing typed in by hand, nothing rolled up team-wide.
 */
/** `embedded` = rendered as a tab inside the Work page, which owns the page
 *  header — so this one suppresses its own rather than stacking two titles. */
export const Inbox: React.FC<{ embedded?: boolean }> = ({ embedded = false }) => {
  const dispatch = useAppDispatch();
  const user = useAppSelector(selectCurrentUser);
  // The real signed-in account — no persona stand-in. ProtectedRoute already
  // guarantees a signed-in user by the time this page renders.
  const member = useMemo(() => (user ? resolveTeamMember(user) : null), [user]);

  const extractedItems = useAppSelector(makeSelectExtractedItems(member?.id));

  // Newest extraction first — Jira/Gmail feed the task list, Bitbucket never does.
  const tasks = useMemo(
    () =>
      [...extractedItems]
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .filter((i) => i.source !== 'Bitbucket')
        .map((i) => toActionItem(i, i.source === 'Gmail' ? 'Email' : 'Jira')),
    [extractedItems],
  );
  const toggleTask = (itemId: string) => {
    if (member) dispatch(toggleExtractedItem({ userId: member.id, itemId }));
  };

  const fullHistory = useMemo(() => buildMemberHistory(extractedItems), [extractedItems]);
  const { commits, tickets } = useMemo(
    () => ({
      commits: buildFeed(fullHistory, 'Bitbucket'),
      tickets: buildFeed(fullHistory, 'Jira'),
    }),
    [fullHistory],
  );

  if (!member) return null;

  return (
    <div className="flex flex-col gap-6">
      {/* Page header — omitted when tabbed inside Work, which supplies its own */}
      {!embedded && (
        <div className="flex flex-col gap-1">
          <p className="eyebrow">Inbox</p>
          <h1 className="h-title text-text-primary">
            Everything <span className="gradient-word">extracted</span> from your work.
          </h1>
          <p className="n-p2 mt-1 text-text-secondary">
            Tasks, commits, and tickets — pulled from your connected sources, nothing typed in by
            hand.
          </p>
        </div>
      )}

      <ActionItemList items={tasks} onToggle={toggleTask} title="Tasks" icon={ListChecks} />

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <FeedSection title="Bitbucket commits" icon={GitCommit} accent={cssVar('--color-tag-blue', '#5da2ff')} rows={commits} emptyLabel="No commit activity yet" />
        <FeedSection title="Jira tickets" icon={Ticket} accent={cssVar('--color-accent-indigo', '#6366f1')} rows={tickets} emptyLabel="No ticket activity yet" />
      </div>
    </div>
  );
};

interface FeedSectionProps {
  title: string;
  icon: LucideIcon;
  accent: string;
  rows: FeedRow[];
  emptyLabel: string;
}

const FeedSection: React.FC<FeedSectionProps> = ({ title, icon: Icon, accent, rows, emptyLabel }) => (
  <div className="rounded-2xl border border-white/10 bg-white/5 p-5 md:p-6">
    <div className="mb-4 flex items-center gap-2">
      <Icon size={16} style={{ color: accent }} />
      <h2 className="n-h4 text-text-primary">{title}</h2>
    </div>

    {rows.length === 0 ? (
      <p className="n-p3 text-text-muted">{emptyLabel}</p>
    ) : (
      <ul className="space-y-2">
        {rows.map((row) => (
          <li
            key={row.date}
            className="flex items-center justify-between gap-3 rounded-xl border border-white/[0.06] bg-white/[0.03] p-3"
          >
            <div className="min-w-0">
              <p className="n-p3 truncate text-text-primary">{row.detail}</p>
              <p className="n-label-regular text-text-muted">{dayLabel(row.date)}</p>
            </div>
            <span
              className="shrink-0 rounded-full px-2.5 py-1 n-label-medium"
              style={{ backgroundColor: `${accent}1a`, color: accent }}
            >
              {row.count} {row.unit}
              {row.count !== 1 ? 's' : ''}
            </span>
          </li>
        ))}
      </ul>
    )}
  </div>
);

export default Inbox;
