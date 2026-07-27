// Lightweight session persistence. localStorage-backed session that survives a
// refresh: the signed-in user profile plus the two JWTs of the two-stage auth
// flow — the IDENTITY token from POST /api/auth/verify-otp (org picking /
// creation only) and the ORG token from POST /api/auth/switch-org (every
// product call). The active org rides along so the UI knows which tenant the
// org token belongs to.
import type { AuthUser } from '@appTypes/models';
import type { ApiOrgRole } from './api';
import { nameFromEmail } from './api';

const USER_KEY = 'lead.currentUser';
const IDENTITY_TOKEN_KEY = 'lead.accessToken';
const ORG_TOKEN_KEY = 'lead.orgAccessToken';
const ACTIVE_ORG_KEY = 'lead.activeOrg';

/** The org the current org token was minted for. */
export interface ActiveOrg {
  orgId: string;
  slug: string;
  name: string;
  /** The caller's role IN THIS ORG — per-org, never read role off the user. */
  role: ApiOrgRole;
}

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

const loadKey = (key: string): string | null => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};

const saveKey = (key: string, value: string | null): void => {
  try {
    if (value) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
  } catch {
    /* storage unavailable */
  }
};

/** The identity token (verify-otp) — org selection/creation endpoints only. */
export const loadIdentityToken = (): string | null => loadKey(IDENTITY_TOKEN_KEY);
export const saveIdentityToken = (token: string | null): void =>
  saveKey(IDENTITY_TOKEN_KEY, token);

/** The org token (switch-org / org create) — THE token for every product call. */
export const loadOrgToken = (): string | null => loadKey(ORG_TOKEN_KEY);
export const saveOrgToken = (token: string | null): void => saveKey(ORG_TOKEN_KEY, token);

export const loadActiveOrg = (): ActiveOrg | null => {
  try {
    const raw = localStorage.getItem(ACTIVE_ORG_KEY);
    return raw ? (JSON.parse(raw) as ActiveOrg) : null;
  } catch {
    return null;
  }
};

/** Pass an org to persist it, or null to clear it (sign-out / re-login). */
export const saveActiveOrg = (org: ActiveOrg | null): void =>
  saveKey(ACTIVE_ORG_KEY, org ? JSON.stringify(org) : null);

/** The bearer for API calls: the org token once inside an org, else identity. */
export const loadStoredToken = (): string | null => loadOrgToken() ?? loadIdentityToken();

/**
 * Single-token compat entry point. Every caller that passes a token holds an
 * ORG token (switch-org / org create / invite accept), so a string lands in the
 * org slot; null clears BOTH tokens and the active org — sign-out must never
 * leave an org token behind (store.ts's sign-out subscription relies on this).
 */
export const saveStoredToken = (token: string | null): void => {
  if (token) {
    saveOrgToken(token);
    return;
  }
  saveIdentityToken(null);
  saveOrgToken(null);
  saveActiveOrg(null);
};

/** Drop the entire persisted session — both tokens, the active org, the user. */
export const clearStoredAuth = (): void => {
  saveStoredToken(null);
  saveStoredUser(null);
};
