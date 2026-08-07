// Shared reshaping/derivation over a synced DevSnapshot. Lives here rather than
// in App.jsx so the analytics view can be its own file without importing back
// into the shell.

// `DevCard` grew up around the local hub's shape (`updatedAt`, per-window
// `sessions`, string-array `live.trail`). The real `DevSnapshot` the backend
// sends is close but not identical — map the couple of fields that differ
// rather than reshape DevCard, so both sources can still feed it.
export const EMPTY_WIN = { cost: 0, tokens: 0, requests: 0, words: 0, prompts: 0 };

// Members who never set a display name sync their email AS the name — split
// that into a readable name (big) + the email (small): "rajeesh.kr@…" →
// "Rajeesh Kr", dropping the "-int" employment tag. A real name from the
// roster is used as-is. Must match the web dashboard's nameFromEmail exactly.
export const looksLikeEmail = (s) => /\S+@\S+\.\S+/.test(String(s || ''));

export const nameFromEmail = (email) =>
  String(email).split('@')[0].replace(/-int$/, '').split(/[._+-]+/).filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');

export function displayIdentity(dev) {
  const raw = String(dev.name || '').trim();
  const email = dev.email || (looksLikeEmail(raw) ? raw : '');
  const name = raw && !raw.includes('@')
    ? raw
    : (email || raw.includes('@') ? nameFromEmail(email || raw) : raw || '?');
  return { name, email };
}

// The today/yesterday windows are computed on the MEMBER's machine at their
// last sync and frozen until they sync again. If the day rolled over since,
// their synced "today" is actually an older day's numbers — shift them so the
// viewer never sees yesterday's work labeled TODAY (the confusion this fixes:
// a card "updated 10:04 PM" yesterday showing $160 under TODAY at 1 AM).
export function toDevCardShape(dev) {
  const shaped = { ...dev, updatedAt: dev.lastActivity };
  const last = dev.lastActivity ? new Date(dev.lastActivity) : null;
  // Status is stamped server-side at the member's LAST sync and freezes there
  // — recompute from lastActivity so a laptop that slept at 10 PM yesterday
  // doesn't show a green "online" dot (same thresholds as the backend:
  // 10 min active, 2 h idle).
  // 'active' also needs a live sitting, matching the server: lastActivity is
  // stamped on every heartbeat and every 3-minute batch, so on its own it only
  // proves the app is running — not that anyone is working.
  const ageMs = last ? Date.now() - last.getTime() : Infinity;
  shaped.status =
    ageMs <= 10 * 60e3 ? (dev.live ? 'active' : 'idle') : ageMs <= 2 * 3600e3 ? 'idle' : 'away';
  if (last && dev.windows) {
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);
    if (last < startOfToday) {
      const startOfYesterday = new Date(startOfToday);
      startOfYesterday.setDate(startOfYesterday.getDate() - 1);
      shaped.windows = {
        ...dev.windows,
        today: { ...EMPTY_WIN },
        yesterday: last >= startOfYesterday ? dev.windows.today : { ...EMPTY_WIN },
      };
    }
  }
  return shaped;
}

export const devClock = (iso) => iso ? new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';

// "Updated" label that stays honest across midnight: time alone only when it
// actually happened today, else "yesterday 10:04 PM" / "Jul 14, 10:04 PM".
export const devWhen = (iso) => {
  if (!iso) return '';
  const d = new Date(iso);
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);
  if (d >= startOfToday) return time;
  const startOfYesterday = new Date(startOfToday);
  startOfYesterday.setDate(startOfYesterday.getDate() - 1);
  if (d >= startOfYesterday) return `yesterday ${time}`;
  return `${d.toLocaleDateString([], { month: 'short', day: 'numeric' })}, ${time}`;
};

// Relative age — "4m ago" / "3h ago" / "2d ago", the web dashboard's timeAgo.
export const timeAgo = (iso) => {
  if (!iso) return 'never';
  const ms = Date.now() - new Date(iso).getTime();
  if (!isFinite(ms)) return 'never';
  const m = Math.round(ms / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
};

// A member "needs help" on the same terms the web dashboard uses, so this
// app and the web agree on who's stuck. Two independent signals, either is
// enough: `signals.divergenceFlag` (computed client-side, uploaded on this
// app's own sync cadence) or a `blocker` check-in FROM THE MOST RECENT
// CHECK-IN SESSION.
//
// Scoped to the latest session, not the whole check-in history: every call
// re-asks "Blockers?" fresh, so a later check-in that reports none IS the
// resolution — there's no separate "resolved" event. `checkins` syncs
// newest-first (see mergeCheckins in ropeteam.service.ts), so `checkins[0]`
// is the latest.
const LATEST_SESSION_WINDOW_MS = 5 * 60_000;

export function inLatestSession(dev, ts) {
  const latest = (dev.checkins || [])[0];
  if (!latest) return false;
  return Math.abs(new Date(ts).getTime() - new Date(latest.ts).getTime()) <= LATEST_SESSION_WINDOW_MS;
}

export function belayStatus(dev) {
  const blocker = (dev.checkins || []).find((c) => c.type === 'blocker' && inLatestSession(dev, c.ts));
  if (!dev.signals?.divergenceFlag && !blocker) return { blocked: false };
  return { blocked: true, reason: blocker?.text || 'stuck flag raised', blocker };
}

// A blocker superseded by a later, blocker-free check-in session reads as
// resolved rather than urgent forever — same rule belayStatus scopes on.
export function isResolvedBlocker(dev, c) {
  return c.type === 'blocker' && !inLatestSession(dev, c.ts);
}

// `signals.closureRate` is a 0-1 fraction; every view converts to a 0-100
// percentage in exactly one place. A member with no signals yet reads as 0,
// not a guess.
export function closurePct(dev) {
  return Math.round((dev.signals?.closureRate ?? 0) * 100);
}

/**
 * What a member card says they are doing.
 *
 * Mirrors the web's DevCard: the live sitting first, then the newest shared
 * session's AI summary or title. The old fallback printed "Working…" whenever
 * the app was merely connected, which claims something the payload does not say.
 */
export function headlineFor(dev, liveText) {
  const live = dev?.status === 'away' ? null : dev?.live;
  const hinted = liveText != null && liveText !== '' ? liveText : null;
  const newest = [...(dev?.sessions ?? [])]
    .filter((s) => !s.private)
    .sort((a, b) => (b.endedAt ?? '').localeCompare(a.endedAt ?? ''))[0];
  return (
    hinted ||
    live?.text?.trim() ||
    newest?.description ||
    newest?.title ||
    (dev?.status === 'active' ? 'Working now.' : 'No active session right now.')
  );
}
