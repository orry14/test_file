// Who needs help, on the same terms everywhere — the desktop wall and the web
// dashboard call these so they cannot disagree about who is stuck.

export interface CheckinLike {
  ts: string;
  type: string;
  text?: string;
}

export interface BelayMemberLike<C extends CheckinLike = CheckinLike> {
  checkins?: readonly C[] | null;
  signals?: { divergenceFlag?: boolean; closureRate?: number } | null;
}

// A single check-in call can emit several typed entries at once (done/today/
// blockers/wins) and the backend stamps them all with the same instant. A few
// minutes of slack covers the client-side recap-parsing path too, without
// reaching back far enough to catch an unrelated later session.
const LATEST_SESSION_WINDOW_MS = 5 * 60_000;

export function inLatestSession(
  dev: BelayMemberLike | undefined,
  ts: string,
): boolean {
  const latest = dev?.checkins?.[0];
  if (!latest) return false;
  return Math.abs(new Date(ts).getTime() - new Date(latest.ts).getTime()) <= LATEST_SESSION_WINDOW_MS;
}

// Two independent signals, either of which is enough: `signals.divergenceFlag`
// (computed client-side, uploaded on the desktop app's cadence) or a `blocker`
// check-in from the MOST RECENT check-in session. Scoped to the latest session,
// not the whole history: every call re-asks "Blockers?" fresh, so a later
// check-in that reports none IS the resolution — there's no separate
// "resolved" event. `checkins` syncs newest-first, so `checkins[0]` is latest.
export function belayStatus<C extends CheckinLike>(
  dev: BelayMemberLike<C> | undefined,
): { blocked: boolean; reason?: string; blocker?: C } {
  const blocker = dev?.checkins?.find((c) => c.type === 'blocker' && inLatestSession(dev, c.ts));
  if (!dev?.signals?.divergenceFlag && !blocker) return { blocked: false };
  return { blocked: true, reason: blocker?.text || 'stuck flag raised', blocker };
}

// A blocker superseded by a later, blocker-free check-in session reads as
// resolved rather than urgent forever — same rule belayStatus scopes on, just
// exposed per-entry so the feed can reflect it too.
export function isResolvedBlocker(
  dev: BelayMemberLike | undefined,
  checkin: Pick<CheckinLike, 'type' | 'ts'>,
): boolean {
  if (!dev || checkin.type !== 'blocker') return false;
  return !inLatestSession(dev, checkin.ts);
}

// `signals.closureRate` is a 0-1 fraction; every view converts to a 0-100
// percentage in exactly one place. A member with no signals yet reads as 0,
// not a guess.
export function closurePct(dev: BelayMemberLike | undefined): number {
  return Math.round((dev?.signals?.closureRate ?? 0) * 100);
}
