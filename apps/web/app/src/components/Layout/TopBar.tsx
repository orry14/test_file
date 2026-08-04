import React, { useEffect, useState } from 'react';
import { useNavigate, NavLink } from 'react-router-dom';
import { LogOut, Settings } from 'lucide-react';
import clsx from 'clsx';
import { useAppDispatch } from '@store/store';
import { orgsApi, type ApiOrgBranding } from '@services/api';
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
  // The org brands this bar; the left rail keeps the Ropeteam mark. Fetched on
  // its own because branding is a separate doc — a logo changes about once a
  // year, so the hot org read never carries an image.
  const [branding, setBranding] = useState<ApiOrgBranding | null>(null);
  useEffect(() => {
    void orgsApi.branding().then(setBranding).catch(() => setBranding(null));
  }, []);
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
            {branding?.logoDataUrl && (
              <img
                src={branding.logoDataUrl}
                alt=""
                className="mr-2 inline-block h-[18px] w-[18px] shrink-0 rounded-[5px] align-[-3px]"
              />
            )}
            {branding?.name || 'ropeteam'}
            {!branding?.name && <span className="text-primary">.</span>}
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
