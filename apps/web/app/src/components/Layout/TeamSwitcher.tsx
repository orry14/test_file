import React, { useEffect, useRef, useState } from 'react';
import clsx from 'clsx';
import { Check, ChevronDown, Users } from 'lucide-react';
import { useAppDispatch, useAppSelector } from '@store/store';
import {
  fetchTeams,
  selectSelectedTeam,
  selectTeams,
  selectTeamsStatus,
  setSelectedTeam,
} from '@store/slices/teamsSlice';

/**
 * Global team scope switcher (TopBar). Lists the teams visible to the caller —
 * all teams for admins, own teams for members — and writes the selection to
 * the teams slice, which every team-scoped page reads. Selection persists in
 * localStorage across reloads.
 */
export const TeamSwitcher: React.FC = () => {
  const dispatch = useAppDispatch();
  const teams = useAppSelector(selectTeams);
  const selected = useAppSelector(selectSelectedTeam);
  const status = useAppSelector(selectTeamsStatus);
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  // Hydrate once per app load (the layout mounts once per session).
  useEffect(() => {
    if (status === 'idle') dispatch(fetchTeams());
  }, [dispatch, status]);

  // Close on outside click.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  // Nothing to switch between — a memberless user sees the onboarding message
  // instead, and a single-team member has no choice to make. Still show the
  // single team as a static scope chip so the context is visible.
  if (teams.length === 0) return null;

  const single = teams.length === 1;

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        onClick={() => !single && setOpen((o) => !o)}
        aria-haspopup="listbox"
        aria-expanded={open}
        title={single ? `Team: ${selected?.name ?? teams[0].name}` : 'Switch team'}
        className={clsx(
          'flex h-9 items-center gap-2 rounded-full border border-white/10 bg-white/5 px-3.5 text-text-secondary transition-colors',
          !single && 'hover:bg-white/10 hover:text-text-primary',
        )}
      >
        <Users size={15} />
        <span className="max-w-[140px] truncate n-p3-medium text-text-primary">
          {selected?.name ?? teams[0].name}
        </span>
        {!single && (
          <ChevronDown size={14} className={clsx('transition-transform', open && 'rotate-180')} />
        )}
      </button>

      {open && (
        <div
          role="listbox"
          className="glass-dropdown absolute right-0 top-11 z-50 w-64 rounded-2xl p-2"
        >
          <p className="px-3 pb-1.5 pt-2 n-label-regular uppercase tracking-wide text-text-muted">
            Your teams
          </p>
          {teams.map((team) => {
            const isActive = team.id === selected?.id;
            return (
              <button
                key={team.id}
                type="button"
                role="option"
                aria-selected={isActive}
                onClick={() => {
                  dispatch(setSelectedTeam(team.id));
                  setOpen(false);
                }}
                className={clsx(
                  'flex w-full items-center justify-between rounded-xl px-3 py-2.5 text-left transition-colors',
                  isActive ? 'bg-primary-bg text-primary-light' : 'hover:bg-white/5',
                )}
              >
                <span className="flex min-w-0 flex-col">
                  <span
                    className={clsx(
                      'truncate n-p3-medium',
                      isActive ? 'text-primary-light' : 'text-text-primary',
                    )}
                  >
                    {team.name}
                  </span>
                  <span className="n-label-regular text-text-muted">
                    {team.memberIds.length} {team.memberIds.length === 1 ? 'member' : 'members'}
                  </span>
                </span>
                {isActive && <Check size={15} className="shrink-0" />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};
