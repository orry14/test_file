// Lightweight session persistence. localStorage-backed session that survives a
// refresh: the signed-in user profile plus the JWT access token issued by
// team-management-api's OTP flow (POST /api/auth/verify-otp).
import type { AuthUser } from '@appTypes/models';
import { nameFromEmail } from './api';

const USER_KEY = 'lead.currentUser';
const TOKEN_KEY = 'lead.accessToken';

export const loadStoredUser = (): AuthUser | null => {
  try {
    const raw = localStorage.getItem(USER_KEY);
    if (!raw) return null;
    const user = JSON.parse(raw) as AuthUser;
    // Sessions persisted before nameFromEmail existed have the raw email as
    // `name` — patch those up in place rather than waiting for a re-login.
    if (user.name.includes('@')) {
      user.name = nameFromEmail(user.email);
      saveStoredUser(user);
    }
    return user;
  } catch {
    return null;
  }
};

/** Pass a user to persist it, or null to clear the session (logout). */
export const saveStoredUser = (user: AuthUser | null): void => {
  try {
    if (user) localStorage.setItem(USER_KEY, JSON.stringify(user));
    else localStorage.removeItem(USER_KEY);
  } catch {
    /* storage unavailable — session just won't persist */
  }
};

export const loadStoredToken = (): string | null => {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
};

/** Pass a token to persist it, or null to clear it (logout). */
export const saveStoredToken = (token: string | null): void => {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    /* storage unavailable */
  }
};
