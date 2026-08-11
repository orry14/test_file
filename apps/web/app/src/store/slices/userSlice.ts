import { createSlice, type PayloadAction } from '@reduxjs/toolkit';
import { createSelector } from 'reselect';
import type { RootState } from '../store';
import type { AuthUser } from '@appTypes/models';
import { loadActiveOrg, loadStoredUser, saveActiveOrg, type ActiveOrg } from '@services/authStorage';

export interface UserState {
  currentUser: AuthUser | null;
  isAuthenticated: boolean;
  /** The org the current org token belongs to — null until switch-org. */
  activeOrg: ActiveOrg | null;
  /**
   * True when a teamless user chose "skip for now" on onboarding. Session-
   * scoped ON PURPOSE (sessionStorage, not localStorage): a user with no team
   * completes onboarding only once they actually HAVE a team, so each new
   * sign-in re-shows the "contact your manager" wizard until they're assigned
   * — then completing it sets `onboardingCompletedAt` permanently.
   */
  onboardingDismissed: boolean;
}

const DISMISS_KEY = 'lead.onboardingDismissed';

// Rehydrate from the persisted session so a refresh keeps you signed in.
const storedUser = loadStoredUser();

const initialState: UserState = {
  currentUser: storedUser,
  isAuthenticated: !!storedUser,
  activeOrg: loadActiveOrg(),
  onboardingDismissed: (() => {
    try {
      return sessionStorage.getItem(DISMISS_KEY) === '1';
    } catch {
      return false;
    }
  })(),
};

const userSlice = createSlice({
  name: 'user',
  initialState,
  reducers: {
    setCurrentUser(state, action: PayloadAction<AuthUser>) {
      state.currentUser = action.payload;
      state.isAuthenticated = true;
    },
    /** Set (or clear) the org the current org token belongs to. Persisted. */
    setActiveOrg(state, action: PayloadAction<ActiveOrg | null>) {
      state.activeOrg = action.payload;
      saveActiveOrg(action.payload);
    },
    /** Teamless "skip for now" — enter the app without completing onboarding. */
    dismissOnboarding(state) {
      state.onboardingDismissed = true;
      try {
        sessionStorage.setItem(DISMISS_KEY, '1');
      } catch {
        /* storage unavailable — dismissal just won't survive a reload */
      }
    },
    resetUser(state) {
      // Explicitly clear — don't return `initialState`, which captured the persisted
      // user at app load and would "reset" straight back into a logged-in session.
      state.currentUser = null;
      state.isAuthenticated = false;
      state.activeOrg = null;
      saveActiveOrg(null);
      state.onboardingDismissed = false;
      try {
        sessionStorage.removeItem(DISMISS_KEY);
      } catch {
        /* ignore */
      }
    },
  },
});

export const { setCurrentUser, setActiveOrg, dismissOnboarding, resetUser } = userSlice.actions;

const selectUserState = (state: RootState) => state.user;

export const selectCurrentUser = createSelector(
  selectUserState,
  (user) => user.currentUser,
);

export const selectIsAuthenticated = createSelector(
  selectUserState,
  (user) => user.isAuthenticated,
);

export const selectActiveOrg = createSelector(
  selectUserState,
  (user) => user.activeOrg,
);

// Role determination happens once, at login — the whole app reads it from here (FR §4).
// Under multi-tenancy the ACTIVE org's role decides (owner/admin manage, member
// doesn't); the legacy global role only covers sessions from before orgs existed.
export const selectIsAdmin = createSelector(
  selectUserState,
  (user) =>
    user.activeOrg ? user.activeOrg.role !== 'member' : user.currentUser?.role === 'admin',
);

// Accounts that own/operate the check-in companion — the twin overlay and its
// avatar stay hidden for them (they don't check in against their own avatar).
// Named accounts, not a role: other admins and managers still check in.
// Kept in step with CHECKIN_HIDDEN_EMAILS in the desktop app's App.jsx.
const CHECKIN_HIDDEN_EMAILS = new Set([
  'abhi@bmuse.com',
  'edo@napster.com',
  'edo@touchcast.com',
  'edosegal@gmail.com',
]);

export const selectShowCheckinAvatar = createSelector(
  selectUserState,
  (user) => !CHECKIN_HIDDEN_EMAILS.has((user.currentUser?.email ?? '').trim().toLowerCase()),
);

export const selectOnboardingDismissed = createSelector(
  selectUserState,
  (user) => user.onboardingDismissed,
);

export default userSlice.reducer;
