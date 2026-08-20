export const THROTTLE_DEFAULT_TTL_MS = 60_000;
export const THROTTLE_DEFAULT_LIMIT = 120;

/** Tighter limit applied to /api/auth/* — protects OTP send from abuse. */
export const THROTTLE_AUTH_TTL_MS = 60_000;
export const THROTTLE_AUTH_LIMIT = 10;

/**
 * Collab context reads — tighter than the global bucket, looser than auth.
 *
 * These are agent-reachable: an MCP tool call is a read a model chooses to make,
 * and the Workbench context rail fires five on a cold open. The global 120/min
 * was sized for a human clicking around and is too loose for a caller that can
 * loop. 60/min leaves room for ~12 cold rail opens a minute per member, which is
 * far past normal use and well short of a runaway loop.
 *
 * Applied PER ROUTE, never to the whole controller: the same controller carries
 * sync ingest and chat, and tightening those would be an unrelated regression.
 */
export const THROTTLE_CONTEXT_TTL_MS = 60_000;
export const THROTTLE_CONTEXT_LIMIT = 60;

/**
 * Collab access CHANGES — invite, respond, revoke.
 *
 * Tighter than reads because each one grants or withdraws access and can emit a
 * notification: a mistake here is visible to another person, and there is no
 * legitimate reason to issue them in bulk.
 */
export const THROTTLE_ACCESS_TTL_MS = 60_000;
export const THROTTLE_ACCESS_LIMIT = 20;
