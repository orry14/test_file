/**
 * Discriminator values for the single-container model. Every document we
 * write carries a `type` field equal to one of these constants.
 */
export const DOC_TYPE = {
  USER: 'user',
  OTP: 'otp',
  /** A Google account connected by a user for Gmail access. */
  GMAIL_ACCOUNT: 'gmail_account',
  /** Short-lived opaque state token bridging /gmail/connect → /gmail/oauth/callback. */
  GMAIL_OAUTH_STATE: 'gmail_oauth_state',
  /** An Atlassian account connected by a user for Jira access. */
  JIRA_ACCOUNT: 'jira_account',
  /** Short-lived opaque state token bridging /jira/connect → /jira/oauth/callback. */
  JIRA_OAUTH_STATE: 'jira_oauth_state',
  /** A team — name/description plus its member roster with per-team roles. */
  TEAM: 'team',
  /** A work task — extracted from email/Jira/check-ins or created directly. */
  TASK: 'task',
  /** A direct chat message between two users (the manager-help widget). */
  CHAT_MESSAGE: 'chat_message',
  /** The digital twin — Omniagent agent id + avatar refs + status. */
  TWIN: 'twin',
  /** One turn of a member↔twin conversation (chat or mirrored voice). */
  TWIN_MESSAGE: 'twin_message',
  /** One member's daily check-in — status, AI summary, blockers. */
  CHECKIN: 'checkin',
  /** A twin-suggested action item — pending → added/dismissed (dismissal memory). */
  TASK_SUGGESTION: 'task_suggestion',
  /** A Bitbucket account connected by a user for repository access. */
  BITBUCKET_ACCOUNT: 'bitbucket_account',
  /** Short-lived opaque state token bridging /bitbucket/connect → /bitbucket/oauth/callback. */
  BITBUCKET_OAUTH_STATE: 'bitbucket_oauth_state',
  /** An enrolled Ropeteam desktop-app device — an Ed25519 public key bound to a member. */
  ROPE_DEVICE: 'rope_device',
  /** A one-time enrollment token a member redeems to bind a new device. */
  ROPE_ENROLL_TOKEN: 'rope_enroll_token',
  /** Per-device monotonic sequence counter — the anti-replay high-water mark. */
  ROPE_SEQ: 'rope_seq',
  /** One accepted sync envelope, kept for audit/digest sourcing. TTL ~90 days. */
  ROPE_EVENT: 'rope_event',
  /** The current materialized per-member snapshot (DevSnapshot) — updated on every accepted sync. */
  ROPE_SNAPSHOT: 'rope_snapshot',
  /** A member's provisioned Napster resources — omniagent id + knowledge-base id. */
  ROPE_NAPSTER_PROFILE: 'rope_napster_profile',
  /** A generated Individual Progress Story — a manager-facing member summary for a time window. */
  ROPE_STORY: 'rope_story',
  /** One in-app notification for a single recipient — powers the top-bar bell. */
  NOTIFICATION: 'notification',
} as const;

export type DocType = (typeof DOC_TYPE)[keyof typeof DOC_TYPE];

/**
 * Every Cosmos document carries these three fields on top of its domain
 * shape. `pk` is the partition key (path `/pk` on the container).
 *
 * The optional `ttl` field is honoured per-document by Cosmos when the
 * container has TTL enabled with default = "off" (-1). Set `ttl` (seconds)
 * to make a single document auto-expire — used for OTPs.
 */
export interface BaseDoc {
  id: string;
  pk: string;
  type: DocType;
  ttl?: number;
}

const COSMOS_META_PREFIX = '_';

/**
 * Strip Cosmos-only fields (`_etag`, `_rid`, `_self`, `_attachments`, `_ts`)
 * plus our routing fields (`pk`, `type`) from a document, leaving only the
 * domain shape. Callers shouldn't see Cosmos internals.
 */
export function stripCosmosMeta<T>(doc: Record<string, unknown> | undefined | null): T | null {
  if (!doc) return null;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(doc)) {
    if (k === 'pk' || k === 'type' || k.startsWith(COSMOS_META_PREFIX)) continue;
    out[k] = v;
  }
  return out as T;
}
