import React, { useEffect, useState } from 'react';
import { NavLink } from 'react-router-dom';
import clsx from 'clsx';
import {
  Activity,
  Mountain,
  LayoutDashboard,
  MessageSquare,
  BarChart3,
  Users,
  ShieldCheck,
  Radio,
  Rss,
  FolderGit2,
  ChartColumnBig,
  KeyRound,
  Building2,
  type LucideIcon,
} from 'lucide-react';
import { useAppSelector } from '@store/store';
import { useTheme } from '@hooks/useTheme';
import { selectIsAdmin, selectCurrentUser } from '@store/slices/userSlice';
import { makeSelectIsManagerAnywhere, selectTeamsForUser } from '@store/slices/teamsSlice';
import { platformApi } from '@services/api';

interface RailItem {
  icon: LucideIcon;
  label: string;
  to: string;
}

/**
 * The nav shows a deliberate subset of the routed pages — the rest (Twin,
 * My day, Work, Analytics, Ropeteam, Enroll, …) stay fully reachable by URL
 * but off the rail and the mobile tab bar until they're ready. This one list
 * drives both bars: to re-show a page, add its route here — one line.
 */
const VISIBLE_ROUTES = [
  '/overview',
  '/team-analytics',
  '/feed',
  '/my-feed',
  '/climb',
  '/teams',
  '/roles',
  '/chat',
  '/projects',
  '/platform',
];

/** Left icon rail — only the pages we actually have. */
export const Sidebar: React.FC = () => {
  const isAdmin = useAppSelector(selectIsAdmin);
  // The mark carries its own background, so it has to follow the theme.
  const theme = useTheme();
  const me = useAppSelector(selectCurrentUser);
  // Per-team manager (any team) — unlocks the staff pages for non-admins.
  const isManager = useAppSelector(makeSelectIsManagerAnywhere(me?.id));
  // On any team at all — team analytics is a browse-your-teams page now
  // (plain members see their own card per assigned team).
  const hasAnyTeam = useAppSelector(selectTeamsForUser(me?.id)).length > 0;
  // Platform operator — us, not a customer. Asked of the API rather than read
  // off the user record, because the allowlist is env-only by design and no
  // token claim carries it.
  const [isOperator, setIsOperator] = useState(false);
  useEffect(() => {
    void platformApi
      .me()
      .then((r) => setIsOperator(r.operator))
      .catch(() => setIsOperator(false));
  }, []);

  // Everyone gets the personal pages (admins and managers are team members
  // too). Staff pages stack on top: managers get Overview/Roles/Connect for
  // their teams; admins additionally get Teams (create/delete is admin-only).
  const items: RailItem[] = [
    // My day / Work / Twin are parked, not deleted: the destinations exist but
    // nothing behind them is finished, and VISIBLE_ROUTES already hid them —
    // which is what floated Chat to the head of the rail. Restore alongside
    // real functionality.
    // { icon: Sun, label: 'My day', to: '/me' },        // re-add the Sun import
    // { icon: ListChecks, label: 'Work', to: '/work' },  // re-add the ListChecks import
    // { icon: MessageSquare, label: 'Twin', to: '/twin' },
    ...(isAdmin || isManager
      ? [
          { icon: BarChart3, label: 'Analytics', to: '/analytics' },
          { icon: LayoutDashboard, label: 'Overview', to: '/overview' },
          { icon: ChartColumnBig, label: 'Team analytics', to: '/team-analytics' },
          // Sits next to Overview because it came out of it — the activity
          // stream, now a destination you check rather than scroll past.
          { icon: Activity, label: 'Feed', to: '/feed' },
          // The org as a wall of team ropes — Overview's data, spatial.
          { icon: Mountain, label: 'The Climb', to: '/climb' },
          // Ropeteam absorbed Digest — check-ins summarized (Digest tab, admins
          // only) and raw (Feed tab). Same subject, two levels of processing.
          { icon: Radio, label: 'Ropeteam', to: '/ropeteam' },
        ]
      : []),
    // Your own sessions as a stream — everyone's, the synced counterpart of the
    // desktop app's My feed tab.
    { icon: Rss, label: 'My feed', to: '/my-feed' },
    // Chat is everyone's — channels, DMs and the sessions teammates have shared.
    // Placed here, not at the top: the three personal pages above it are not in
    // VISIBLE_ROUTES, so a higher slot floated Chat to the head of the rail.
    // Same icon and neighbours as the desktop rail, so the two read alike.
    { icon: MessageSquare, label: 'Chat', to: '/chat' },
    // Projects — your own project→org routing. Everyone routes their own, so it
    // sits with the personal pages, not the staff block.
    { icon: FolderGit2, label: 'Projects', to: '/projects' },
    // Team analytics is broader than the staff pages: anyone on a team can
    // browse their assigned teams (managers see members' analytics in teams
    // they manage; plain members see their own card — server-scoped).
    // Team analytics moved up beside Overview for staff; members without the
    // staff block still get it here.
    ...(!(isAdmin || isManager) && hasAnyTeam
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
    ...(isOperator ? [{ icon: Building2, label: 'Platform', to: '/platform' }] : []),
  ];

  // Role gating above decides who COULD see a page; VISIBLE_ROUTES decides
  // which pages are shown at all right now.
  const visibleItems = items.filter((item) => VISIBLE_ROUTES.includes(item.to));

  return (
    <>
      {/* Desktop/tablet rail — fixed left column. Hidden below `sm`, where the
          bottom tab bar (below) takes over: a 76px fixed rail eats too much
          of a ~375px phone width and there's no room for a text label next
          to the icon, so it gets its own mobile-native layout instead. */}
      <aside className="fixed inset-y-0 left-0 z-40 hidden w-[76px] flex-col items-center border-r border-white/[0.06] bg-black/40 py-4 backdrop-blur-xl sm:flex">
        {/* Brand mark — the Ropeteam app icon. Outside the scroll area, so it
            stays put while the nav scrolls under it. */}
        <img
          src={theme === 'light' ? '/appicon-light.png' : '/appicon.png'}
          alt="Ropeteam"
          className="mb-[18px] h-[38px] w-[38px] shrink-0 rounded-[10px]"
        />

        {/* Nav — scrolls once the item list outgrows the viewport (min-h-0 lets a
            flex child actually shrink/scroll instead of just overflowing). Without
            this the aside is `inset-y-0` with no overflow, so the last items are
            CLIPPED on a short screen: unreachable, with no scrollbar to hint at
            them. `scrollbar-hide` keeps the bar itself out of the 76px rail. */}
        <nav className="scrollbar-hide flex min-h-0 w-full flex-1 flex-col items-center gap-3.5 overflow-y-auto overscroll-contain">
          {visibleItems.map((item) => {
            const Icon = item.icon;
            return (
              <NavLink key={item.label} to={item.to} title={item.label} className="w-full">
                {({ isActive }) => (
                  <div className="flex flex-col items-center gap-1.5">
                    <div
                      className={clsx(
                        'grid h-11 w-11 place-items-center rounded-[10px] transition-colors',
                        isActive
                          ? 'bg-primary-bg text-primary'
                          : 'text-text-muted hover:bg-white/5 hover:text-text-primary',
                      )}
                    >
                      <Icon size={19} />
                    </div>
                    <span
                      className={clsx(
                        'line-clamp-2 max-w-[72px] text-center text-[10px] font-semibold uppercase leading-tight tracking-wide transition-colors',
                        isActive ? 'text-primary' : 'text-text-muted',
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

      {/* Mobile bottom tab bar — same `items`/routes as the rail, just a
          fixed-bottom row instead of a fixed-left column. Horizontally
          scrollable so it degrades gracefully if the item list ever grows
          past what fits on a narrow phone, rather than clipping tabs. */}
      <nav
        className="scrollbar-hide fixed inset-x-0 bottom-0 z-40 flex items-stretch gap-1 overflow-x-auto border-t border-white/[0.06] bg-black/70 px-2 backdrop-blur-xl sm:hidden"
        style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}
      >
        {visibleItems.map((item) => {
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
                      'grid h-9 w-9 place-items-center rounded-[10px] transition-colors',
                      isActive
                        ? 'bg-primary-bg text-primary'
                        : 'text-text-muted hover:text-text-primary',
                    )}
                  >
                    <Icon size={18} />
                  </div>
                  <span
                    className={clsx(
                      'text-[9px] font-semibold uppercase tracking-wide transition-colors',
                      isActive ? 'text-primary' : 'text-text-muted',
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
