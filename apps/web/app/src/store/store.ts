import { configureStore } from '@reduxjs/toolkit';
import { useDispatch, useSelector, type TypedUseSelectorHook } from 'react-redux';
import { rootReducer } from './slices';
import { saveStoredUser, saveStoredToken } from '@services/authStorage';

export const store = configureStore({
  reducer: rootReducer,
  devTools: process.env.NODE_ENV !== 'production',
});

// Persist the session whenever it changes (login writes it, logout clears it).
let lastUser = store.getState().user.currentUser;
store.subscribe(() => {
  const { currentUser } = store.getState().user;
  if (currentUser !== lastUser) {
    lastUser = currentUser;
    saveStoredUser(currentUser);
    // On logout (currentUser → null) drop the JWT too, so a stale token can't
    // linger past sign-out. The token is written at login by the OTP flow.
    if (!currentUser) saveStoredToken(null);
  }
});

export type RootState = ReturnType<typeof store.getState>;
export type AppDispatch = typeof store.dispatch;

// Always use these typed hooks (never raw useDispatch/useSelector) — connect convention.
export const useAppDispatch: () => AppDispatch = useDispatch;
export const useAppSelector: TypedUseSelectorHook<RootState> = useSelector;
