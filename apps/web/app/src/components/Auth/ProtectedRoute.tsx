import React from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { useAppSelector } from '@store/store';
import {
  selectIsAuthenticated,
  selectIsAdmin,
  selectCurrentUser,
  selectOnboardingDismissed,
} from '@store/slices/userSlice';
import { makeSelectIsManagerAnywhere, selectTeamsStatus } from '@store/slices/teamsSlice';
import PageLoader from '@components/Feedback/PageLoader';

interface ProtectedRouteProps {
  children: React.ReactNode;
  /** Gate to admins only — non-admins are bounced to their own home. */
  requireAdmin?: boolean;
  /** Gate to staff: platform admins OR managers of at least one team. */
  requireStaff?: boolean;
}

/**
 * Route guard mirroring connect's ProtectedRoute. Role was determined at login,
 * so this only reads it from the store (no async auth check needed in V1).
 *
 * Also owns the onboarding gate: a signed-in user who hasn't completed the
 * wizard (`onboardingCompletedAt` unset) is routed to /onboarding first. A
 * TEAMLESS user can only "skip for now" (session-scoped dismissal) — so the
 * wizard re-appears at every fresh sign-in until they're on a team, at which
 * point completing it sets `onboardingCompletedAt` for good.
 */
export const ProtectedRoute: React.FC<ProtectedRouteProps> = ({
  children,
  requireAdmin = false,
  requireStaff = false,
}) => {
  const isAuthenticated = useAppSelector(selectIsAuthenticated);
  const isAdmin = useAppSelector(selectIsAdmin);
  const user = useAppSelector(selectCurrentUser);
  const dismissed = useAppSelector(selectOnboardingDismissed);
  const teamsStatus = useAppSelector(selectTeamsStatus);
  const isManager = useAppSelector(makeSelectIsManagerAnywhere(user?.id));
  const location = useLocation();

  if (!isAuthenticated) {
    return <Navigate to="/login" state={{ from: location }} replace />;
  }

  const onboarded = Boolean(user?.onboardingCompletedAt) || dismissed;
  const onOnboarding = location.pathname === '/onboarding';
  if (!onboarded && !onOnboarding) {
    return <Navigate to="/onboarding" replace />;
  }
  if (Boolean(user?.onboardingCompletedAt) && onOnboarding) {
    return <Navigate to="/" replace />;
  }

  if (requireAdmin && !isAdmin) {
    return <Navigate to="/me" replace />;
  }

  if (requireStaff && !isAdmin) {
    // Manager status comes from the teams store — hold rendering until teams
    // have loaded so a manager isn't bounced by a not-yet-fetched list.
    if (teamsStatus === 'idle' || teamsStatus === 'loading') {
      return <PageLoader />;
    }
    if (!isManager) {
      return <Navigate to="/me" replace />;
    }
  }

  // Note: member pages (My day / Inbox / Twin / Integrations) are open to
  // everyone signed in — admins and managers are team members too.
  return <>{children}</>;
};
