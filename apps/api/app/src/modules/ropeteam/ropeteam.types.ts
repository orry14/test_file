/**
 * Rope Team domain — ingests the Ropeteam desktop app's Tier-1 sync payloads
 * (session summaries, check-ins, heartbeats) and serves the materialized
 * TeamSnapshot the manager dashboard reads. Mirrors the wire contract in
 * Ropeteam's `docs/SYNC-PROTOCOL.md` and the read-shape in its `web/src/types/models.ts`
 * prototype — this is the real backend those documents were written against.
 *
 * `memberId` is always an existing team-management-api `User.id` — there is no
 * separate identity namespace. Judgment signals (promptMix, closureRate,
 * climbStage, divergenceFlag, anchorAdoption) are computed CLIENT-SIDE and
 * synced as-is; this backend never derives them from summaries.
 */

import type { RubricScore, UsageWindow, Windows } from '@ropeteam/contracts';

// ── device identity / enrollment ──────────────────────────────────────────

export type RopeDeviceStatus = 'active' | 'revoked';

/**
 * Version of the signed-envelope wire format (see SYNC-PROTOCOL.md §3-4 and
 * `signedMessage` in ropeteam-crypto.util.ts).
 *
 *   1 — signed message was `memberId|seq|issuedAt|contentHash`.
 *   2 — the ORG is inside the signed tuple:
 *       `memberId|orgId|seq|issuedAt|contentHash`.
 *
 * Why the bump matters: one human can be a member of several orgs, so a device
 * signature that does not name a tenant is valid *everywhere that person is*.
 * Binding the org into the signed bytes makes a captured envelope replayable
 * only against the tenant its device actually belongs to.
 *
 * v1 is NOT accepted — the whole point is that a v1 signature carries no tenant,
 * so honouring one would leave the hole open for anybody who simply omits the
 * version. `protocol` on the envelope exists only so the server can say
 * "update the desktop app" instead of a bare "Invalid signature".
 */
export const SYNC_PROTOCOL_VERSION = 2;

/**
 * An Ed25519 public key bound to a member's laptop. pk = memberId.
 *
 * A device belongs to exactly ONE org: it is bound by an enrollment token that
 * was minted inside a tenant, and everything it syncs (events, snapshots,
 * check-ins) lands in that tenant's partition. `orgId` here is the ONLY
 * authority on which one — it is never read from a request body, because a
 * body-supplied tenant is a tenant the caller chose.
 */
export interface RopeDevice {
  id: string; // = deviceId
  /** The tenant this device syncs into. Stamped at enrollment, never updated. */
  orgId: string;
  memberId: string;
  deviceId: string;
  /** Raw 32-byte Ed25519 public key, base64. */
  publicKeyBase64: string;
  status: RopeDeviceStatus;
  enrolledAt: string;
  revokedAt?: string;
  displayName?: string;
  deviceInfo?: { hostname?: string; os?: string; appVersion?: string };
  /** When this device's member accepted transcript sync — the consent floor.
   *  First value wins; sessions started before it never store turns. */
  transcriptConsentAt?: string;
}

/**
 * A one-time token a member redeems (via `/enroll`) to bind a new device.
 * pk = memberId.
 *
 * `id` is `${orgId}.${secret}` — see `formatEnrollToken`. The org rides in the
 * token itself because `/enroll` is the one device route with no tenant to work
 * from: the desktop presents the token and nothing else, and the record that
 * would tell us the org is itself tenant-scoped. `orgId` is duplicated as a
 * field so a stored row is readable without re-parsing its id.
 */
export interface RopeEnrollToken {
  id: string; // `${orgId}.${secret}` — the token the member pastes
  orgId: string;
  memberId: string;
  issuedBy: string;
  issuedAt: string;
  expiresAt: string;
  usedAt?: string;
  ttl?: number;
}

// ── omniagent tool webhooks (wire shape) ──────────────────────────────────

/**
 * What the `/ropeteam/tools/*` webhooks return to the Napster platform.
 *
 * Deliberately NOT the app-wide `{ success, data }` envelope: the consumer here
 * is a language model mid-conversation, not our web client. It needs a stable
 * machine-readable failure (`code`) it can act on, a sentence it can say out
 * loud (`message`), and — most importantly — to be told whether trying again
 * could possibly help (`retryable`), because an agent that retries a permanent
 * failure burns the member's call time doing nothing.
 *
 * Exempted from ResponseWrapperInterceptor by returning it through `@Res()`
 * (see the controller) so it is not wrapped into `{ success, data: { ok … } }`.
 */
export interface ToolEnvelope<T = unknown> {
  ok: boolean;
  data?: T;
  error?: { code: string; message: string; retryable: boolean };
}

/**
 * A member's provisioned Napster resources: their own omniagent (bound to the
 * shared Edo companion) and their own knowledge collection. One per member,
 * created lazily on the first check-in call — the isolation boundary that lets
 * the avatar see only THIS member's knowledge. pk = memberId.
 */
export interface RopeNapsterProfile {
  id: string; // = memberId
  memberId: string;
  agentId: string;
  knowledgeBaseId: string;
  /** The shared companion (avatar) this agent fronts. */
  companionId: string;
  voiceId: string;
  /** Tool (function) ids attached at agent creation. */
  functionIds: string[];
  provider: string;
  /**
   * Knowledge files currently in the member's collection, by digest doc type
   * (`profile` | `activity` | `checkin-history`) — the rolling-replacement
   * bookkeeping: delete the old id, upload the new, record it here.
   */
  kbFiles?: Record<string, string>;
  createdAt: string;
  updatedAt: string;
}

/** Digest doc types the KB sync maintains, one rolling file each. */
export const KB_DOC_TYPES = ['profile', 'activity', 'checkin-history'] as const;
export type KbDocType = (typeof KB_DOC_TYPES)[number];

/** Per-device anti-replay high-water mark. pk = memberId. id = `${memberId}:${deviceId}`. */
export interface RopeSeqCounter {
  id: string;
  memberId: string;
  deviceId: string;
  lastSeq: number;
  updatedAt: string;
}

// ── sync envelope (wire shape, see SYNC-PROTOCOL.md §3) ───────────────────

/**
 * `'query'` is the odd one out: it never mutates a snapshot. It's the
 * envelope type for `POST /me/role` and `POST /team-snapshot` — signed,
 * device-authenticated reads that reuse the same envelope/guard as every
 * ingestion call rather than inventing a second auth mechanism. `body` is
 * ignored for it; only the verified device identity matters.
 */
export type RopePayloadType =
  | 'session_summaries'
  | 'session_transcripts'
  | 'checkins'
  | 'signals'
  | 'heartbeat'
  | 'checkin_calls'
  | 'progress_story'
  | 'profile'
  | 'query';

export interface RopeSyncEnvelope {
  memberId: string;
  deviceId: string;
  seq: number;
  issuedAt: string;
  payloadType: RopePayloadType;
  body: Record<string, unknown>;
  contentHash: string;
}

/**
 * A content-free description of one envelope's payload — what the audit trail
 * keeps instead of the payload.
 *
 * Every key in `counts` is a literal from `DIGEST_FIELDS`, so nothing a client
 * chose can appear here: not a title, a description, a project, a sub-task
 * summary or a prompt, and not a field name either. Sizes only.
 */
export interface RopeEventDigest {
  /**
   * How much each payload field carried: entries for a list, characters for a
   * string, 1 for a block that was simply present. An absent field is omitted
   * rather than zeroed, so a batch that sent an empty list and one that sent no
   * list at all stay distinguishable — the difference between a client with
   * nothing to report and a client that stopped reporting.
   */
  counts: Record<string, number>;
  /** Top-level fields in the payload. The only handle on a shape `DIGEST_FIELDS`
   *  does not name — a `signals` body's keys ARE the signal names. */
  fields: number;
  /** Serialized size of the payload that was applied and dropped. Separates an
   *  empty batch from a truncated one without saying what was in either. */
  bytes: number;
}

/** One accepted envelope, kept for audit. pk = memberId. TTL ~90d. */
export interface RopeEvent {
  id: string; // `${memberId}:${deviceId}:${seq}`
  memberId: string;
  deviceId: string;
  seq: number;
  issuedAt: string;
  payloadType: RopePayloadType;
  digest: RopeEventDigest;
  /**
   * The verbatim payload, on rows written before ingest started digesting. Only
   * the backfill tool and the legacy sweep in RopeteamService touch it — nothing
   * reads it, and no new row has it.
   */
  body?: Record<string, unknown>;
  contentHash: string;
  receivedAt: string;
  ttl?: number;
}

// ── client-facing wire contract — shared with the web via @ropeteam/contracts ──

export * from '@ropeteam/contracts';

/**
 * The canonical project entity — one document per real project, per org.
 * Replaces five ad-hoc "who works on X" computations keyed on raw strings.
 * `key` is the normalized canonical name; `aliases` absorb the drift the
 * fleet actually produces (pre-manifest clone folders, subdirectory names,
 * old-client suffixes). The roster is rolling: entries mirror the sessions a
 * member's snapshot currently holds, so privacy, retraction and the history
 * floor prune it for free. Maintained by ProjectRegistry — the one deriver.
 */
export interface RopeProject {
  /** Stable storage identity — the key at creation; canonical upgrades keep it. */
  id: string;
  /** Normalized canonical name (trim + lowercase). */
  key: string;
  /** Canonical display name — desktop-minted, never a model guess. */
  name: string;
  /** Normalized names observed folding into this project. */
  aliases: string[];
  /** Rolling roster — lastActiveAt keys on LAST activity, never first. */
  members: { memberId: string; lastActiveAt: string }[];
  /** Umbrella products this repo belongs to (admin-grouped). */
  products?: string[];
  /**
   * The FOUNDER — the member the server recorded, from their authenticated
   * device, as having first established this project. Set once, on creation,
   * and never from a client-supplied session field.
   *
   * ── WHY THIS EXISTS ────────────────────────────────────────────────────────
   * `members` is a derived TOUCH roster: `setMemberActivity` adds anyone whose
   * synced session merely names the project. That is right for display and
   * attribution and wrong for authorization — reading the roster as permission
   * let any org member self-admit to any project by fabricating a session that
   * names it (no grant, ignoring `discoverable`). So native READ access is no
   * longer "on the roster"; it is "you are the founder". Everyone else reaches
   * the project through an explicit grant, the org chart, or org staff.
   *
   * Server-verified provenance, not client metadata: it is the memberId on the
   * authenticated envelope that first created the project entity, so sending
   * more session fields cannot manufacture it. Absent only on projects created
   * before this field existed; those are backfilled where it is unambiguous — a
   * solo project's sole member — by ProjectRegistry.backfillSoleFounder on the
   * next sync. A multi-member legacy project is left unset (its non-founders
   * already hold grants, and org staff can name a founder explicitly), so no
   * founder is ever guessed.
   */
  createdBy?: string;
  /**
   * May a member who has NO access to this project see that it exists?
   *
   * Off unless someone deliberately turns it on, and it is the ONLY thing that
   * makes a project nameable to a non-member. It exists to break a deadlock:
   * access requests are impossible if you can never learn a project is there,
   * but listing every project to everyone leaks the roadmap — project names
   * alone can give away clients, acquisitions and unannounced work.
   *
   * What it opens is deliberately tiny: name, key, and how many people are on
   * it. Never docs, decisions, file history, sessions or member identities.
   * Discoverability is an invitation to ask, not a form of access — the grant
   * remains the only thing `assertReadable` will accept.
   */
  discoverable?: boolean;
  createdAt: string;
  updatedAt: string;
}

/** One encrypted chunk of a session's conversation (Tier 2). pk = memberId. */
export interface RopeTranscriptChunk {
  id: string; // transcript:${sessionId}:${n}
  sessionId: string;
  memberId: string;
  /** Canonical project key — mirrored into a real column for channel reads. */
  projectKey?: string;
  chunkIndex: number;
  turnCount: number;
  enc: { v: 1; iv: string; tag: string; data: string };
  createdAt: string;
  updatedAt: string;
}

/** Per-session transcript bookkeeping — what makes chunk appends idempotent. */
export interface RopeTranscriptIndex {
  id: string; // transcript-index:${sessionId}
  sessionId: string;
  memberId: string;
  projectKey?: string;
  /** Every turn uuid stored, in order — the dedupe set. Bounded by MAX turns. */
  uuids: string[];
  chunks: number;
  omittedTurns: number;
  updatedAt: string;
}

/** One transcript read. pk = the VIEWED member, so "who viewed" is one query. */
export interface RopeTranscriptAccess {
  id: string;
  memberId: string;
  viewerId: string;
  sessionId: string;
  at: string;
  /** `unblock`: the agent surfaced this member's shipped work to a stuck peer. */
  kind?: 'view' | 'prep' | 'unblock';
}

/**
 * A manager's correction to a model-assigned score, and the acknowledgement of
 * a win. Stored per org so the whole management layer sees the same picture.
 *
 * Overrides matter for more than display: they are fed back into later digest
 * prompts as calibration examples, so the rubric drifts toward what THIS
 * organization means by "important" rather than a generic definition.
 */
export interface ManagerAdjustment {
  id: string;
  orgId: string;
  /** Identifies the item across regenerations — memberId + title. */
  itemKey: string;
  memberId: string;
  itemTitle: string;
  /** The manager's impact score, replacing the model's. */
  impact?: RubricScore;
  /** Set when a win has been recognised, so it stops being suggested. */
  acknowledgedAt?: string;
  /** Set when a need has been dealt with, so it stops nagging. */
  handledAt?: string;
  /**
   * When the blocker this adjustment cleared actually began. Captured at handle
   * time because the item stops being blocked afterwards — without it, clear-time
   * could never be measured retrospectively.
   */
  blockerSince?: string;
  note?: string;
  adjustedByUserId: string;
  updatedAt: string;
}

/** Clock-skew / replay window for sync envelopes (SYNC-PROTOCOL.md §4). */
export const MAX_ISSUED_AT_SKEW_MS = 5 * 60_000;

/**
 * Ids one `session_summaries` body may name for deletion (SYNC-PROTOCOL.md §5).
 * Deliberately far above any plausible private-session count: the client sends
 * the same sorted list every batch, so an id past the cap would never be
 * honoured on any of them — this bounds a pathological payload, it is not a
 * limit the product is expected to reach.
 */
export const MAX_FORGET_SESSION_IDS = 2000;

/** Cap on the member's own project→org exclusion list (see memberExcludedProjects). */
export const MAX_MEMBER_EXCLUDED_PROJECTS = 500;
/**
 * How many pre-digest envelopes one retraction pass rewrites, and the page it
 * reads them in. A member accumulates an envelope every 45 seconds, so 90 days
 * of them is six figures of rows — the pass resumes on the next batch until it
 * comes up empty (see `forgetHash`).
 */
export const MAX_LEGACY_DIGEST_REWRITES = 5000;
export const LEGACY_DIGEST_PAGE = 500;
/**
 * Hourly-bucketed token points. 2000 ≈ 83 days of nonstop hourly activity —
 * in practice (working hours only) months of history from the team-wide
 * `historyFrom` start date the desktop config sets.
 */
export const MAX_TRAIL_POINTS = 2000;
/** Daily-bucketed points — one per calendar day, so ~5.5 years of coverage,
 *  the hourly trail's whole reason for existing is that it can't reach that
 *  far at its own point cap. */
export const MAX_DAILY_TRAIL_POINTS = 2000;

/** Caps on a single recorded check-in call, so one payload can't bloat a snapshot. */
export const MAX_CHECKIN_CALL_TURNS = 200;
export const MAX_CHECKIN_TURN_CHARS = 4000;
export const MAX_CHECKIN_SUMMARY_CHARS = 4000;

export const emptyUsageWindow = (): UsageWindow => ({
  cost: 0,
  tokens: 0,
  requests: 0,
  words: 0,
  prompts: 0,
  inputTokens: 0,
  outputTokens: 0,
  cacheWriteTokens: 0,
  cacheReadTokens: 0,
  models: [],
  projects: [],
});

/**
 * The payload fields a digest may describe. An allowlist rather than "every key
 * we find" for one reason: a body is `Record<string, unknown>` off the wire, so
 * its keys are as client-chosen as its values. Naming only these keeps every
 * string in a digest a literal from this file.
 *
 * Lives beside the payload types because that is what it tracks — a new
 * collection in the protocol wants a line here, or it shows up only in `fields`.
 */
const DIGEST_FIELDS = [
  'sessions',
  'checkins',
  'calls',
  'trail',
  'dailyTrail',
  'trailFull',
  'models',
  'projects',
  'windows',
  'live',
  'signals',
  'storyGen',
  'reportGen',
  'docGen',
  'forgetSessionIds',
  'narrative',
  'evidence',
  'avatarDataUrl',
  'name',
] as const;

/** How much of one field there was; null when it wasn't there in a countable form. */
function digestFieldSize(value: unknown): number | null {
  if (Array.isArray(value)) return value.length;
  if (typeof value === 'string') return value.length;
  if (value === true) return 1;
  if (value !== null && typeof value === 'object') return 1;
  return null;
}

/**
 * Describe an envelope's payload without keeping any of it.
 *
 * `avatarDataUrl` counted as characters is the old `avatarBytes` audit field
 * generalized — profile syncs were already digested this way, because a base64
 * image is bulk with no replay value. Every other payload is the same bargain:
 * bulk with no replay value, and a second copy of content someone may later ask
 * back.
 */
export function digestEnvelopeBody(body: Record<string, unknown>): RopeEventDigest {
  const counts: Record<string, number> = {};
  for (const field of DIGEST_FIELDS) {
    const size = digestFieldSize(body[field]);
    if (size !== null) counts[field] = size;
  }
  return { counts, fields: Object.keys(body).length, bytes: JSON.stringify(body).length };
}

export const emptyWindows = (): Windows => ({
  today: emptyUsageWindow(),
  yesterday: emptyUsageWindow(),
  week: emptyUsageWindow(),
  month: emptyUsageWindow(),
  quarter: emptyUsageWindow(),
  year: emptyUsageWindow(),
  all: emptyUsageWindow(),
});
