export const THROTTLE_DEFAULT_TTL_MS = 60_000;
export const THROTTLE_DEFAULT_LIMIT = 120;

/** Tighter limit applied to /api/auth/* — protects OTP send from abuse. */
export const THROTTLE_AUTH_TTL_MS = 60_000;
export const THROTTLE_AUTH_LIMIT = 10;
