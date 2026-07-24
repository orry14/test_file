import type { ApiDevSnapshot, ApiTeamSnapshot } from '@services/api';

/**
 * Single seam between the Ropeteam UI and "who needs a belay right now" —
 * mirrors the Ropeteam desktop app's own `belayAlerts()` (web/src/utils/derive.ts
 * in its source), so our real-data page reads the same real signals the same
 * way the client's own app does. Pure function over an already-fetched
 * snapshot — no extra network call, no new backend endpoint.
 */

export interface BelayAlert {
  dev: ApiDevSnapshot;
  /** The self-reported blocker check-in, if they filed one. */
  blocker?: ApiDevSnapshot['checkins'][number];
  /** A teammate whose own signals nominate them as this person's anchor. */
  anchor?: { helper: ApiDevSnapshot; reason: string };
}

/**
 * A single check-in call can emit several typed entries at once (done/today/
 * blockers/wins) and the backend stamps them all with the same instant — see
 * `toolSaveCheckin` in the API's ropeteam.service.ts. A few minutes of slack
 * covers the client-side recap-parsing path too, without reaching back far
 * enough to catch an unrelated later session.
 */
const LATEST_SESSION_WINDOW_MS = 5 * 60_000;

/** Is `ts` part of `dev`'s most recent check-in session? Shared by `belayStatus`
 *  (decides if someone reads as blocked right now) and `isResolvedBlocker`
 *  (decides if a specific blocker entry is the one that did it). */
function inLatestSession(dev: ApiDevSnapshot, ts: string): boolean {
  const latest = dev.checkins[0];
  if (!latest) return false;
  return Math.abs(new Date(ts).getTime() - new Date(latest.ts).getTime()) <= LATEST_SESSION_WINDOW_MS;
}

/**
 * Does this person need a belay, and why? The one definition — every view that
 * asks the question (Rope Team, Overview, the member drawer) calls this, so they
 * cannot disagree about who is stuck.
 *
 * Two independent signals, either of which is enough:
 *
 *   - `signals.divergenceFlag` — computed by the desktop client.
 *   - a `blocker` check-in from their MOST RECENT check-in session — they said
 *     so themselves, recently.
 *
 * Both matter because they arrive by different routes. Signals are client-side
 * and uploaded on the desktop app's cadence; check-ins are submitted directly.
 * A blocker with no divergence flag is an ordinary state, not an edge case, and
 * requiring the flag hid self-reported blockers from Overview entirely.
 *
 * Deliberately scoped to the latest session, not the whole check-in history:
 * every call re-asks "Blockers?" fresh, so a later check-in that reports none
 * IS the resolution — there's no separate "resolved" event. Scanning all of
 * history for any `blocker`-typed entry ever filed made a resolved blocker
 * read as permanently stuck, since the original entry never gets removed or
 * relabeled — it's a log, not overwritten state. The check-in feed itself is
 * untouched by this; only the derived "blocked right now" status looks only
 * at what's freshest.
 */
export function belayStatus(
  dev: ApiDevSnapshot | undefined,
): { blocked: boolean; reason?: string; blocker?: ApiDevSnapshot['checkins'][number] } {
  const blocker = dev?.checkins.find((c) => c.type === 'blocker' && inLatestSession(dev, c.ts));
  if (!dev?.signals?.divergenceFlag && !blocker) return { blocked: false };
  return { blocked: true, reason: blocker?.text ?? 'stuck flag raised', blocker };
}

/**
 * A `blocker` check-in that's since been superseded by a later, blocker-free
 * session — still sitting in the log as history, but no longer the reason
 * `belayStatus` reads anyone as blocked. Lets a view show it as resolved
 * (e.g. greyed out) instead of as live and urgent, without rewriting the log
 * itself — same "latest session wins" rule `belayStatus` uses, just exposed
 * per-entry so the feed can reflect it too.
 */
export function isResolvedBlocker(
  dev: ApiDevSnapshot | undefined,
  checkin: Pick<ApiDevSnapshot['checkins'][number], 'type' | 'ts'>,
): boolean {
  if (!dev || checkin.type !== 'blocker') return false;
  return !inLatestSession(dev, checkin.ts);
}

/**
 * `signals.closureRate` as a 0–100 percentage — the one place the unit is
 * converted.
 *
 * The signal is a 0–1 fraction (the desktop client computes it that way and its
 * own UI multiplies by 100 to display it). Nothing in the API type said so, so
 * every view here interpolated the raw number into a `%` and printed "0.88%" for
 * someone closing 88% of their work — the whole team read as closing nothing.
 * A person with no device has no closure rate; that's 0, not a guess.
 */
export function closurePct(dev: ApiDevSnapshot | undefined): number {
  return Math.round((dev?.signals?.closureRate ?? 0) * 100);
}

/**
 * Anyone flagged by `belayStatus`, paired with a suggested anchor if another
 * teammate's `signals.anchorForBlocker` points at them ("this person already
 * solved something similar"). Never auto-resolves anything; purely a surface.
 */
export function belayAlerts(snapshot: ApiTeamSnapshot): BelayAlert[] {
  const all = Object.values(snapshot.team);
  const out: BelayAlert[] = [];
  for (const dev of all) {
    const { blocked, blocker } = belayStatus(dev);
    if (blocked) {
      let anchor: BelayAlert['anchor'];
      for (const o of all) {
        if (o.signals?.anchorForBlocker?.devId === dev.id) {
          anchor = { helper: o, reason: o.signals.anchorForBlocker.reason };
          break;
        }
      }
      out.push({ dev, blocker, anchor });
    }
  }
  return out;
}
