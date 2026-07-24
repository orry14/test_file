import React from 'react';
import { NavLink } from 'react-router-dom';
import clsx from 'clsx';
import {
  Sun,
  LayoutDashboard,
  ListChecks,
  MessageSquare,
  BarChart3,
  Users,
  ShieldCheck,
  Radio,
  ChartColumnBig,
  KeyRound,
  type LucideIcon,
} from 'lucide-react';
import { useAppSelector } from '@store/store';
import { selectIsAdmin, selectCurrentUser } from '@store/slices/userSlice';
import { makeSelectIsManagerAnywhere, selectTeamsForUser } from '@store/slices/teamsSlice';

interface RailItem {
  icon: LucideIcon;
  label: string;
  to: string;
}

/** Left icon rail — only the pages we actually have. */
export const Sidebar: React.FC = () => {
  const isAdmin = useAppSelector(selectIsAdmin);
  const me = useAppSelector(selectCurrentUser);
  // Per-team manager (any team) — unlocks the staff pages for non-admins.
  const isManager = useAppSelector(makeSelectIsManagerAnywhere(me?.id));
  // On any team at all — team analytics is a browse-your-teams page now
  // (plain members see their own card per assigned team).
  const hasAnyTeam = useAppSelector(selectTeamsForUser(me?.id)).length > 0;

  // Everyone gets the personal pages (admins and managers are team members
  // too). Staff pages stack on top: managers get Overview/Roles/Connect for
  // their teams; admins additionally get Teams (create/delete is admin-only).
  const items: RailItem[] = [
    { icon: Sun, label: 'My day', to: '/me' },
    // Work = Inbox + Tasks as tabs — two stages of one pipeline, one destination.
    { icon: ListChecks, label: 'Work', to: '/work' },
    { icon: MessageSquare, label: 'Twin', to: '/twin' },
    ...(isAdmin || isManager
      ? [
          { icon: BarChart3, label: 'Analytics', to: '/analytics' },
          { icon: LayoutDashboard, label: 'Overview', to: '/overview' },
          // Ropeteam absorbed Digest — check-ins summarized (Digest tab, admins
          // only) and raw (Feed tab). Same subject, two levels of processing.
          { icon: Radio, label: 'Ropeteam', to: '/ropeteam' },
        ]
      : []),
    // Team analytics is broader than the staff pages: anyone on a team can
    // browse their assigned teams (managers see members' analytics in teams
    // they manage; plain members see their own card — server-scoped).
    ...(isAdmin || isManager || hasAnyTeam
      ? [{ icon: ChartColumnBig, label: 'Team analytics', to: '/team-analytics' }]
      : []),
    ...(isAdmin
      ? [
          { icon: Users, label: 'Teams', to: '/teams' },
          // Digest merged into Ropeteam (admin-only tab there); Enroll is new
          // from develop and keeps its own slot — it's a distinct job, not a
          // second view of something already in the rail.
          { icon: KeyRound, label: 'Enroll', to: '/device-enrollment' },
        ]
      : []),
    // Roles absorbed Connect — connected sources are chips on each person's row.
    ...(isAdmin || isManager ? [{ icon: ShieldCheck, label: 'Roles', to: '/roles' }] : []),
  ];

  // TEMPORARY (demo): show only these two in the rail. The rest are built and
  // routed — just hidden from the menu for now. To restore the full menu, set
  // RAIL_WHITELIST to null (or delete this block and the filter below).
  // Roles + Teams are shown: that's where platform-admin and per-team manager
  // roles are assigned — which now also gate the desktop app's manager view.
  const RAIL_WHITELIST: string[] | null = ['/overview', '/team-analytics', '/roles', '/teams'];
  const shownItems = RAIL_WHITELIST
    ? items.filter((i) => RAIL_WHITELIST.includes(i.to))
    : items;

  return (
    <>
      {/* Desktop/tablet rail — fixed left column. Hidden below `sm`, where the
          bottom tab bar (below) takes over: a 76px fixed rail eats too much
          of a ~375px phone width and there's no room for a text label next
          to the icon, so it gets its own mobile-native layout instead. */}
      <aside className="fixed inset-y-0 left-0 z-40 hidden w-[76px] flex-col items-center border-r border-white/[0.06] bg-black/40 py-4 backdrop-blur-xl sm:flex">
        {/* Brand mark — Napster pink glow mark. Outside the scroll area, so it
            stays put while the nav scrolls under it. */}
        <img src="/napster-n-mark.svg" alt="Napster" className="mb-5 h-12 w-12 shrink-0" />

        {/* Nav — scrolls once the item list outgrows the viewport (min-h-0 lets a
            flex child actually shrink/scroll instead of just overflowing). Without
            this the aside is `inset-y-0` with no overflow, so the last items are
            CLIPPED on a short screen: unreachable, with no scrollbar to hint at
            them. `scrollbar-hide` keeps the bar itself out of the 76px rail. */}
        <nav className="scrollbar-hide flex min-h-0 w-full flex-1 flex-col items-center gap-4 overflow-y-auto overscroll-contain">
          {shownItems.map((item) => {
            const Icon = item.icon;
            return (
              <NavLink key={item.label} to={item.to} title={item.label} className="w-full">
                {({ isActive }) => (
                  <div className="flex flex-col items-center gap-1.5">
                    <div
                      className={clsx(
                        'grid h-11 w-11 place-items-center rounded-2xl transition-colors',
                        isActive
                          ? 'bg-primary-bg text-primary-light'
                          : 'text-text-muted hover:bg-white/5 hover:text-text-primary',
                      )}
                    >
                      <Icon size={19} />
                    </div>
                    <span
                      className={clsx(
                        'text-[9px] font-semibold uppercase tracking-wide transition-colors',
                        isActive ? 'text-primary-light' : 'text-text-muted',
                      )}
                    >
                      {item.label}
                    </span>
                  </div>
                )}
              </NavLink>
            );
          })}
        </nav>
      </aside>

      {/* Mobile bottom tab bar — same `shownItems`/routes as the rail, just a
          fixed-bottom row instead of a fixed-left column. Horizontally
          scrollable so it degrades gracefully if the whitelist above ever
          grows past what fits on a narrow phone, rather than clipping tabs. */}
      <nav
        className="scrollbar-hide fixed inset-x-0 bottom-0 z-40 flex items-stretch gap-1 overflow-x-auto border-t border-white/[0.06] bg-black/70 px-2 backdrop-blur-xl sm:hidden"
        style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}
      >
        {shownItems.map((item) => {
          const Icon = item.icon;
          return (
            <NavLink
              key={item.label}
              to={item.to}
              title={item.label}
              className="flex min-w-[64px] flex-1 flex-col items-center justify-center gap-1 py-2"
            >
              {({ isActive }) => (
                <>
                  <div
                    className={clsx(
                      'grid h-9 w-9 place-items-center rounded-xl transition-colors',
                      isActive
                        ? 'bg-primary-bg text-primary-light'
                        : 'text-text-muted hover:text-text-primary',
                    )}
                  >
                    <Icon size={18} />
                  </div>
                  <span
                    className={clsx(
                      'text-[9px] font-semibold uppercase tracking-wide transition-colors',
                      isActive ? 'text-primary-light' : 'text-text-muted',
                    )}
                  >
                    {item.label}
                  </span>
                </>
              )}
            </NavLink>
          );
        })}
      </nav>
    </>
  );
};
