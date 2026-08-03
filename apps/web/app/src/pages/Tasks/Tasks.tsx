import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Calendar,
  ListChecks,
  Plus,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { useAppDispatch, useAppSelector } from '@store/store';
import { Select } from '@components/Select';
import { useToast } from '@components/Feedback/ToastProvider';
import ConfirmDialog from '@components/Feedback/ConfirmDialog';
import { selectCurrentUser } from '@store/slices/userSlice';
import {
  fetchRoster,
  fetchTeams,
  selectRoster,
  selectSelectedTeam,
  selectTeams,
  makeSelectIsManagerAnywhere,
} from '@store/slices/teamsSlice';
import {
  createTask,
  updateTask,
  deleteTask,
  clearTasksError,
  selectTasks,
  selectTasksError,
  selectTasksStatus,
} from '@store/slices/tasksSlice';
import {
  TASK_PRIORITIES,
  TASK_STATUSES,
  type ApiTask,
  type TaskPriority,
  type TaskSource,
  type TaskStatus,
} from '@services/api';
import type { TeamMember } from '@appTypes/models';

/* ------------------------------------------------------------ meta maps ---- */

/** Reads a theme CSS var at runtime — these maps feed inline `style`/prop
 *  values (plain JS, can't use Tailwind classes), so they stay token-backed. */
const cssVar = (name: string, fallback: string): string =>
  (typeof document !== 'undefined'
    ? getComputedStyle(document.documentElement).getPropertyValue(name).trim()
    : '') || fallback;

const STATUS_META: Record<TaskStatus, { label: string; color: string }> = {
  not_started: { label: 'Not started', color: cssVar('--color-text-secondary', '#a0a0a0') },
  in_progress: { label: 'In progress', color: cssVar('--accent', '#ececec') },
  blocked: { label: 'Blocked', color: cssVar('--belay', '#e5484d') },
  submitted: { label: 'Submitted', color: cssVar('--color-accent-amber', '#f59e0b') },
  done: { label: 'Done', color: cssVar('--success', '#57a773') },
};

const PRIORITY_COLOR: Record<TaskPriority, string> = {
  P1: cssVar('--belay', '#e5484d'),
  P2: cssVar('--color-accent-amber', '#f59e0b'),
  P3: cssVar('--color-text-secondary', '#9ba2bc'),
  P4: cssVar('--color-text-muted', '#5e657e'),
};

const SOURCE_LABEL: Record<TaskSource, string> = {
  email: 'Gmail',
  jira: 'Jira',
  checkin: 'Check-in',
  chat: 'Chat',
  direct: 'Direct',
};

type StatusFilter = 'all' | TaskStatus;
type SourceFilter = 'all' | TaskSource;

/* ---------------------------------------------------------------- page ----- */

/**
 * Tasks — partnership-board's flow on Lead's data. Server scopes the list to
 * the caller (admin: all · manager: their teams · member: own); this page adds
 * filters (status/source/person/search), inline status + priority updates,
 * and create-with-assignment for staff. Every mutation persists via the API.
 */
/** `embedded` = rendered as a tab inside the Work page, which owns the page
 *  header. The "New task" button still has to show — only the title block goes. */
export const Tasks: React.FC<{ embedded?: boolean }> = ({ embedded = false }) => {
  const dispatch = useAppDispatch();
  const toast = useToast();
  const me = useAppSelector(selectCurrentUser);
  const tasks = useAppSelector(selectTasks);
  const status = useAppSelector(selectTasksStatus);
  const error = useAppSelector(selectTasksError);
  const roster = useAppSelector(selectRoster);
  const teams = useAppSelector(selectTeams);
  const selectedTeam = useAppSelector(selectSelectedTeam);
  const isManager = useAppSelector(makeSelectIsManagerAnywhere(me?.id));
  const isStaff = me?.role === 'admin' || isManager;

  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [sourceFilter, setSourceFilter] = useState<SourceFilter>('all');
  const [ownerFilter, setOwnerFilter] = useState<string>('all');
  const [query, setQuery] = useState('');
  const [showCreate, setShowCreate] = useState(false);
  // The task the bin has armed for deletion — nothing is destroyed until the
  // dialog confirms.
  const [pendingDelete, setPendingDelete] = useState<ApiTask | null>(null);
  const [deleting, setDeleting] = useState(false);

  // Tasks is only ever rendered embedded inside Work now (the standalone route
  // redirects here) — Work already dispatches fetchTasks on its own mount, so
  // the badge is honest even on the Inbox tab. A second identical dispatch
  // here raced it and could momentarily show a stale count between the two
  // responses landing; teams/roster are still fetched here since Work doesn't
  // need them.
  useEffect(() => {
    dispatch(fetchTeams());
    dispatch(fetchRoster());
  }, [dispatch]);

  const peopleById = useMemo(
    () => Object.fromEntries(roster.map((m) => [m.id, m])) as Record<string, TeamMember>,
    [roster],
  );

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return tasks
      .filter((t) => statusFilter === 'all' || t.status === statusFilter)
      .filter((t) => sourceFilter === 'all' || t.source === sourceFilter)
      .filter((t) => ownerFilter === 'all' || t.ownerId === ownerFilter)
      .filter(
        (t) =>
          !q ||
          t.title.toLowerCase().includes(q) ||
          t.notes.toLowerCase().includes(q) ||
          (peopleById[t.ownerId]?.name.toLowerCase().includes(q) ?? false),
      );
  }, [tasks, statusFilter, sourceFilter, ownerFilter, query, peopleById]);

  const openCount = tasks.filter((t) => t.status !== 'done').length;

  return (
    <div className="flex flex-col gap-6">
      {/* Header. Tabbed inside Work, the title block goes (Work owns it) but the
          action stays — it's the only way to create a task. */}
      <div className="flex items-end justify-between gap-4">
        {embedded ? (
          <p className="text-sm text-text-secondary">
            Assignees submit; assigners confirm done.
          </p>
        ) : (
          <div className="flex flex-col gap-1">
            <p className="eyebrow">Tasks</p>
            <h1 className="h-title text-text-primary">Work, tracked.</h1>
            <p className="n-p2 mt-1 text-text-secondary">
              From Gmail, Jira, check-ins, and chats — {openCount} open. Assignees submit;
              assigners confirm done.
            </p>
          </div>
        )}
        <button
          type="button"
          onClick={() => setShowCreate(true)}
          className="inline-flex h-11 shrink-0 items-center justify-center rounded-xl bg-primary px-5 text-sm font-semibold text-[var(--on-accent)] transition-[filter] hover:brightness-110"
        >
          <Plus size={16} className="mr-2" />
          New task
        </button>
      </div>

      {/* Error banner */}
      {error && (
        <div className="flex items-center justify-between rounded-xl border border-error-border bg-error-bg px-4 py-3">
          <span className="flex items-center gap-2 text-sm text-error">
            <AlertTriangle size={15} />
            {error}
          </span>
          <button
            type="button"
            onClick={() => dispatch(clearTasksError())}
            aria-label="Dismiss error"
            className="grid h-7 w-7 place-items-center rounded-lg text-error transition-colors hover:bg-white/5"
          >
            <X size={15} />
          </button>
        </div>
      )}

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative min-w-56 flex-1">
          <Search
            size={15}
            className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-text-muted"
          />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search tasks…"
            aria-label="Search tasks"
            className="w-full rounded-xl border border-white/10 bg-white/5 py-2.5 pl-9 pr-3 text-sm text-text-primary placeholder-text-dim transition-all focus:border-primary-border focus:outline-none"
          />
        </div>
        <FilterSelect
          value={statusFilter}
          onChange={(v) => setStatusFilter(v as StatusFilter)}
          options={[
            { value: 'all', label: 'Any status' },
            ...TASK_STATUSES.map((s) => ({ value: s, label: STATUS_META[s].label })),
          ]}
        />
        <FilterSelect
          value={sourceFilter}
          onChange={(v) => setSourceFilter(v as SourceFilter)}
          options={[
            { value: 'all', label: 'Any source' },
            ...(Object.keys(SOURCE_LABEL) as TaskSource[]).map((s) => ({
              value: s,
              label: SOURCE_LABEL[s],
            })),
          ]}
        />
        {isStaff && (
          <FilterSelect
            value={ownerFilter}
            onChange={setOwnerFilter}
            options={[
              { value: 'all', label: 'Anyone' },
              ...[...roster]
                .sort((a, b) => a.name.localeCompare(b.name))
                .map((m) => ({ value: m.id, label: m.name })),
            ]}
          />
        )}
      </div>

      {/* List */}
      {status === 'loading' && tasks.length === 0 ? (
        <div className="grid place-items-center rounded-2xl border border-dashed border-white/10 bg-white/[0.02] py-16">
          <p className="text-sm text-text-secondary">Loading tasks…</p>
        </div>
      ) : visible.length > 0 ? (
        <ul className="flex flex-col gap-2">
          {visible.map((task) => (
            <TaskRow
              key={task.id}
              task={task}
              me={me?.id}
              peopleById={peopleById}
              onStatus={(s) => dispatch(updateTask({ id: task.id, patch: { status: s } }))}
              onPriority={(p) => dispatch(updateTask({ id: task.id, patch: { priority: p } }))}
              onDelete={() => setPendingDelete(task)}
            />
          ))}
        </ul>
      ) : (
        <div className="grid place-items-center rounded-2xl border border-dashed border-white/10 bg-white/[0.02] py-16 text-center">
          <div>
            <ListChecks className="mx-auto mb-3 text-text-muted" size={28} />
            <p className="n-p2 text-text-primary">
              {tasks.length === 0 ? 'No tasks yet.' : 'Nothing matches these filters.'}
            </p>
            <p className="mt-1 text-sm text-text-secondary">
              {tasks.length === 0
                ? 'Create one — or they’ll arrive from Gmail, Jira, and check-ins as sources connect.'
                : 'Loosen the filters above.'}
            </p>
          </div>
        </div>
      )}

      {showCreate && (
        <CreateTaskModal
          me={me?.id}
          isStaff={isStaff}
          roster={roster}
          teams={teams.map((t) => ({ id: t.id, name: t.name }))}
          defaultTeamId={selectedTeam?.id}
          onClose={() => setShowCreate(false)}
          onSubmit={async (input) => {
            await dispatch(createTask(input)).unwrap();
            setShowCreate(false);
            toast.success('Task created');
          }}
        />
      )}

      {/* Delete confirmation */}
      {pendingDelete && (
        <ConfirmDialog
          title="Delete task"
          message={
            <>
              Delete <span className="text-sm font-medium text-text-primary">{pendingDelete.title}</span>?
              This can’t be undone.
            </>
          }
          confirmLabel="Delete task"
          busy={deleting}
          onClose={() => setPendingDelete(null)}
          onConfirm={async () => {
            setDeleting(true);
            try {
              await dispatch(deleteTask(pendingDelete.id)).unwrap();
              toast.success('Task deleted');
              setPendingDelete(null);
            } catch {
              /* surfaced via the error banner — leave the dialog open */
            } finally {
              setDeleting(false);
            }
          }}
        />
      )}
    </div>
  );
};

/* ------------------------------------------------------------- task row ---- */

const TaskRow: React.FC<{
  task: ApiTask;
  me?: string;
  peopleById: Record<string, TeamMember>;
  onStatus: (s: TaskStatus) => void;
  onPriority: (p: TaskPriority) => void;
  onDelete: () => void;
}> = ({ task, me, peopleById, onStatus, onPriority, onDelete }) => {
  const owner = peopleById[task.ownerId];
  const meta = STATUS_META[task.status];
  const isCreator = task.createdById === me;
  const selfAssigned = task.ownerId === task.createdById;
  // Mirror the server rule so the dropdown doesn't offer a move that will 403:
  // assignee (not creator) can't pick `done`.
  const canDone = isCreator || (selfAssigned && task.ownerId === me);
  const overdue =
    task.deadline && task.status !== 'done' && task.deadline.slice(0, 10) < new Date().toISOString().slice(0, 10);

  return (
    <li className="flex flex-wrap items-center gap-3 rounded-xl border border-white/[0.06] bg-white/[0.03] px-4 py-3">
      {/* Status dot + title block */}
      <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: meta.color }} />
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium text-text-primary">{task.title}</p>
        <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-text-muted">
          <span>{SOURCE_LABEL[task.source]}</span>
          <span>·</span>
          <span>{owner ? owner.name : 'Unknown'}</span>
          {task.deadline && (
            <>
              <span>·</span>
              <span className={overdue ? 'text-error' : undefined}>
                <Calendar size={11} className="mr-0.5 inline" />
                {task.deadline.slice(0, 10)}
              </span>
            </>
          )}
        </p>
      </div>

      {/* Priority */}
      <InlineSelect
        value={task.priority}
        color={PRIORITY_COLOR[task.priority]}
        options={TASK_PRIORITIES.map((p) => ({ value: p, label: p }))}
        onChange={(v) => onPriority(v as TaskPriority)}
        label={`Priority for ${task.title}`}
      />

      {/* Status */}
      <InlineSelect
        value={task.status}
        color={meta.color}
        options={TASK_STATUSES.filter((s) => s !== 'done' || canDone).map((s) => ({
          value: s,
          label: STATUS_META[s].label,
        }))}
        onChange={(v) => onStatus(v as TaskStatus)}
        label={`Status for ${task.title}`}
      />

      {isCreator && (
        <button
          type="button"
          onClick={onDelete}
          title="Delete task"
          className="grid h-8 w-8 place-items-center rounded-lg text-text-muted transition-colors hover:bg-error-bg hover:text-error"
        >
          <Trash2 size={14} />
        </button>
      )}
    </li>
  );
};

/* ------------------------------------------------------------- controls ---- */

const InlineSelect: React.FC<{
  value: string;
  color: string;
  options: { value: string; label: string }[];
  onChange: (v: string) => void;
  label: string;
}> = ({ value, color, options, onChange, label }) => (
  <Select
    value={value}
    onChange={onChange}
    options={options}
    ariaLabel={label}
    triggerClassName="rounded-full border py-1.5 pl-3 pr-7 text-xs font-medium"
    triggerStyle={{ backgroundColor: `${color}1f`, borderColor: `${color}33`, color }}
    accentStyle={{ color }}
  />
);

const FilterSelect: React.FC<{
  value: string;
  onChange: (v: string) => void;
  options: { value: string; label: string }[];
}> = ({ value, onChange, options }) => <Select value={value} onChange={onChange} options={options} />;

/* --------------------------------------------------------- create modal ---- */

const CreateTaskModal: React.FC<{
  me?: string;
  isStaff: boolean;
  roster: TeamMember[];
  teams: { id: string; name: string }[];
  defaultTeamId?: string;
  onClose: () => void;
  onSubmit: (input: {
    title: string;
    notes?: string;
    ownerId?: string;
    teamId?: string;
    priority?: TaskPriority;
    deadline?: string;
  }) => Promise<void>;
}> = ({ me, isStaff, roster, teams, defaultTeamId, onClose, onSubmit }) => {
  const [title, setTitle] = useState('');
  const [notes, setNotes] = useState('');
  const [ownerId, setOwnerId] = useState(me ?? '');
  const [teamId, setTeamId] = useState(defaultTeamId ?? '');
  const [priority, setPriority] = useState<TaskPriority>('P3');
  const [deadline, setDeadline] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || busy) return;
    setBusy(true);
    try {
      await onSubmit({
        title: title.trim(),
        ...(notes.trim() ? { notes: notes.trim() } : {}),
        ...(ownerId && ownerId !== me ? { ownerId } : {}),
        ...(teamId ? { teamId } : {}),
        priority,
        ...(deadline ? { deadline } : {}),
      });
    } finally {
      setBusy(false);
    }
  };

  const field =
    'w-full rounded-xl border border-white/10 bg-white/5 px-4 py-3 text-sm text-text-primary placeholder-text-dim transition-all focus:border-primary-border focus:bg-white/[0.08] focus:outline-none';

  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center bg-black/60 p-4 backdrop-blur-sm"
      onClick={onClose}
      role="presentation"
    >
      <div
        className="flex max-h-[88vh] w-full max-w-md flex-col overflow-y-auto rounded-2xl border border-white/10 bg-card-elevated p-6 shadow-[0_24px_60px_rgba(0,0,0,0.55)]"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="New task"
      >
        <div className="mb-5 flex items-center justify-between">
          <h2 className="n-h4 text-text-primary">New task</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="grid h-8 w-8 place-items-center rounded-lg text-text-muted transition-colors hover:bg-white/5 hover:text-text-primary"
          >
            <X size={18} />
          </button>
        </div>

        <form onSubmit={submit} className="flex flex-col gap-4">
          <div>
            <label htmlFor="task-title" className="mb-2 block text-[11px] font-semibold uppercase tracking-[0.1em] text-text-muted">
              Title
            </label>
            <input
              id="task-title"
              autoFocus
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="What needs doing?"
              className={field}
            />
          </div>
          <div>
            <label htmlFor="task-notes" className="mb-2 block text-[11px] font-semibold uppercase tracking-[0.1em] text-text-muted">
              Notes <span className="text-text-muted">(optional)</span>
            </label>
            <textarea
              id="task-notes"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              rows={3}
              placeholder="Context, links, acceptance criteria…"
              className={`${field} resize-none`}
            />
          </div>

          {isStaff && (
            <div>
              <label className="mb-2 block text-[11px] font-semibold uppercase tracking-[0.1em] text-text-muted">
                Assignee
              </label>
              <Select
                value={ownerId}
                onChange={setOwnerId}
                ariaLabel="Assignee"
                triggerClassName={field}
                options={[...roster]
                  .sort((a, b) => a.name.localeCompare(b.name))
                  .map((m) => ({ value: m.id, label: `${m.name}${m.id === me ? ' (me)' : ''}` }))}
              />
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-2 block text-[11px] font-semibold uppercase tracking-[0.1em] text-text-muted">
                Team <span className="text-text-muted">(optional)</span>
              </label>
              <Select
                value={teamId}
                onChange={setTeamId}
                ariaLabel="Team"
                triggerClassName={field}
                options={[{ value: '', label: 'No team' }, ...teams.map((t) => ({ value: t.id, label: t.name }))]}
              />
            </div>
            <div>
              <label className="mb-2 block text-[11px] font-semibold uppercase tracking-[0.1em] text-text-muted">
                Priority
              </label>
              <Select
                value={priority}
                onChange={(v) => setPriority(v as TaskPriority)}
                ariaLabel="Priority"
                triggerClassName={field}
                options={TASK_PRIORITIES.map((p) => ({ value: p, label: p }))}
              />
            </div>
          </div>

          <div>
            <label htmlFor="task-deadline" className="mb-2 block text-[11px] font-semibold uppercase tracking-[0.1em] text-text-muted">
              Deadline <span className="text-text-muted">(optional)</span>
            </label>
            <input
              id="task-deadline"
              type="date"
              value={deadline}
              onChange={(e) => setDeadline(e.target.value)}
              className={field}
            />
          </div>

          <div className="mt-1 flex justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="inline-flex h-10 items-center justify-center rounded-xl border border-white/10 bg-white/5 px-4 text-sm font-semibold text-text-primary transition-colors hover:bg-white/10"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={!title.trim() || busy}
              className="inline-flex h-10 items-center justify-center rounded-xl bg-primary px-4 text-sm font-semibold text-[var(--on-accent)] transition-[filter] hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-60"
            >
              Create task
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

export default Tasks;
