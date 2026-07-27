import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
// import { NavLink } from 'react-router-dom'; // only used by the commented-out Settings gear below
import { LogOut } from 'lucide-react';
// import { Settings } from 'lucide-react'; // only used by the commented-out Settings gear below
// import clsx from 'clsx'; // only used by the commented-out Settings gear below
import { useAppDispatch } from '@store/store';
import { resetUser } from '@store/slices/userSlice';
import { ThemeToggle } from './ThemeToggle';
import { NotificationBell } from './NotificationBell';
import { OrgSwitcher } from '@components/OrgSwitcher';
import ConfirmDialog from '@components/Feedback/ConfirmDialog';

/** Live HH:MM + "Wed 01 Jul · 2026" clock. Minute-level display, so a 30s
 *  tick is plenty — at most half a minute of lag, at a fraction of the wakeups. */
const useClock = () => {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(id);
  }, []);
  const time = now.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  const date = now.toLocaleDateString('en-GB', { weekday: 'short', day: '2-digit', month: 'short' });
  return { time, date: `${date} · ${now.getFullYear()}` };
};

export const TopBar: React.FC = () => {
  const dispatch = useAppDispatch();
  const navigate = useNavigate();
  const { time, date } = useClock();
  // Sign-out arms a confirm dialog first — a stray click can't drop your session.
  const [confirmSignOut, setConfirmSignOut] = useState(false);

  const signOut = () => {
    setConfirmSignOut(false);
    dispatch(resetUser());
    navigate('/login', { replace: true });
  };

  return (
    <header className="topbar-surface sticky top-0 z-30">
      <div className="relative z-10 flex h-16 items-center justify-between gap-2 px-3 sm:gap-4 sm:px-6">
        {/* Brand + org scope */}
        <div className="flex min-w-0 items-center gap-2 sm:gap-3.5">
          <span className="shrink-0 text-[16px] font-semibold tracking-[-0.02em] text-text-primary">
            ropeteam<span className="text-primary">.</span>
          </span>
          <OrgSwitcher />
        </div>

        {/* Clock + sign out */}
        <div className="flex shrink-0 items-center gap-1.5 sm:gap-4">
          {/* Date drops off first on a narrow phone — the time alone is
              enough context and buys back room for the icon buttons, which
              are the actionable bits. */}
          <div className="hidden text-right min-[420px]:block">
            <div className="text-[15px] font-semibold leading-tight text-text-primary">{time}</div>
            <div className="text-[11px] leading-tight text-text-muted">{date}</div>
          </div>
          <NotificationBell />
          <ThemeToggle />
          {/* Settings gear removed (not deleted) along with its route — it
              only ever led to the Gmail/Jira/Bitbucket connect page, which
              isn't in use. Restore alongside Router.tsx's commented-out
              /settings route if needed:
          <NavLink
            to="/settings"
            aria-label="Settings"
            title="Settings"
            className={({ isActive }) =>
              clsx(
                'grid h-9 w-9 shrink-0 place-items-center rounded-full border transition-colors',
                isActive
                  ? 'border-primary-border bg-primary-bg text-primary-light'
                  : 'border-white/10 bg-white/5 text-text-secondary hover:bg-white/10 hover:text-text-primary',
              )
            }
          >
            <Settings size={16} />
          </NavLink>
          */}
          <button
            type="button"
            onClick={() => setConfirmSignOut(true)}
            aria-label="Sign out"
            title="Sign out"
            className="grid h-9 w-9 shrink-0 place-items-center rounded-full border border-white/10 bg-white/5 text-text-secondary transition-colors hover:bg-white/10 hover:text-text-primary"
          >
            <LogOut size={16} />
          </button>
        </div>
      </div>

      {confirmSignOut && (
        <ConfirmDialog
          title="Sign out?"
          message="You'll be returned to the login screen and need to sign in again to continue."
          confirmLabel="Sign out"
          confirmIcon={LogOut}
          onConfirm={signOut}
          onClose={() => setConfirmSignOut(false)}
        />
      )}
    </header>
  );
};
