import React, { Suspense, useEffect } from 'react';
import { Routes, Route, Navigate } from 'react-router-dom';
import { MainLayout } from '@components/Layout/MainLayout';
import { ProtectedRoute } from '@components/Auth/ProtectedRoute';
import PageLoader from '@components/Feedback/PageLoader';
import { useAppSelector, useAppDispatch } from '@store/store';
import { selectIsAdmin, selectCurrentUser } from '@store/slices/userSlice';
import { fetchTeams, selectTeamsStatus, makeSelectIsManagerAnywhere } from '@store/slices/teamsSlice';

// Lazy-loaded pages (connect convention).
const Login = React.lazy(() => import('@pages/Login'));
const CreateOrg = React.lazy(() => import('@pages/CreateOrg'));
const InviteAccept = React.lazy(() => import('@pages/InviteAccept'));
const Onboarding = React.lazy(() => import('@pages/Onboarding'));
const Overview = React.lazy(() => import('@pages/Overview'));
const TeamFeed = React.lazy(() => import('@pages/TeamFeed'));
const MyFeed = React.lazy(() => import('@pages/MyFeed'));
const Climb = React.lazy(() => import('@pages/Climb'));
const MyDay = React.lazy(() => import('@pages/MyDay'));
const Work = React.lazy(() => import('@pages/Work'));
const Chat = React.lazy(() => import('@pages/Chat'));
const Projects = React.lazy(() => import('@pages/Projects'));
const Twin = React.lazy(() => import('@pages/Twin'));
const Settings = React.lazy(() => import('@pages/Settings'));
const Analytics = React.lazy(() => import('@pages/Analytics'));
const MemberAnalytics = React.lazy(() => import('@pages/MemberAnalytics'));
const TeamAnalytics = React.lazy(() => import('@pages/TeamAnalytics'));
const Teams = React.lazy(() => import('@pages/Teams'));
const Roles = React.lazy(() => import('@pages/Roles'));
const Ropeteam = React.lazy(() => import('@pages/Ropeteam'));
const DeviceEnrollment = React.lazy(() => import('@pages/DeviceEnrollment'));
const Platform = React.lazy(() => import('@pages/Platform'));
const NotFound = React.lazy(() => import('@pages/NotFound'));

/**
 * Shared entry at "/": every role has a canonical named home, and "/" just redirects
 * to it. Mirrors connect's approach of a routing component at "/" rather than rendering
 * two different screens at the same path.
 */
const RoleRedirect: React.FC = () => {
  const dispatch = useAppDispatch();
  const isAdmin = useAppSelector(selectIsAdmin);
  const user = useAppSelector(selectCurrentUser);
  const isManager = useAppSelector(makeSelectIsManagerAnywhere(user?.id));
  const teamsStatus = useAppSelector(selectTeamsStatus);
  // Staff (admins + team managers) land on Overview like the desktop app; wait
  // for the teams list so a manager isn't sent to /me before their role loads.
  useEffect(() => {
    if (teamsStatus === 'idle') void dispatch(fetchTeams());
  }, [dispatch, teamsStatus]);
  if (!isAdmin && (teamsStatus === 'idle' || teamsStatus === 'loading')) {
    return <PageLoader />;
  }
  return <Navigate to={isAdmin || isManager ? '/overview' : '/me'} replace />;
};

export const AppRouter: React.FC = () => (
  <Suspense fallback={<PageLoader />}>
    <Routes>
      {/* Public auth entry — no app shell */}
      <Route path="/login" element={<Login />} />

      {/* Org creation — needs only the identity token from the OTP step, which
          ProtectedRoute knows nothing about, so the page guards itself. */}
      <Route path="/signup/org" element={<CreateOrg />} />

      {/* Invite landing — fully public; the emailed OTP is what proves the
          invitee owns the address. */}
      <Route path="/invite/:token" element={<InviteAccept />} />

      {/* First-sign-in wizard — session required, but no app shell (fullscreen) */}
      <Route
        path="/onboarding"
        element={
          <ProtectedRoute>
            <Onboarding />
          </ProtectedRoute>
        }
      />

      {/* Everything else requires a session */}
      <Route
        element={
          <ProtectedRoute>
            <MainLayout />
          </ProtectedRoute>
        }
      >
        {/* Role-based entry — redirects to the caller's canonical home */}
        <Route path="/" element={<RoleRedirect />} />
        {/* "Overview" — morning brief, team health, member grid; admins + team managers.
            ":userId?" is the hierarchy drill-down — /overview/:userId shows that person's
            subtree (bar graph + direct reports); omitted defaults to the viewer's own. */}
        <Route
          path="/overview/:userId?"
          element={
            <ProtectedRoute requireStaff>
              <Overview />
            </ProtectedRoute>
          }
        />
        {/* "Team feed" — the activity stream that used to sit inside Overview,
            promoted to its own destination: it's checked daily, not drilled into.
            Same audience as Overview (admins + team managers). */}
        <Route
          path="/feed"
          element={
            <ProtectedRoute requireStaff>
              <TeamFeed />
            </ProtectedRoute>
          }
        />
        {/* "The Climb" — the org as a wall of team ropes and member climbers
            wired by live activity; same data and audience as Overview */}
        <Route
          path="/climb"
          element={
            <ProtectedRoute requireStaff>
              <Climb />
            </ProtectedRoute>
          }
        />
        <Route path="/brain" element={<Navigate to="/climb" replace />} />
        {/* "Analytics" — the member roster as cards, filterable by team/role/status/blocked;
            same audience as Overview (admins + team managers) */}
        <Route
          path="/analytics"
          element={
            <ProtectedRoute requireStaff>
              <Analytics />
            </ProtectedRoute>
          }
        />
        {/* One member's analytics — what an Analytics card opens. Empty for now
            (just the name); the content is still to be built. */}
        <Route
          path="/analytics/:memberId"
          element={
            <ProtectedRoute requireStaff>
              <MemberAnalytics />
            </ProtectedRoute>
          }
        />
        {/* "Team analytics" — a card per app-connected member (the desktop app's
            manager Team view, in-dashboard). Admins + team managers; the snapshot
            endpoint scopes non-managers to their own card server-side. */}
        <Route
          path="/team-analytics"
          element={
            <ProtectedRoute requireStaff>
              <TeamAnalytics />
            </ProtectedRoute>
          }
        />
        {/* "Teams" — admin creates teams and assigns members, admin only */}
        <Route
          path="/teams"
          element={
            <ProtectedRoute requireAdmin>
              <Teams />
            </ProtectedRoute>
          }
        />
        {/* Digest merged into Ropeteam as its "Digest" tab (admin-only there —
            the API forbids the digest to non-admins). Redirect so old links land. */}
        <Route path="/digest" element={<Navigate to="/ropeteam/digest" replace />} />
        {/* "Roles" — per-team role management + team invites; admins + team managers
            (a manager only sees/manages their own teams — enforced server-side too) */}
        <Route
          path="/roles"
          element={
            <ProtectedRoute requireStaff>
              <Roles />
            </ProtectedRoute>
          }
        />
        {/* Connections merged into Roles — who connected what now shows as ticks on
            each person's row there. Kept as a redirect so old links still land. */}
        <Route path="/connections" element={<Navigate to="/roles" replace />} />
        {/* "Ropeteam" — the team's check-ins at two levels: the Digest (summarized,
            admin-only) and the raw snapshot feed. Admins + team managers; the page
            itself hides the Digest tab from non-admins, since the API forbids it. */}
        <Route
          path="/ropeteam/:tab?"
          element={
            <ProtectedRoute requireStaff>
              <Ropeteam />
            </ProtectedRoute>
          }
        />
        {/* "Device enrollment" — mint Ropeteam enrollment tokens for members who never log
            into this site themselves; admin only (matches the backend's admin-mint gate) */}
        <Route
          path="/device-enrollment"
          element={
            <ProtectedRoute requireAdmin>
              <DeviceEnrollment />
            </ProtectedRoute>
          }
        />
        {/* Personal pages — open to every signed-in role; admins/managers are members too */}
        <Route
          path="/me"
          element={
            <ProtectedRoute>
              <MyDay />
            </ProtectedRoute>
          }
        />
        {/* "My feed" — your own sessions as a stream, the synced counterpart of the
            desktop app's My feed. Personal, so open to everyone signed in. */}
        <Route
          path="/my-feed"
          element={
            <ProtectedRoute>
              <MyFeed />
            </ProtectedRoute>
          }
        />
        {/* "Work" — your own work in one place. Two tabs: Inbox (what the
            connected sources pulled in) and Tasks (what's being tracked). The
            tab is in the URL so it's linkable and survives a refresh. */}
        <Route
          path="/work/:tab?"
          element={
            <ProtectedRoute>
              <Work />
            </ProtectedRoute>
          }
        />
        {/* Chat — channels, DMs and shared session threads. Everyone, not staff-gated. */}
        <Route
          path="/chat/:threadKey?"
          element={
            <ProtectedRoute>
              <Chat />
            </ProtectedRoute>
          }
        />
        {/* "Projects" — your own project→org routing. Personal, so open to
            everyone signed in; the web twin of the desktop's Projects page. */}
        <Route
          path="/projects"
          element={
            <ProtectedRoute>
              <Projects />
            </ProtectedRoute>
          }
        />
        {/* Inbox and Tasks merged into Work — redirects so old links still land. */}
        <Route path="/inbox" element={<Navigate to="/work/inbox" replace />} />
        <Route path="/tasks" element={<Navigate to="/work/tasks" replace />} />
        {/* "Twin" — daily check-in / twin conversation */}
        <Route
          path="/twin"
          element={
            <ProtectedRoute>
              <Twin />
            </ProtectedRoute>
          }
        />
        {/* "Settings" — your own account surface: connect your work sources, and
            the Display section where cost is turned on. Reached from the gear in
            the top bar, not the nav rail. */}
        <Route
          path="/settings"
          element={
            <ProtectedRoute>
              <Settings />
            </ProtectedRoute>
          }
        />
        <Route path="/integrations" element={<Navigate to="/settings" replace />} />
        {/* "Platform" — seat limits across every org. Operator-only, and the
            API is what enforces it: these routes 404 for anyone not on
            AUTH_PLATFORM_OPERATOR_EMAILS, so the page needs no role guard of
            its own beyond being signed in. */}
        <Route
          path="/platform"
          element={
            <ProtectedRoute>
              <Platform />
            </ProtectedRoute>
          }
        />
        <Route path="*" element={<NotFound />} />
      </Route>
    </Routes>
  </Suspense>
);
