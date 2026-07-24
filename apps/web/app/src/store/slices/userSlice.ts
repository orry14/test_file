import { createSlice, type PayloadAction } from '@reduxjs/toolkit';
import { createSelector } from 'reselect';
import type { RootState } from '../store';
import type { AuthUser } from '@appTypes/models';
import { loadStoredUser } from '@services/authStorage';

export interface UserState {
  currentUser: AuthUser | null;
  isAuthenticated: boolean;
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
      state.onboardingDismissed = false;
      try {
        sessionStorage.removeItem(DISMISS_KEY);
      } catch {
        /* ignore */
      }
    },
  },
});

export const { setCurrentUser, dismissOnboarding, resetUser } = userSlice.actions;

const selectUserState = (state: RootState) => state.user;

export const selectCurrentUser = createSelector(
  selectUserState,
  (user) => user.currentUser,
);

export const selectIsAuthenticated = createSelector(
  selectUserState,
  (user) => user.isAuthenticated,
);

// Role determination happens once, at login — the whole app reads it from here (FR §4).
export const selectIsAdmin = createSelector(
  selectCurrentUser,
  (user) => user?.role === 'admin',
);

export const selectOnboardingDismissed = createSelector(
  selectUserState,
  (user) => user.onboardingDismissed,
);

export default userSlice.reducer;
