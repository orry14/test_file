/**
 * Digital-twin domain — the comms plan's data model (docs/digital-twin-plan.md
 * §4). Leader-twin-first: one `twin` row with id 'leader' (member twins are a
 * flagged extension pending sign-off — same shapes, more rows).
 */

export const LEADER_TWIN_ID = 'leader';

export interface Twin {
  /** 'leader' for the org check-in twin; a userId for a person's own twin. */
  id: string;
  /** Whose persona this is (the user whose twin this is). */
  ownerUserId: string;
  /** Omniagent agent id — set once provisioned/assigned. */
  agentId?: string;
  /** Omniagent companion behind the agent (carries the avatar). */
  companionId?: string;
  /** Avatar still image (previewUrl) — presence gates video calls. */
  previewUrl?: string;
  /** Idle talking-head loop, when the companion has one. */
  videoLoopUrl?: string;
  status: 'none' | 'ready' | 'failed';
  createdAt: string;
  readyAt?: string;
  /** Why provisioning failed, when status = 'failed'. */
  failureReason?: string;
}

/**
 * A person's twin as the UI needs it: whether it's callable (has an avatar)
 * vs chat-only, plus the avatar preview. `hasAvatar === false` → the UI shows
 * "video not enabled", chat still works.
 */
export interface TwinStatus {
  userId: string;
  configured: boolean;
  hasAvatar: boolean;
  previewUrl?: string;
  agentId?: string;
  companionId?: string;
}

/** An Omniagent agent as offered in the twin picker. */
export interface AgentOption {
  id: string;
  name?: string;
  companionId?: string;
  previewUrl?: string;
}

/** One turn of a member↔twin conversation. pk = `${twinId}:${memberId}`. */
export interface TwinMessage {
  id: string;
  /** Thread key — twin × member. */
  pkKey: string;
  twinId: string;
  memberId: string;
  role: 'user' | 'twin';
  text: string;
  /** Typed vs spoken (mirrored from a call) — SAME thread either way. */
  via: 'chat' | 'voice';
  /** Check-in turns are tagged so summaries can find them. */
  kind: 'checkin' | 'free';
  createdAt: string;
}

export const twinThreadKey = (twinId: string, memberId: string): string => `${twinId}:${memberId}`;

/** One member's daily check-in — the dashboard team's read contract. */
export interface Checkin {
  /** `${memberId}:${yyyy-mm-dd}` — one per member per day, idempotent start. */
  id: string;
  memberId: string;
  /** yyyy-mm-dd */
  date: string;
  status: 'in_progress' | 'completed';
  /** Member-confirmed summary of the day (AI-drafted once the twin brain is live). */
  summary?: string;
  blockers: { text: string; detectedAt: string }[];
  completedVia?: 'chat' | 'voice';
  startedAt: string;
  completedAt?: string;
}

/**
 * One roster member's line in the admin check-in digest. Qualitative by design
 * (Goodhart): a status + the member's own summary + any blockers — never a
 * productivity score or ranking.
 */
export interface CheckinDigestEntry {
  memberId: string;
  name: string;
  /** True only when today's check-in is completed. */
  checkedIn: boolean;
  status: 'blocked' | 'done' | 'in_progress' | 'not_checked_in';
  /** The member-confirmed day summary, or null if they haven't checked in. */
  summary: string | null;
  blockers: { text: string; detectedAt: string }[];
}

/**
 * The admin (Edo) digest for one day: every roster member's check-in state,
 * with blocked members surfaced first as escalations. Read-only aggregation of
 * existing check-in docs — no AI call, no scoring.
 */
export interface CheckinDigest {
  /** yyyy-mm-dd (team timezone). */
  date: string;
  /** Coverage indicators — not a leaderboard. */
  stats: { total: number; checkedIn: number; blocked: number; notCheckedIn: number };
  /** Members with blockers, pulled to the top. */
  escalations: CheckinDigestEntry[];
  /** Every roster member (checked-in or not). */
  entries: CheckinDigestEntry[];
}

/** A twin-suggested action item. pending → added | dismissed (never resurfaces). */
export interface TaskSuggestion {
  id: string;
  memberId: string;
  /** Dedup key — hash of normalized title+notes. Dismissed/added hashes never re-raise. */
  contentHash: string;
  title: string;
  notes?: string;
  state: 'pending' | 'added' | 'dismissed';
  /** Task created on accept. */
  taskId?: string;
  createdAt: string;
  resolvedAt?: string;
}

/** Normalize + hash suggestion content for the dismissal-memory dedup. */
export const suggestionHash = (title: string, notes = ''): string => {
  const norm = `${title}\n${notes}`.toLowerCase().replace(/\s+/g, ' ').trim();
  let h = 0;
  for (let i = 0; i < norm.length; i++) h = (Math.imul(h, 31) + norm.charCodeAt(i)) >>> 0;
  return h.toString(36);
};
