import React, { useEffect, useState } from 'react';
import { useAppDispatch } from '@store/store';
import { setCurrentUser, resetUser } from '@store/slices/userSlice';
import { setDataMode } from '@store/slices/appMetaSlice';
import { hydrateDemoSeed } from '@store/slices/joinRequestsSlice';
import { clearStoredAuth, loadOrgToken, saveStoredUser } from '@services/authStorage';
import { usersApi, metaApi, toAuthUser, ApiError } from '@services/api';
import PageLoader from '@components/Feedback/PageLoader';

/**
 * Revalidates the persisted session against `GET /api/me` on app boot, before
 * anything reads role off the store. The session is rehydrated from
 * localStorage synchronously (see userSlice), but that snapshot is whatever
 * the server said at *login* time — it never reflects a role change (e.g. an
 * email added to `bootstrapAdminEmails` after the account already existed)
 * until something re-fetches it. Without this, a promoted admin stays stuck
 * on the member view until they think to clear storage.
 */
export const AuthGate: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const dispatch = useAppDispatch();
  const [ready, setReady] = useState(() => !loadOrgToken());

  // Detect demo vs real once on boot (public endpoint, no token needed) and
  // load demo-only scaffolding when the backend is in demo mode. Real mode is
  // the safe default: any failure leaves dataMode 'unknown' → nothing seeded.
  useEffect(() => {
    metaApi
      .get()
      .then((meta) => {
        dispatch(setDataMode(meta.dataMode));
        if (meta.dataMode === 'demo') dispatch(hydrateDemoSeed());
      })
      .catch(() => {
        /* meta unavailable — stay in real (clean) mode */
      });
  }, [dispatch]);

  useEffect(() => {
    // Only an ORG-token session can be revalidated: /api/me is a product
    // endpoint the identity token can't reach. An identity-only session
    // (mid org-signup/picker) just passes through untouched.
    if (!loadOrgToken()) return;

    usersApi
      .me()
      .then((apiUser) => {
        const user = toAuthUser(apiUser);
        saveStoredUser(user);
        dispatch(setCurrentUser(user));
      })
      .catch((err) => {
        // A 401 under an org token means it was revoked (role change/removal)
        // — the session is dead, sign out. Any other failure (network blip,
        // API down) keeps the cached session rather than kicking the user
        // out over a transient error.
        if (err instanceof ApiError && err.status === 401) {
          clearStoredAuth();
          dispatch(resetUser());
        }
      })
      .finally(() => setReady(true));
  }, [dispatch]);

  if (!ready) return <PageLoader />;
  return <>{children}</>;
};

export default AuthGate;
