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

// ── read model — TeamSnapshot / DevSnapshot (matches the prototype's contract) ──

export type DevStatus = 'active' | 'idle' | 'away';
export type ClimbStage = 'asking' | 'delegating' | 'orchestrating' | 'verifying';
export type CheckinType = 'doing' | 'blocker' | 'win' | 'note';

/** Cost/tokens/requests split by project, per window — same shape as
 *  `ModelUsage` (below) plus the token-type breakdown, since a project's
 *  mix of input/output/cache tokens is exactly what the "Top projects"
 *  view wants and a model rollup doesn't need. */
export interface ProjectUsage {
  name: string;
  cost: number;
  tokens: number;
  requests: number;
  inputTokens?: number;
  outputTokens?: number;
  cacheWriteTokens?: number;
  cacheReadTokens?: number;
}

export interface UsageWindow {
  cost: number;
  tokens: number;
  requests: number;
  words: number;
  prompts: number;
  /** Token-type breakdown — present once the desktop app syncs it (older
   *  clients won't send these yet). */
  inputTokens?: number;
  outputTokens?: number;
  cacheWriteTokens?: number;
  cacheReadTokens?: number;
  /** Per-model/per-project rollup scoped to THIS window — lets "Cost by
   *  model"/"Top projects" respect whichever window is selected, instead of
   *  always showing an unwindowed all-time figure. Present once the desktop
   *  app syncs the windowed form (older clients only sent the flat,
   *  unwindowed `DevSnapshot.models`). */
  models?: ModelUsage[];
  projects?: ProjectUsage[];
  /** The window start the device actually aggregated from, after applying the
   *  history floor. The server cannot recompute these totals — it never sees the
   *  raw usage records — so this marker is the only way to tell an aggregate that
   *  honoured the floor from one built before that clamp existed. Absent on
   *  clients older than 1.5.1, which is treated as "does not honour the floor". */
  fromMs?: number;
}

export interface Windows {
  today: UsageWindow;
  yesterday: UsageWindow;
  week: UsageWindow;
  month: UsageWindow;
  /** Present once the desktop app syncs them — older clients only ever sent
   *  the four windows above. */
  quarter?: UsageWindow;
  year?: UsageWindow;
  all?: UsageWindow;
  /** Calendar-aligned twins of `week`/`month` (Monday 00:00 and the 1st),
   *  as opposed to the rolling 7/30-day spans those two cover. Optional for
   *  the same reason as the three above: clients that predate them send
   *  nothing, and a consumer must fall back to the rolling window rather
   *  than read a zero as "no spend this week". */
  weekCalendar?: UsageWindow;
  monthCalendar?: UsageWindow;
}

export interface TrailPoint {
  t: string;
  tok: number;
  label?: string;
  /** Per-bucket cost (USD) and words typed — present once the desktop app
   *  syncs them (older clients only ever sent `tok`). Drive the manager UI's
   *  "Cost over time" / "Your input over time" charts. */
  cost?: number;
  words?: number;
}

export interface LiveSitting {
  project: string;
  sessionId: string;
  text: string;
  trail?: string[];
  startTs?: string;
  endTs?: string;
  tokens?: number;
  cost?: number;
}

export interface Checkin {
  ts: string;
  type: CheckinType;
  text: string;
}

/** One turn of a recorded daily check-in call. */
export interface CheckinTurn {
  role: 'user' | 'assistant';
  text: string;
}

/**
 * A full recorded daily check-in call — the verbatim transcript plus Edo's
 * spoken recap as the summary. NOTE: unlike the rest of the Tier-1 sync
 * contract, this deliberately carries raw conversation content. It is the
 * member's own standup, recorded intentionally, so the manager dashboard can
 * replay it — not Claude Code coding-session prompt text.
 */
export interface CheckinCall {
  id: string;
  ts: string;
  summary: string;
  transcript: CheckinTurn[];
}

export interface SubTask {
  summary: string;
  costUsd: number;
  /** Whether the sub-task thread terminated resolved vs. circled — client-computed. */
  resolved?: boolean;
}

/**
 * A build screenshot riding a shared session. Captured conservatively on the
 * member's machine (only a window whose title matches the project being
 * built — see the desktop's capture.cjs), downscaled there, and clamped again
 * on ingest. This is a picture of the app that was BUILT, never of the
 * member's screen at large; it shares the session's whole privacy lifecycle —
 * private sessions never send one, retraction deletes it with the session.
 */
export interface SessionShot {
  ts: string;
  caption?: string;
  /**
   * Inline bytes. Only when R2 is unconfigured (local dev, and the first
   * release) — otherwise the object lives in the bucket and `key` names it.
   * Exactly one of `dataUrl` / `key` is set on a stored shot.
   */
  dataUrl?: string;
  /** R2 object key. Never served raw — reads swap it for a presigned `url`. */
  key?: string;
  /** Short-lived presigned GET, added at READ time only. Never persisted. */
  url?: string;
}

export interface SessionSummary {
  sessionId: string;
  title?: string;
  description?: string;
  project?: string;
  startedAt?: string;
  endedAt?: string;
  tokens?: { total: number };
  costUsd: number;
  private: boolean;
  subTasks?: SubTask[];
  /** Latest build screenshot for this session, if the desktop captured one. */
  shot?: SessionShot;
}

export interface PromptMix {
  framing: number;
  spec: number;
  verification: number;
  retry: number;
}

export interface AnchorForBlocker {
  devId: string;
  reason: string;
}

/** Ropeteam computes these client-side and sends the verdict only — never raw prompt data. */
export interface JudgmentSignals {
  promptMix?: PromptMix;
  leverageRatio?: number;
  closureRate?: number;
  anchorAdoption?: number;
  climbStage?: ClimbStage;
  divergenceFlag?: boolean;
  anchorForBlocker?: AnchorForBlocker;
}

export interface LastShot {
  ts: string;
  sessionId?: string;
  caption?: string;
  /** Inline bytes — only when R2 is unconfigured. See SessionShot. */
  dataUrl?: string | null;
  /** R2 object key; reads swap it for a presigned `url`. */
  key?: string;
  /** Short-lived presigned GET, added at READ time only. Never persisted. */
  url?: string;
}

/**
 * Per-model usage aggregate — Tier-1 safe: a model name plus numbers, never any
 * prompt or transcript content. The desktop app already prices each record by
 * model locally; this is just the rolled-up total it ships.
 */
export interface ModelUsage {
  name: string;
  cost: number;
  tokens: number;
  requests: number;
}

/** The materialized per-member snapshot. pk = memberId, id = memberId. */
export interface DevSnapshot {
  id: string;
  name: string;
  /** Roster email — refreshed (with name) from the User record at read time. */
  email?: string;
  /**
   * Reporting line — refreshed from the User record at read time, same as
   * name/email. Null/absent = no manager set (shows up as "unassigned" on
   * the org-tree view). Purely a display field for drawing who reports to
   * whom — access control is separate and already happened before this
   * snapshot was built (see getTeamSnapshot's admin/manager/self filter).
   */
  managerId?: string | null;
  role: string;
  initials: string;
  /** Profile photo (base64 data URL), refreshed from the User record at read
   *  time like name/email — so the manager UI's member cards show the same
   *  avatar as the rest of the app. Absent = fall back to initials. */
  avatarDataUrl?: string;
  status: DevStatus;
  lastActivity: string | null;
  windows: Windows;
  live: LiveSitting | null;
  trail: TrailPoint[];
  /** Daily-bucketed twin of `trail`, covering the member's full local history
   *  (not just the ~83 days the hourly trail's point cap reaches) — drives
   *  the Quarter/Year/All-Time charts. Present once the desktop app syncs it. */
  dailyTrail?: TrailPoint[];
  /** Story-generator health reported by the member's app on its heartbeat, so a
   *  manager can see whether their machine is generating stories (and why not).
   *  Present once a heartbeat from the new desktop build arrives. */
  storyGen?: {
    /** Whether a Claude binary was located on the member's machine. */
    binary: 'found' | 'missing';
    /** Epoch ms of the last proactive step (0 = never run). */
    lastAt: number;
    /** The window that step targeted. */
    lastWindow: string;
    /** Its outcome: 'ok' | a skip reason | 'err:<reason>'. */
    lastOutcome: string;
  };
  /** Report-generator health, same shape — reported on the heartbeat. */
  reportGen?: {
    /** Whether a Claude binary was located on the member's machine. */
    binary: 'found' | 'missing';
    /** Epoch ms of the last proactive step (0 = never run). */
    lastAt: number;
    /** The window that step targeted. */
    lastWindow: string;
    /** Its outcome: 'ok' | a skip reason | 'err:<reason>'. */
    lastOutcome: string;
  };
  /**
   * The zone this member's report days are measured in, reported by their
   * device on its heartbeat and adopted with the sticky rule in
   * member-timezone.ts. Absent until a device says — the org zone stands in.
   */
  timezone?: string;
  /** A newly reported zone waiting out the sticky window before it is adopted. */
  timezoneCandidate?: { zone: string; since: string };
  lastShot: LastShot | null;
  sessions: SessionSummary[];
  checkins: Checkin[];
  /** Recorded daily check-in calls (transcript + recap), newest first. */
  checkinCalls?: CheckinCall[];
  signals: JudgmentSignals;
  /** Cost/tokens split by Claude model — populated from the session_summaries payload. */
  models?: ModelUsage[];
  privateSessionCount?: number;
  privateTotalCostUsd?: number;
  /**
   * Project names to keep out of this member's snapshot, lowercased. Sessions
   * are merged by id on every sync and the desktop resends its whole
   * since-historyFrom series on the first heartbeat of a run, so a one-off
   * delete would reappear minutes later. Ingestion drops matching sessions
   * against this list, which makes a purge stick. Set by `pnpm rope:purge`.
   */
  excludedProjects?: string[];
  /**
   * Fingerprint of the `forgetSessionIds` list this snapshot has already been
   * purged against (SYNC-PROTOCOL.md §5). A hash, never the ids: every manager
   * reads this document, and a list of the sessions someone chose to hide is not
   * theirs to have.
   *
   * It exists because the list rides EVERY batch, so it is the only way to tell
   * "the member just marked something private" from "the same list again, three
   * minutes later" — and the purge it gates cannot be matched by id. A progress
   * story is prose with no citation, so retraction means dropping it and letting
   * it regenerate; doing that on every batch would delete the replacement as
   * fast as the member's machine wrote it.
   */
  forgetHash?: string;
}

/**
 * A generated Individual Progress Story — a manager-facing narrative summary of
 * one member over a chosen time window. Generated server-side (the AI key never
 * leaves the server) and cached so re-views don't re-bill. pk = memberId.
 */
export interface ProgressStory {
  id: string;
  memberId: string;
  /** The user (manager/admin) whose request generated this story. */
  generatedByUserId: string;
  /** Inclusive window start (ISO) the evidence was filtered to. */
  windowFrom: string;
  /** Window end (ISO) — the generation time when open-ended. */
  windowTo: string;
  /** Human label for the window shown in the UI (e.g. "This Week"). */
  windowLabel?: string;
  /** The 150–250 word narrative. */
  narrative: string;
  /** Model that produced it, for auditability. */
  model: string;
  /** Counts of the evidence that fed the prompt (not the evidence itself). */
  evidence?: { sessions: number; checkins: number; checkinCalls: number };
  createdAt: string;
}

/**
 * Where a work item stands. `blocked` is the only status that carries an
 * obligation for the manager, which is why it gets its own field rather than
 * being inferred from prose.
 */
export type WorkItemStatus = 'shipped' | 'in_progress' | 'blocked';

/** 1–5, low to high. Ordinal labels, never averaged into a single figure. */
export type RubricScore = 1 | 2 | 3 | 4 | 5;

/**
 * How cleanly the item was solved. Kept alongside the numeric score because the
 * word is what a manager acts on — "still churning" starts a conversation, "2"
 * does not.
 */
export type ExecutionLabel = 'clean solve' | 'solid' | 'hard-won' | 'still churning' | 'stalled';

/**
 * The scoring attached to one work item.
 *
 * `rationale` is required by design: a bare number on someone's work reads as an
 * accusation, and a manager can't audit a score they can't see the reasoning
 * for. There is deliberately no combined/overall score — averaging the three
 * axes destroys the only thing that makes them actionable.
 */
/**
 * When a stretch of work last ran, at the only resolution a manager view is
 * allowed to show.
 *
 * Three bands, never a clock time. The rule against hourly granularity exists
 * so this never becomes a presence signal, and there is deliberately no evening
 * or night band: work before 08:00 or after 18:00 clamps to the nearest one, so
 * "they were up at 2am" is not a thing this product can say.
 */
export type DayBand = 'morning' | 'midday' | 'afternoon';

/** How a stretch of work ended. Never stored without `outcomeReason`. */
export type BlockOutcome = 'landed' | 'progressed' | 'stuck' | 'switched';

/**
 * One stretch of work on the day spine — a session, placed on the local day of
 * its LAST activity.
 *
 * Last activity, not first, for the same reason the history floor keys on it:
 * Claude Code sessions routinely span weeks, so a session opened in May and
 * still being worked in July belongs on a July dot. Each session appears
 * exactly once; one that started earlier carries `spanning`.
 *
 * Everything factual here is the server's: the id, which sessions it covers,
 * the project, the day, the band, the token count. The model supplies prose
 * and an outcome, and echoes the id back.
 */
export interface WorkBlock {
  id: string;
  sessionIds: string[];
  project: string;
  band: DayBand;
  /** First activity predates this day — rendered as "continued from earlier". */
  spanning: boolean;
  /** For a spanning block, the local date the session actually began — so a
   *  manager can tell "continued since 7 Apr" from "continued since yesterday".
   *  Without it, four months of work and one overnight read identically. */
  since?: string;
  effort: { tokens: number };
  /** ≤14 words: what this stretch was about. */
  headline: string;
  /** 2-5 specific lines. This is where the detail lives. */
  bullets: string[];
  /** What was actually being built, in a sentence or two of real prose. */
  detail?: string;
  outcome: BlockOutcome;
  /** Required. An outcome without a reason is as worthless as a score without one. */
  outcomeReason: string;
  /** Which report items came out of this block. */
  itemIds: string[];
}

/**
 * One day of the spine.
 *
 * `effort` comes from the member's `dailyTrail`, NOT from summing the blocks:
 * a session spanning three days would otherwise count its whole token total
 * into each of them, and the server cannot split a session across days because
 * it has no sub-session timestamps. Narrative from sessions, arithmetic from
 * the trail, and the two never mix.
 */
export interface WorkDay {
  /** YYYY-MM-DD in the ORG's timezone. */
  date: string;
  effort: { tokens: number; words?: number };
  /** 1-2 sentences: what this day was about, read before the blocks under it. */
  summary?: string;
  blocks: WorkBlock[];
}

export interface WorkItemRubric {
  /** How hard it was to build: 1 mechanical → 5 architectural. */
  complexity: RubricScore;
  /** What it changes for the product or the team: 1 cosmetic → 5 critical path. */
  impact: RubricScore;
  /** How cleanly it was solved: 1 stalled → 5 clean solve. */
  execution: RubricScore;
  executionLabel: ExecutionLabel;
  /** One line citing the evidence behind these scores. Never empty. */
  rationale: string;
}

/**
 * One unit of work a manager would recognise as a thing — "moved tenant scoping
 * into the repository layer", not "worked on auth". Items are derived from
 * sessions and check-ins, and always carry the session ids they came from so
 * every claim can be checked against the underlying activity.
 */
export interface WorkItem {
  /** Stable within a report; used for cross-referencing, not persisted elsewhere. */
  id: string;
  title: string;
  project: string;
  status: WorkItemStatus;
  /** 2–4 specific, evidence-grounded lines. */
  bullets: string[];
  rubric: WorkItemRubric;
  /**
   * The receipts — what the UI links to so a manager can verify the claim.
   *
   * `costUsd` and `tokens` are SUMMED SERVER-SIDE from the cited sessions. They
   * used to be read straight out of the model's reply, which meant every money
   * figure a manager saw — and everything built on it: spend-by-impact, the
   * churning-project detector, the scoping reference — rested on a number the
   * model had guessed. Same rule as the project name and the item's owner: if
   * the server knows it, the server says it.
   */
  evidence: {
    sessionIds: string[];
    /** Which blocks of the day spine this item came out of. */
    blockIds?: string[];
    costUsd: number;
    tokens?: number;
    files: number;
    commands: number;
  };
  /** Present only when status is 'blocked'. The member's own words, plus the way out. */
  blocker?: {
    text: string;
    since: string;
    suggestedAction?: string;
  };
}

/**
 * A structured work report for one member over one window — the successor to
 * ProgressStory's single paragraph. Cached per (member, windowFrom) exactly like
 * a story, and generated the same way: on the member's own machine, from a
 * server-owned prompt.
 */
export interface WorkReport {
  id: string;
  memberId: string;
  windowFrom: string;
  windowTo: string;
  windowLabel?: string;
  /**
   * Read-time decorations, attached by getReport and never stored: the zone
   * whose clock defined this window, the business date it covers, and whether
   * this is the most recent FINISHED period standing in for one whose report
   * isn't written yet. They let a client name the day it is showing.
   */
  windowTz?: string;
  windowDate?: string;
  latest?: boolean;
  /** The one-paragraph read-this-first summary that opens the report. */
  headline: string;
  items: WorkItem[];
  /**
   * The day spine — what happened, in the order it happened. Optional so every
   * report stored before this existed still renders; the UI falls back to the
   * flat item list when it is absent.
   *
   * Note there is deliberately no per-report spend total. A stored, first-class
   * money figure on a member-keyed artifact is exactly what "cost never appears
   * beside a name" exists to prevent — the consumers that need money read it
   * per item, off the work it bought.
   */
  days?: WorkDay[];
  model: string;
  /** Which machine produced it — a member device, or the server fallback. */
  source: 'device' | 'server';
  evidence?: { sessions: number; checkins: number; checkinCalls: number };
  createdAt: string;
}

/** Something that needs the manager, ranked so the top of the list is the next action. */
export interface TeamNeed {
  /** blocker: someone is stuck. collision: two people building the same thing.
   *  churn: spend accumulating with nothing shipped. */
  kind: 'blocker' | 'collision' | 'churn';
  severity: 'high' | 'medium';
  /** How long it has been true, in hours — drives the ranking and the age pill. */
  ageHours: number;
  text: string;
  /** The smallest thing the manager can do about it. */
  action: string;
  /** Who it concerns. Used to link through, never to rank people. */
  memberIds: string[];
}

/** An item in the digest, stamped with whose it is. */
export interface TeamDigestItem extends WorkItem {
  memberId: string;
  memberName: string;
}

/**
 * The team digest — one org-wide report per window.
 *
 * Every item here is RE-SCORED in a single pass by one grader, because member
 * reports are scored by each member's own Claude and those scores are not
 * calibrated against each other. Comparing them across people without
 * re-scoring would be meaningless.
 *
 * Generated on a manager/admin device when one is running, and by the server
 * otherwise — `source` records which, and `createdAt` lets the UI be honest
 * about how fresh it is.
 */
export interface TeamDigest {
  id: string;
  orgId: string;
  windowFrom: string;
  windowTo: string;
  windowLabel?: string;
  /** The paragraph a manager reads before anything else. */
  headline: string;
  /** Ranked; the first entry is what to do next. */
  needs: TeamNeed[];
  items: TeamDigestItem[];
  /** Cost bucketed by what it produced. Never broken down per person. */
  spendByImpact: {
    high: number;
    medium: number;
    low: number;
    /** Spend on items flagged as churning — the bucket worth a conversation. */
    churn: number;
  };
  projects: {
    name: string;
    costUsd: number;
    memberIds: string[];
    shipped: number;
    trend: 'converging' | 'steady' | 'churning';
  }[];
  /** Members whose reports fed this digest — lets the UI say who was missing. */
  coveredMemberIds: string[];
  model: string;
  source: 'device' | 'server';
  /** The device/user that produced it, for auditability. */
  generatedByUserId: string;
  createdAt: string;
}

/**
 * A pattern the server found in the stored reports — not a model judgement.
 * Every one of these is arithmetic over structured data, so it is always
 * current, costs nothing, and cannot be invented.
 */
export interface TeamInsight {
  kind:
    | 'aging-blocker'
    | 'repeat-blocker'
    | 'quiet-risk'
    | 'coverage-gap'
    | 'systemic-churn'
    | 'fragmentation'
    | 'concentration'
    | 'ramping'
    | 'model-fit'
    | 'knowledge-spread'
    | 'unacknowledged-win';
  /** Stable across regenerations, so "handled" sticks to the finding not the wording. */
  key: string;
  severity: 'high' | 'medium';
  title: string;
  detail: string;
  /** The smallest thing the manager can do about it. */
  action: string;
  memberIds: string[];
  ageHours?: number;
}

/**
 * The computed layer over a digest: what the numbers say, how they moved, and
 * whether the manager can safely skip the page today.
 */
export interface TeamInsights {
  insights: TeamInsight[];
  deltas: {
    shipped: number;
    spend: number;
    blocked: number;
    churnSpend: number;
    /** False when there is no comparable prior window to measure against. */
    hasPrevious: boolean;
    shippedPrev?: number;
    spendPrev?: number;
    blockedPrev?: number;
    churnSpendPrev?: number;
  };
  /**
   * How long blockers take to clear — the one figure here that measures the
   * manager rather than the team, which is exactly why it belongs.
   */
  clearTime: {
    cleared: number;
    medianHours?: number;
    priorMedianHours?: number;
  };
  /**
   * What shipped work of each difficulty has historically cost. Turns the rubric
   * into an estimating aid instead of only a retrospective judgement.
   */
  scoping: { complexity: number; shipped: number; medianCostUsd: number }[];
  /** Nothing needs the manager. Only trustworthy if the detectors are quiet. */
  allClear: boolean;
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

/**
 * Everything a manager wants in front of them for a 1:1 — built from the
 * member's own words rather than from charts about them.
 */
export interface OneOnOnePrep {
  id: string;
  memberId: string;
  windowFrom: string;
  windowLabel?: string;
  /** What to open with. */
  opener: string;
  /** Specific things worth recognising, in the manager's own reading. */
  wins: string[];
  /** Where they are stuck, in their words. */
  blockers: string[];
  /** Open questions where the signals and their check-ins diverge. */
  questions: string[];
  model: string;
  source: 'device' | 'server';
  createdAt: string;
}

export interface Anchor {
  sessionId: string;
  devId: string;
  title: string;
  project: string;
  costUsd: number;
  structure: string;
  adoptedBy: string[];
}

export interface Rollup {
  memberCount: number;
  activeNow: number;
  idle: number;
  away: number;
  today: { cost: number; tokens: number; requests: number; prompts: number };
  week: { cost: number; tokens: number };
}

export interface TeamSnapshot {
  protocol: string;
  generatedAt: string;
  rollup: Rollup;
  team: Record<string, DevSnapshot>;
  anchors: Anchor[];
}

/** How long a device is considered "active" vs "idle" vs "away" since last activity. */
export const ACTIVE_WINDOW_MS = 10 * 60_000;
export const IDLE_WINDOW_MS = 2 * 60 * 60_000;

/** Clock-skew / replay window for sync envelopes (SYNC-PROTOCOL.md §4). */
export const MAX_ISSUED_AT_SKEW_MS = 5 * 60_000;

/** How many recent sessions/checkins/trail points a DevSnapshot keeps inline.
 *  Sessions raised 20 → 50 → 75 so the Progress Story reaches further back and
 *  the longer windows (This Month vs Quarter) have a chance to differ instead of
 *  showing the same slice (avg ~1.3 KB/session ≈ 98 KB in the snapshot doc,
 *  comfortably within a single JSONB row).
 *  Note: this also grows the team-snapshot payload (cap × members). */
export const MAX_SESSIONS_KEPT = 75;
export const MAX_CHECKINS_KEPT = 20;
export const MAX_CHECKIN_CALLS_KEPT = 20;
/**
 * Ids one `session_summaries` body may name for deletion (SYNC-PROTOCOL.md §5).
 * Deliberately far above any plausible private-session count: the client sends
 * the same sorted list every batch, so an id past the cap would never be
 * honoured on any of them — this bounds a pathological payload, it is not a
 * limit the product is expected to reach.
 */
export const MAX_FORGET_SESSION_IDS = 2000;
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
