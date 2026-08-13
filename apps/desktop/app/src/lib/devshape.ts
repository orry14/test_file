// Shared reshaping/derivation over a synced DevSnapshot. The pure logic now
// lives in @ropeteam/core (shared with the web dashboard so the two walls
// agree by construction); this file keeps the app's historical import path
// and the couple of helpers that are desktop-only.
export {
  EMPTY_WIN,
  looksLikeEmail,
  nameFromEmail,
  displayIdentity,
  shapeMember as toDevCardShape,
  devClock,
  devWhen,
  inLatestSession,
  belayStatus,
  isResolvedBlocker,
  closurePct,
} from '@ropeteam/core';
import type { DevSnapshot } from '@ropeteam/contracts';

// Relative age — "4m ago" / "3h ago" / "2d ago". Stays local: the web
// dashboard's timeAgo rounds hours/days where this floors them.
export const timeAgo = (iso?: string | null) => {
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

/**
 * What a member card says they are doing.
 *
 * Mirrors the web's DevCard: the live sitting first, then the newest shared
 * session's AI summary or title. The old fallback printed "Working…" whenever
 * the app was merely connected, which claims something the payload does not say.
 */
export function headlineFor(dev?: DevSnapshot | null, liveText?: string | null) {
  const live = dev?.status === 'away' ? null : dev?.live;
  const hinted = liveText != null && liveText !== '' ? liveText : null;
  // Prefer the freshest session that HAS a summary, not simply the newest — a
  // new session becomes newest-by-endedAt before its summary is generated, so
  // keying on the raw newest flips the headline to a bare title until the
  // summary syncs. And live.text falls back to the live session's own title
  // before its narration exists, so a title echo must not win either. Mirrors
  // MemberWallCard.
  const byRecency = [...(dev?.sessions ?? [])]
    .filter((s) => !s.private)
    .sort((a, b) => (b.endedAt ?? '').localeCompare(a.endedAt ?? ''));
  const summarised = byRecency.find((s) => s.description?.trim());
  const liveSession = live?.sessionId
    ? byRecency.find((s) => s.sessionId === live.sessionId)
    : undefined;
  const liveNarration =
    live?.text?.trim() && live.text.trim() !== (liveSession?.title ?? '').trim()
      ? live.text.trim()
      : null;
  return (
    hinted ||
    liveNarration ||
    summarised?.description ||
    byRecency[0]?.title ||
    (dev?.status === 'active' ? 'Working now.' : 'No active session right now.')
  );
}
