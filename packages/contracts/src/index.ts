/**
 * Client-facing wire types for the ropeteam module — the shapes the desktop
 * app syncs up and the manager dashboard reads back. Shared verbatim between
 * the api and the web so the two ends cannot drift. Server-only types
 * (devices, sync envelopes, events, enrollment) stay in the api's
 * ropeteam.types.ts.
 */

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

/**
 * Tier 1½ work detail — synced only when the org turns on `workDetail`.
 * Paths are repo-relative for files under the session's own repo root;
 * anything outside the repo is reduced to its basename before it leaves
 * the machine. Edits and reads are kept apart because only edits count
 * as working an area — reading isn't colliding.
 */
export interface SessionFiles {
  edited: string[];
  read: string[];
}

/**
 * One conversation turn (Tier 2) — the ruled wire shape {uuid, ts, role, text}.
 * Text includes code as it appears in the conversation, secrets redacted at
 * the source; thinking blocks, tool inputs/outputs and non-text content are
 * never serialized. `uuid` is the JSONL entry id — the server upserts
 * idempotently by it, so client cursors are an optimization, not correctness.
 */
export interface TranscriptTurn {
  uuid: string;
  ts: string;
  role: 'user' | 'assistant';
  text: string;
}

/**
 * One commit a session landed — METADATA ONLY.
 *
 * Deliberately no message, no diff, no file list and no stats. Ropeteam records
 * that a commit exists and where to find it; a collaborator inspects it by
 * running `git show <sha>` against THEIR OWN clone, so source code never travels
 * through Ropeteam for this feature. The commit message is excluded for the same
 * reason patch bodies are: it is free text a member never reviewed for sharing.
 */
export interface CommitRef {
  /** Full 40-char SHA. The only thing a collaborator needs to look it up. */
  sha: string;
  /** Branch the commit was made on, when it could be read. */
  branch?: string;
  /** Origin URL, credentials stripped — lets a reader tell "same repo" from "a fork". */
  remote?: string;
  /** Commit timestamp, ISO. */
  at: string;
}

/**
 * The SHAPE of a session's uncommitted work — counts, never content.
 *
 * The deliberate alternative to session patches. Live overlap already tells a
 * collaborator that a collision exists; this tells them how big it is, so they
 * can distinguish a typo fix from a rewrite without any source code being
 * uploaded, stored or transmitted. `--numstat` produces counts and paths only,
 * so there is no diff text anywhere in this path.
 *
 * Ships only under the org's `workDetail` knob — the same gate as the file sets
 * it describes, and the same category of data. Untracked files are COUNTED and
 * never named: that is where `.env` and key material live.
 */
export interface UncommittedShape {
  /** Per file, narrowed to files the session itself reports as edited. */
  files: { path: string; added: number; removed: number; binary?: boolean }[];
  added: number;
  removed: number;
  /** How many untracked files exist. Never which. */
  untracked: number;
  /** When the working tree was measured, ISO. */
  at: string;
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
  /** Tier 1½ file sets — absent unless the org opted in. */
  files?: SessionFiles;
  /** The session ran `git commit` — the evidence behind "landed". */
  committed?: boolean;
  /** Commits this session landed — metadata only, see {@link CommitRef}. */
  commits?: CommitRef[];
  /** Uncommitted work, as counts only — see {@link UncommittedShape}. */
  uncommitted?: UncommittedShape;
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
  /** Project-doc generator health, same shape — reported on the heartbeat. */
  docGen?: {
    /** Whether a Claude binary was located on the member's machine. */
    binary: 'found' | 'missing';
    /** Epoch ms of the last proactive step (0 = never run). */
    lastAt: number;
    /** The (projectKey:kind) that step targeted. */
    lastTarget: string;
    /** Its outcome: 'ok' | 'covered' | a skip reason | 'err:<reason>'. */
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
   * The member's own project→org assignment, lowercased — projects their
   * device says belong to another org (or to no org). REPLACED wholesale on
   * every session_summaries batch that carries the field, so reverting an
   * assignment clears it here too instead of refusing the project forever.
   * Kept apart from excludedProjects, which only an admin purge writes.
   */
  memberExcludedProjects?: string[];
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

/** Which of a project's two living documents this is. */
export type ProjectDocKind = 'prd' | 'decisions';

/**
 * The PRD's section skeleton is server-owned: the server hands the model these
 * sections and the model fills prose into them, the same division of labour as
 * the day spine. Keys are persisted inside stored docs — add freely, never
 * rename.
 */
export type PrdSectionKey =
  | 'overview'
  | 'problem_goal'
  | 'current_state'
  | 'requirements_scope'
  | 'out_of_scope'
  | 'open_questions';

/** The fixed skeleton, in render order. Titles are the on-screen headings. */
export const PRD_SECTIONS: readonly { key: PrdSectionKey; title: string }[] = [
  { key: 'overview', title: 'Overview' },
  { key: 'problem_goal', title: 'Problem & goal' },
  { key: 'current_state', title: 'Current state' },
  { key: 'requirements_scope', title: 'Requirements & scope' },
  { key: 'out_of_scope', title: 'Out of scope' },
  { key: 'open_questions', title: 'Open questions' },
] as const;

/**
 * How well the evidence supports what a section says.
 *
 * Exists because a generated document reads with exactly the same confidence
 * whether it is describing something that happened or something the model
 * inferred. The acceptance audit caught a PRD stating that session patches were
 * "implemented and verified" when no such code existed anywhere in the
 * repository — written in the same flat, authoritative register as the sections
 * that were true.
 *
 *  · `observed` — the evidence contains sessions that landed commits for this.
 *                 Only this grade may assert that something is done.
 *  · `inferred` — a reasonable reading of the evidence, but not witnessed.
 *  · `unknown`  — the evidence does not cover this. Better empty than padded.
 */
export type PrdConfidence = 'observed' | 'inferred' | 'unknown';

export interface PrdSection {
  key: PrdSectionKey;
  title: string;
  body: string;
  /** Absent on revisions written before grading existed; treat as `inferred`. */
  confidence?: PrdConfidence;
}

/**
 * One decision in a project's decision log. Entries are append-only: a
 * regeneration may add entries but the server never lets it rewrite or delete
 * a stored one — a decision log that can quietly rewrite its past is worthless.
 */
export interface DecisionEntry {
  /** Local date (YYYY-MM-DD) the decision was made, best known. */
  date: string;
  title: string;
  detail: string;
  /** Sessions the decision came out of. Retraction prunes these. */
  sessionIds: string[];
}

/**
 * An AI-maintained living document for one project — a PRD or a decision log.
 * An org artifact like the digest (pk = orgId), revised in place as work lands:
 * generated on a project member's own machine when one is running, by the
 * server otherwise. Every regeneration resets `status` to draft — a human
 * sign-off applies to the revision that was read, not to whatever the model
 * writes next.
 */
export interface ProjectDoc {
  id: string;
  projectKey: string;
  projectName: string;
  kind: ProjectDocKind;
  /** Bumped on every accepted regeneration. */
  rev: number;
  /** kind 'prd' only — the filled skeleton, in PRD_SECTIONS order. */
  sections?: PrdSection[];
  /** kind 'decisions' only — append-only, oldest first. */
  entries?: DecisionEntry[];
  /** One model-written line per revision, newest last. Capped. */
  changeNotes: string[];
  /** Sessions whose evidence fed the current revision — what retraction prunes. */
  citedSessionIds?: string[];
  model: string;
  /** Which machine produced it — a member device, or the server fallback. */
  source: 'device' | 'server';
  /** Draft until a human marks it reviewed; any regeneration resets to draft. */
  status: 'draft' | 'reviewed';
  reviewedBy?: string;
  reviewedAt?: string;
  /** Set by retraction when cited work was forgotten — regenerate at the next chance. */
  stale?: boolean;
  createdAt: string;
  updatedAt: string;
}

/**
 * Project-scoped collaboration access — one row per (project, member).
 *
 * Deliberately SEPARATE from `RopeProject.members`, which is a record of touch
 * recomputed from synced sessions and pruned when someone stops working: a
 * grant written there would be deleted on the grantee's next sync. This is the
 * grant, and it is the only thing that widens project visibility.
 */
export type ProjectAccessStatus =
  /** The project invited the member; awaiting THEIR answer. */
  | 'pending'
  /**
   * The member asked the project; awaiting an APPROVER's answer.
   *
   * Deliberately a separate status rather than a reuse of `pending`. The two
   * are waiting on opposite people, and every door that reads a grant has to
   * know which — `respond()` is the invitee answering an invitation and must
   * never let a requester approve their own request. A `requested` row opens
   * nothing: `assertReadable` accepts `active` and nothing else.
   */
  | 'requested'
  | 'active'
  | 'revoked'
  | 'declined';

/**
 * What a grant opens. Additive on purpose: a grant issued before a scope
 * existed must never start opening it retroactively. Today `docs` is the only
 * member — transcripts, screenshots, patches and DMs are NOT reachable through
 * a project grant, and adding one here is a deliberate product decision.
 */
export type ProjectAccessScope = 'docs';

export interface ProjectAccess {
  /** `${projectKey}:${memberId}` — one row per pair, upserted. */
  id: string;
  /** The CANONICAL registry key, never a raw observed name. */
  projectKey: string;
  projectName?: string;
  /** The collaborator being granted access. */
  memberId: string;
  status: ProjectAccessStatus;
  scopes: ProjectAccessScope[];
  /** Who issued the invitation — a project member or org staff. */
  invitedBy: string;
  invitedAt: string;
  /** When the invitee accepted or declined. */
  respondedAt?: string;
  revokedBy?: string;
  revokedAt?: string;
  /** Optional note from the inviter, shown to the invitee. */
  note?: string;
  createdAt: string;
  updatedAt: string;
}

/**
 * One project as it appears in a discovery listing.
 *
 * Two tiers, and the difference is the whole point. `mine` describes a project
 * the caller may actually read; `discoverable` describes one they may only ask
 * about. The shape is identical so a client cannot accidentally render one as
 * the other, and it carries nothing beyond identity and size — no docs, no
 * decisions, no file history, no member names.
 */
export interface ProjectListing {
  key: string;
  name: string;
  /** How many people are on the derived roster. A size, never a list. */
  memberCount: number;
  /**
   * Why this project is listed:
   *  · `member`       — on the roster in their own right
   *  · `collaborator` — holds an active grant
   *  · `staff`        — org owner/admin, sees everything
   *  · `discoverable` — NO access; listed only so it can be requested
   */
  via: 'member' | 'collaborator' | 'staff' | 'discoverable';
  /** True only for `via: 'discoverable'` — nothing here is readable yet. */
  requestable: boolean;
  /** Set when the caller already has a grant row, so a client can say so. */
  accessStatus?: ProjectAccessStatus;
  lastActiveAt?: string;
}

/** One row of the collaborators panel — a grant plus the person it names. */
export interface ProjectCollaborator {
  memberId: string;
  name: string;
  email: string;
  status: ProjectAccessStatus;
  scopes: ProjectAccessScope[];
  invitedBy: string;
  invitedAt: string;
  respondedAt?: string;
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
    | 'collision'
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

/** How many recent sessions/checkins/trail points a DevSnapshot keeps inline.
 *  Sessions raised 20 → 50 → 75 so the Progress Story reaches further back and
 *  the longer windows (This Month vs Quarter) have a chance to differ instead of
 *  showing the same slice (avg ~1.3 KB/session ≈ 98 KB in the snapshot doc,
 *  comfortably within a single JSONB row).
 *  Note: this also grows the team-snapshot payload (cap × members). */
export const MAX_SESSIONS_KEPT = 75;
export const MAX_CHECKINS_KEPT = 20;
export const MAX_CHECKIN_CALLS_KEPT = 20;
