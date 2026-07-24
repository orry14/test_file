import React, { useEffect, useMemo } from 'react';
import { NavLink, useParams, Navigate } from 'react-router-dom';
import clsx from 'clsx';
import { Inbox as InboxIcon, ListChecks } from 'lucide-react';
import { useAppDispatch, useAppSelector } from '@store/store';
import { selectCurrentUser } from '@store/slices/userSlice';
import { resolveTeamMember } from '@data/resolveMember';
import { makeSelectExtractedItems } from '@store/slices/extractedActivitySlice';
import { fetchTasks, selectTasks } from '@store/slices/tasksSlice';
import Inbox from '@pages/Inbox';
import Tasks from '@pages/Tasks';

/**
 * Work — your own work in one place, as two tabs.
 *
 * Inbox and Tasks were separate rail entries, but they're two stages of one
 * pipeline, not two subjects: Inbox is what the connected sources pulled in
 * (untriaged), Tasks is what's been committed to and is being tracked. Same
 * person, same question ("what's on my plate?"), so they share a page.
 *
 * The tab lives in the URL (/work/inbox, /work/tasks) rather than in component
 * state, so a tab is linkable, survives a refresh, and the browser's back button
 * does what you'd expect. Each tab keeps its own page component — this is a
 * container, not a rewrite.
 */

export type WorkTab = 'inbox' | 'tasks';

const TABS: { key: WorkTab; label: string; icon: typeof InboxIcon }[] = [
  { key: 'inbox', label: 'Inbox', icon: InboxIcon },
  { key: 'tasks', label: 'Tasks', icon: ListChecks },
];

export const Work: React.FC = () => {
  const dispatch = useAppDispatch();
  const { tab } = useParams<{ tab?: string }>();
  const user = useAppSelector(selectCurrentUser);
  const member = useMemo(() => (user ? resolveTeamMember(user) : null), [user]);

  const extracted = useAppSelector(makeSelectExtractedItems(member?.id));
  const tasks = useAppSelector(selectTasks);

  // Fetch tasks up front so the Tasks badge is honest even while you're sitting
  // on the Inbox tab — otherwise it would read 0 until you clicked across.
  useEffect(() => {
    dispatch(fetchTasks({}));
  }, [dispatch]);

  // Inbox count mirrors what the Inbox tab actually lists: extracted items that
  // feed the task list (Bitbucket commits never do) and aren't ticked off yet.
  const inboxCount = useMemo(
    () => extracted.filter((i) => i.source !== 'Bitbucket' && !i.done).length,
    [extracted],
  );
  const openTaskCount = useMemo(() => tasks.filter((t) => t.status !== 'done').length, [tasks]);

  // Unknown tab → Inbox, rather than a blank page.
  if (tab && tab !== 'inbox' && tab !== 'tasks') return <Navigate to="/work/inbox" replace />;
  const active: WorkTab = tab === 'tasks' ? 'tasks' : 'inbox';

  const countFor = (key: WorkTab) => (key === 'inbox' ? inboxCount : openTaskCount);

  return (
    <div className="flex flex-col gap-6">
      {/* Page header — the one title for both tabs */}
      <div className="flex flex-col gap-1">
        <p className="eyebrow">Work</p>
        <h1 className="h-title text-text-primary">
          Everything on your <span className="gradient-word">plate</span>.
        </h1>
        <p className="n-p2 mt-1 text-text-secondary">
          <span className="text-text-primary">Inbox</span> is what your connected sources pulled
          in. <span className="text-text-primary">Tasks</span> is what you've committed to and are
          tracking.
        </p>
      </div>

      {/* Tabs — the URL is the source of truth, so these are links, not buttons */}
      <div
        role="tablist"
        aria-label="Work"
        className="flex w-fit items-center gap-1 rounded-2xl border border-white/10 bg-white/5 p-1"
      >
        {TABS.map(({ key, label, icon: Icon }) => {
          const count = countFor(key);
          return (
            <NavLink
              key={key}
              to={`/work/${key}`}
              role="tab"
              aria-selected={active === key}
              className={clsx(
                'inline-flex items-center gap-2 rounded-xl px-4 py-2 n-p3-medium transition-colors',
                active === key
                  ? 'bg-primary-bg text-primary-light'
                  : 'text-text-secondary hover:bg-white/5 hover:text-text-primary',
              )}
            >
              <Icon size={15} />
              {label}
              {count > 0 && (
                <span
                  className={clsx(
                    'grid h-5 min-w-5 place-items-center rounded-full px-1.5 n-label-medium',
                    active === key
                      ? 'bg-primary-light/20 text-primary-light'
                      : 'bg-white/10 text-text-muted',
                  )}
                >
                  {count}
                </span>
              )}
            </NavLink>
          );
        })}
      </div>

      {/* The tab's own page, minus its header (Work owns that) */}
      {active === 'inbox' ? <Inbox embedded /> : <Tasks embedded />}
    </div>
  );
};

export default Work;
