import {
  ForbiddenException,
  Injectable,
  Logger,
  UnprocessableEntityException,
} from '@nestjs/common';
import { RopeteamRepository } from './ropeteam.repository.js';
import { RopeteamService } from './ropeteam.service.js';
import { clipSnapshotToFloor, historyFloorMsFrom } from './history-floor.js';
import { ReportLlmClient } from './report-llm.client.js';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { REPORT_EVENTS, type DigestSavedEvent } from './report.events.js';
import { ROPETEAM_EVENTS, type UnblockMatchedEvent } from './ropeteam.events.js';
import { matchUnblocks } from './unblock-match.js';
import { MembershipsRepository } from '../orgs/memberships.repository.js';
import { TeamsService } from '../teams/teams.service.js';
import { AppConfigService } from '../config/config.service.js';
import { UsersService } from '../users/users.service.js';
import { callerIsOrgStaff } from '../teams/org-staff.js';
import { currentOrgContextOrNull, currentOrgId } from '../../common/context/org-context.js';
import { OrgsRepository } from '../orgs/orgs.repository.js';
import { digestWindowFrom, previousDigestWindowFrom } from './digest-window.js';
import {
  previousReportWindow,
  resolveReportWindow,
  type ResolvedReportWindow,
} from './report-window.js';
import { buildDaySpine } from './day-spine.js';
import type { OrgRole } from '../orgs/orgs.types.js';
import { buildInsights, buildOnePager, insightNeedsNobody } from './insights.js';
import { canonicalizerFrom } from './project-registry.js';
import { areaFingerprints, pairwiseOverlap } from './work-overlap.js';
import { displayNameFrom } from './display-name.js';
import type {
  Checkin,
  DevSnapshot,
  ExecutionLabel,
  ManagerAdjustment,
  OneOnOnePrep,
  RubricScore,
  SessionSummary,
  TeamDigest,
  TeamDigestItem,
  TeamInsights,
  TeamNeed,
  WorkItem,
  WorkBlock,
  WorkDay,
  WorkItemStatus,
  WorkReport,
} from './ropeteam.types.js';

export interface ReportWindow {
  from?: string;
  to?: string;
  label?: string;
  /** The business date being asked about (YYYY-MM-DD) — see report-window.ts. */
  date?: string;
}

/**
 * What the member's desktop should do about their report for this window.
 * A union rather than thrown errors, so the device's proactive loop treats
 * "nothing to do" as a quiet skip — same contract as StoryPreparation.
 */
export type ReportPreparation =
  | {
      status: 'ok';
      prompt: string;
      model: string;
      from: string;
      to: string;
      windowLabel?: string;
      evidence: { sessions: number; checkins: number; checkinCalls: number };
    }
  | { status: 'up_to_date'; report: WorkReport }
  | { status: 'insufficient' };

/**
 * Same contract for a 1:1 prep card. The server picks WHICH member needs one, so
 * the device never has to know the roster or who the manager may see.
 */
export type PrepPreparation =
  | {
      status: 'ok';
      memberId: string;
      prompt: string;
      model: string;
      from: string;
      to: string;
      windowLabel?: string;
    }
  | { status: 'up_to_date' }
  | { status: 'insufficient' };

/** Same contract for the team digest, prepared only for manager/admin devices. */
export type DigestPreparation =
  | {
      status: 'ok';
      prompt: string;
      model: string;
      from: string;
      to: string;
      windowLabel?: string;
      coveredMemberIds: string[];
    }
  | { status: 'up_to_date'; digest: TeamDigest }
  | { status: 'insufficient' };

const EPOCH = '1970-01-01T00:00:00.000Z';

/**
 * The start of the window before this one, so week-over-week movement can be
 * measured. Uses the window's own length rather than a fixed step, which keeps
 * it correct for every label the UI offers — and returns EPOCH for the
 * open-ended "All Time" window, which has no predecessor to compare against.
 */
function previousWindowFrom(from: string, to: string): string {
  const fromMs = Date.parse(from);
  const toMs = Date.parse(to);
  if (Number.isNaN(fromMs) || Number.isNaN(toMs) || fromMs <= 0) return EPOCH;
  const span = Math.max(toMs - fromMs, 24 * 60 * 60 * 1000);
  return new Date(fromMs - span).toISOString();
}
const MAX_ITEMS = 24;
const MAX_BULLETS = 6;
const MAX_NEEDS = 12;
/**
 * How many of one member's items the team digest is shown. The digest keeps
 * every item it is given, so this is what stops one large team from producing a
 * reply too long to finish — see DIGEST_MAX_TOKENS.
 */
const MAX_DIGEST_ITEMS_PER_MEMBER = 5;
/**
 * Minimum age before a digest is eligible to be rebuilt. Generation takes
 * minutes and costs real money on the server key, so this is the throttle —
 * see `digestIsStale`.
 */
const MIN_DIGEST_AGE_MS = 15 * 60_000;

/**
 * A member's OWN report may be grounded by a few excerpts from their OWN stored
 * conversations. How many sessions get one, and the character budget per
 * session and overall — the excerpt door caps the same numbers again, so these
 * only decide how much a report asks for.
 */
const REPORT_EXCERPT_SESSIONS = 5;
const REPORT_EXCERPT_PER_SESSION = 1200;
const REPORT_EXCERPT_TOTAL = 6000;

// A 1:1 prep grounds on the member's recent work the manager may already read —
// tighter than a report, since prep leans on check-ins and only needs the
// excerpts to know what a session was about.
const PREP_EXCERPT_SESSIONS = 3;
const PREP_EXCERPT_PER_SESSION = 800;
const PREP_EXCERPT_TOTAL = 2400;

/**
 * Which sessions the report shows in detail is decided by volume and sub-task
 * count, never by money — spend must not silently choose what work the model is
 * even shown. Lifted to module scope so the excerpt selector ranks identically.
 */
const reportSignificance = (s: SessionSummary): number =>
  (s.tokens?.total || 0) / 1000 + (s.subTasks?.length ?? 0) * 0.25;

/** A window-membership predicate — an undated item stays in (same rule everywhere). */
function inWindowFn(from: string, to: string): (iso?: string) => boolean {
  const fromMs = Date.parse(from);
  const toMs = Date.parse(to);
  return (iso?: string): boolean => {
    if (!iso) return true;
    const t = Date.parse(iso);
    return Number.isNaN(t) ? true : t >= fromMs && t <= toMs;
  };
}

/** The top-N in-window non-private sessions worth an excerpt, most significant first. */
function excerptSessionIds(snap: DevSnapshot, from: string, to: string, limit: number): string[] {
  const inWindow = inWindowFn(from, to);
  return (snap.sessions ?? [])
    .filter((s) => !s.private && inWindow(s.endedAt || s.startedAt))
    .sort((a, b) => reportSignificance(b) - reportSignificance(a))
    .slice(0, limit)
    .map((s) => s.sessionId);
}

const EXECUTION_LABELS: ExecutionLabel[] = [
  'stalled',
  'still churning',
  'hard-won',
  'solid',
  'clean solve',
];

const clampScore = (v: unknown): RubricScore => {
  const n = typeof v === 'number' ? Math.round(v) : Number.NaN;
  if (!Number.isFinite(n)) return 3;
  return Math.min(5, Math.max(1, n)) as RubricScore;
};

const str = (v: unknown, max: number): string =>
  typeof v === 'string' ? v.trim().slice(0, max) : '';

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0);

const asStatus = (v: unknown): WorkItemStatus =>
  v === 'shipped' || v === 'blocked' ? v : 'in_progress';

/** The label must agree with the score — a mismatch would make the UI lie. */
const labelForScore = (score: RubricScore, given: unknown): ExecutionLabel => {
  const canonical = EXECUTION_LABELS[score - 1];
  return typeof given === 'string' && EXECUTION_LABELS.includes(given as ExecutionLabel)
    ? canonical
    : canonical;
};

/**
 * The project an item belongs to, taken from the sessions it cites.
 *
 * Most common wins, because one work item legitimately spans a few sessions and
 * occasionally one of them is a stray in another repo. No sessions cited (or
 * none we still hold) returns empty, and the caller falls back to what the
 * model said.
 */
function projectBySession(
  sessions: readonly { sessionId: string; project?: string }[] | undefined,
): Map<string, string> {
  const map = new Map<string, string>();
  for (const s of sessions ?? []) {
    if (s.sessionId && s.project) map.set(s.sessionId, s.project);
  }
  return map;
}

/**
 * What each session actually cost and consumed — the numbers the SERVER holds.
 *
 * The report used to take `evidence.costUsd` straight from the model's reply.
 * That number then flowed into spend-by-impact, the churning-project detector
 * and the scoping reference, so every money figure a manager read was a guess
 * dressed as arithmetic. Sessions carry the real thing; this is what an item's
 * receipts are summed from.
 */
function metricsBySession(
  sessions: readonly SessionSummary[] | undefined,
): Map<string, { costUsd: number; tokens: number }> {
  const map = new Map<string, { costUsd: number; tokens: number }>();
  for (const s of sessions ?? []) {
    if (!s.sessionId) continue;
    map.set(s.sessionId, {
      costUsd: typeof s.costUsd === 'number' && s.costUsd > 0 ? s.costUsd : 0,
      tokens: typeof s.tokens?.total === 'number' && s.tokens.total > 0 ? s.tokens.total : 0,
    });
  }
  return map;
}

/** Sum the receipts across the sessions an item cites. */
/**
 * Remove any money the model must never see.
 *
 * Fails closed on purpose. The digest prompt states "you are not shown a cost",
 * and enforcing that only where we currently generate text would be true today
 * and false tomorrow: reports written BEFORE the no-cost rule are still stored,
 * and their rubric rationales say things like "seven sub-tasks at $10.15". That
 * history is what kept putting dollar figures into a manager's team story long
 * after the prompt forbade them. Strip at the boundary, so no stored text —
 * however old — can reintroduce it.
 */
function stripMoney(text: string): string {
  return text
    .replace(/\([^)]*[$£€]\s?\d[\d,]*(?:\.\d+)?[^)]*\)/g, '')
    .replace(/\s*(?:at|for|costing|worth|totalling|totaling)\s+[$£€]\s?\d[\d,]*(?:\.\d+)?/gi, '')
    .replace(/[$£€]\s?\d[\d,]*(?:\.\d+)?/g, '')
    .replace(/\b(?:highest|lowest|high|low)-cost\b/gi, 'largest')
    .replace(/\s{2,}/g, ' ')
    .replace(/\s+([,;.])/g, '$1')
    .trim();
}

function receiptsFor(
  sessionIds: string[],
  metrics?: Map<string, { costUsd: number; tokens: number }>,
): { costUsd: number; tokens: number } | null {
  if (!metrics) return null;
  let costUsd = 0;
  let tokens = 0;
  let hit = false;
  for (const id of sessionIds) {
    const m = metrics.get(id);
    if (!m) continue;
    hit = true;
    costUsd += m.costUsd;
    tokens += m.tokens;
  }
  return hit ? { costUsd, tokens } : null;
}

/**
 * Fill the server-built spine with the model's prose.
 *
 * The skeleton is not negotiable: which blocks exist, on which day, in which
 * band, on which project, and their ids are all the server's answer. The model
 * contributes a headline, a few lines, and an outcome — and an id it invented
 * matches nothing and is discarded, the same posture `normalizeItem` takes.
 *
 * A block whose outcome has no reason keeps the outcome but loses the claim to
 * having explained it, exactly as a score cannot be stored without a rationale.
 * A block the model skipped survives with empty prose rather than vanishing —
 * silently dropping a stretch of someone's work is the worse failure.
 */
function mergeSpineProse(
  spine: WorkDay[],
  raw: unknown,
  items: WorkItem[],
  rawDays?: unknown,
): WorkDay[] {
  const daySummary = new Map<string, string>();
  if (Array.isArray(rawDays)) {
    for (const d of rawDays) {
      if (!d || typeof d !== 'object') continue;
      const r = d as Record<string, unknown>;
      const date = str(r.date, 10);
      const summary = str(r.summary, 600);
      if (date && summary) daySummary.set(date, summary);
    }
  }
  const written = new Map<string, Record<string, unknown>>();
  if (Array.isArray(raw)) {
    for (const b of raw) {
      if (!b || typeof b !== 'object') continue;
      const r = b as Record<string, unknown>;
      const id = str(r.id, 20);
      if (id) written.set(id, r);
    }
  }
  const itemsByBlock = new Map<string, string[]>();
  for (const it of items) {
    for (const bid of it.evidence.blockIds ?? []) {
      itemsByBlock.set(bid, [...(itemsByBlock.get(bid) ?? []), it.id]);
    }
  }
  const OUTCOMES = new Set(['landed', 'progressed', 'stuck', 'switched']);

  return spine.map((day) => ({
    ...day,
    ...(daySummary.get(day.date) ? { summary: daySummary.get(day.date) } : {}),
    blocks: day.blocks.map((b) => {
      const w = written.get(b.id) ?? {};
      const outcome = str(w.outcome, 20);
      const reason = str(w.outcomeReason, 300);
      return {
        ...b,
        headline: str(w.headline, 140),
        ...(str(w.detail, 700) ? { detail: str(w.detail, 700) } : {}),
        bullets: Array.isArray(w.bullets)
          ? w.bullets
              .map((x) => str(x, 400))
              .filter(Boolean)
              .slice(0, 5)
          : [],
        outcome: (OUTCOMES.has(outcome) ? outcome : 'progressed') as WorkBlock['outcome'],
        outcomeReason: reason,
        itemIds: itemsByBlock.get(b.id) ?? [],
      };
    }),
  }));
}

/**
 * sessionId → the member who actually did it. Session ids are unique across the
 * platform, so a snapshot owning one settles the question of whose work it is.
 */
function memberBySession(snapshots: readonly DevSnapshot[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const s of snapshots) {
    for (const session of s.sessions ?? []) {
      if (session.sessionId) map.set(session.sessionId, s.id);
    }
  }
  return map;
}

/**
 * The member an item belongs to, by majority of the sessions it cites. Empty
 * when nothing resolves, so the caller can decide what to fall back to.
 */
function ownerOf(sessionIds: string[], memberBySession: Map<string, string>): string {
  const tally = new Map<string, number>();
  for (const id of sessionIds) {
    const m = memberBySession.get(id);
    if (m) tally.set(m, (tally.get(m) ?? 0) + 1);
  }
  let best = '';
  let bestN = 0;
  for (const [m, n] of tally) {
    if (n > bestN) {
      best = m;
      bestN = n;
    }
  }
  return best;
}

function projectFor(sessionIds: string[], projectBySession?: Map<string, string>): string {
  if (!projectBySession || sessionIds.length === 0) return '';
  const tally = new Map<string, number>();
  for (const id of sessionIds) {
    const p = projectBySession.get(id);
    if (p) tally.set(p, (tally.get(p) ?? 0) + 1);
  }
  let best = '';
  let bestN = 0;
  for (const [p, n] of tally) {
    if (n > bestN) {
      best = p;
      bestN = n;
    }
  }
  return best;
}

/**
 * Turn whatever the model returned into a WorkItem we are willing to store.
 * Everything is clamped and truncated: this input came from a model running on
 * someone else's machine, so it is treated as untrusted.
 */
function normalizeItem(
  raw: unknown,
  index: number,
  projectBySession?: Map<string, string>,
  metrics?: Map<string, { costUsd: number; tokens: number }>,
): WorkItem | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const title = str(r.title, 140);
  if (!title) return null;
  const rubricRaw = (r.rubric ?? {}) as Record<string, unknown>;
  const execution = clampScore(rubricRaw.execution);
  const evidenceRaw = (r.evidence ?? {}) as Record<string, unknown>;
  const status = asStatus(r.status);
  const blockerRaw = (r.blocker ?? null) as Record<string, unknown> | null;

  const sessionIds = Array.isArray(evidenceRaw.sessionIds)
    ? evidenceRaw.sessionIds
        .map((s) => str(s, 80))
        .filter(Boolean)
        .slice(0, 40)
    : [];

  const receipts = receiptsFor(sessionIds, metrics);

  const item: WorkItem = {
    id: `i${index + 1}`,
    title,
    // Server-derived, like the arithmetic below it: the project is a fact about
    // the sessions this item cites, not a judgement, so it is resolved from the
    // snapshot rather than taken from the model. The model was already told to
    // copy it verbatim from the evidence and does — which meant a wrong name in
    // the evidence became a wrong name on the chip, and a paraphrase was
    // indistinguishable from the real thing.
    project: projectFor(sessionIds, projectBySession) || str(r.project, 80) || 'unassigned',
    status,
    bullets: Array.isArray(r.bullets)
      ? r.bullets
          .map((b) => str(b, 300))
          .filter(Boolean)
          .slice(0, MAX_BULLETS)
      : [],
    rubric: {
      complexity: clampScore(rubricRaw.complexity),
      impact: clampScore(rubricRaw.impact),
      execution,
      executionLabel: labelForScore(execution, rubricRaw.executionLabel),
      rationale: str(rubricRaw.rationale, 400),
    },
    evidence: {
      sessionIds,
      ...(Array.isArray(evidenceRaw.blockIds)
        ? {
            blockIds: evidenceRaw.blockIds
              .map((b) => str(b, 20))
              .filter(Boolean)
              .slice(0, 40),
          }
        : {}),
      // Summed from the sessions, never read from the reply. The model is not
      // shown a dollar figure at all now, so anything it claimed here would be
      // invention on top of invention.
      costUsd: Number((receipts?.costUsd ?? num(evidenceRaw.costUsd)).toFixed(2)),
      ...(receipts ? { tokens: receipts.tokens } : {}),
      files: Math.floor(num(evidenceRaw.files)),
      commands: Math.floor(num(evidenceRaw.commands)),
    },
  };

  // A blocker only means anything on a blocked item, and only with real text.
  if (status === 'blocked' && blockerRaw) {
    const text = str(blockerRaw.text, 400);
    if (text) {
      item.blocker = {
        text,
        since: str(blockerRaw.since, 40) || new Date().toISOString(),
        ...(str(blockerRaw.suggestedAction, 300)
          ? { suggestedAction: str(blockerRaw.suggestedAction, 300) }
          : {}),
      };
    }
  }
  return item;
}

function normalizeItems(
  raw: unknown,
  projectBySession?: Map<string, string>,
  metrics?: Map<string, { costUsd: number; tokens: number }>,
): WorkItem[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .slice(0, MAX_ITEMS)
    .map((r, i) => normalizeItem(r, i, projectBySession, metrics))
    .filter((i): i is WorkItem => i !== null);
}

function normalizeNeeds(raw: unknown): TeamNeed[] {
  if (!Array.isArray(raw)) return [];
  return (
    raw
      .slice(0, MAX_NEEDS)
      .map((n): TeamNeed | null => {
        if (!n || typeof n !== 'object') return null;
        const r = n as Record<string, unknown>;
        const text = str(r.text, 400);
        if (!text) return null;
        const kind = r.kind === 'collision' || r.kind === 'churn' ? r.kind : 'blocker';
        return {
          kind,
          severity: r.severity === 'medium' ? 'medium' : 'high',
          ageHours: Math.max(0, Math.floor(num(r.ageHours))),
          text,
          action: str(r.action, 300),
          memberIds: Array.isArray(r.memberIds)
            ? r.memberIds
                .map((m) => str(m, 80))
                .filter(Boolean)
                .slice(0, 12)
            : [],
        };
      })
      .filter((n): n is TeamNeed => n !== null)
      // Highest severity first, then oldest — the top of this list is the next action.
      .sort((a, b) => {
        if (a.severity !== b.severity) return a.severity === 'high' ? -1 : 1;
        return b.ageHours - a.ageHours;
      })
  );
}

/** Newer activity than the artifact means it no longer reflects the work. */
function hasActivitySince(createdAt: string, snap: DevSnapshot): boolean {
  const last = snap.lastActivity ? Date.parse(snap.lastActivity) : NaN;
  const made = Date.parse(createdAt);
  if (Number.isNaN(last) || Number.isNaN(made)) return false;
  return last > made;
}

/**
 * Staleness, scoped to the window. Activity after a span ENDED cannot change
 * a finished window's report — without this, every read of Yesterday would
 * regenerate a completed day for as long as its member keeps working.
 */
function windowIsStale(createdAt: string, snap: DevSnapshot, win: ResolvedReportWindow): boolean {
  if (!hasActivitySince(createdAt, snap)) return false;
  if (!win.to) return true;
  const last = snap.lastActivity ? Date.parse(snap.lastActivity) : NaN;
  return Number.isNaN(last) ? false : last < Date.parse(win.to);
}

/**
 * The evidence window's end: a finished span is capped at its own boundary
 * (Yesterday's report must not read today's sessions), a running one at now.
 */
function windowEnd(win: ResolvedReportWindow, requested?: string): string {
  if (win.to && Date.parse(win.to) < Date.now()) return win.to;
  return requested || new Date().toISOString();
}

/**
 * Builds the structured work report for one member, and the team digest that
 * re-scores every member's items on one scale.
 *
 * Both are generated device-first: the server owns the evidence and the prompt,
 * a machine runs the model, and the result is pushed back. The difference is
 * what happens when no machine is available — a member report simply stays as it
 * was, but the digest falls back to server-side generation when a key is
 * configured, because a manager opening Overview on Monday morning cannot
 * depend on whose laptop happens to be awake.
 */
@Injectable()
export class ReportService {
  private readonly logger = new Logger(ReportService.name);
  /** Guards the background server-side digest refresh against pile-up. */
  private digestInFlight = new Set<string>();

  constructor(
    private readonly ropeteam: RopeteamService,
    private readonly repo: RopeteamRepository,
    private readonly llm: ReportLlmClient,
    private readonly teams: TeamsService,
    private readonly orgs: OrgsRepository,
    private readonly events: EventEmitter2,
    private readonly users: UsersService,
    private readonly cfg: AppConfigService,
    private readonly memberships: MembershipsRepository,
  ) {}

  /**
   * Raw snapshots carry the name they froze at creation — and no email at all.
   * Overlay the current User record on each, the same read-time healing
   * getTeamSnapshot does, so a rename shows up here without waiting for the
   * member's next sync.
   */
  private async withCurrentNames(snapshots: DevSnapshot[]): Promise<DevSnapshot[]> {
    // Every consumer of these roster-wide reads (digest insights, prep
    // evidence, attribution maps) sees floored snapshots — raw repo rows kept
    // pre-floor sessions alive for members who stopped syncing.
    const floor = historyFloorMsFrom(
      (process.env.ROPETEAM_HISTORY_FROM ?? '').trim() || this.cfg.ropeteam.historyFrom,
    );
    // Tier-1½ honors the CURRENT knob at read time: an org that turns work
    // detail off stops feeding stored file sets into digests and insights
    // immediately — including for members who never sync again.
    const org = await this.orgs.findById(currentOrgId());
    const workDetailOn = org?.workDetail === true || org?.transcriptSync === true;
    return Promise.all(
      snapshots.map(async (snap) => {
        // Never mutate: with no floor the clip returns the STORED object.
        const floored = clipSnapshotToFloor(snap, floor);
        const clipped = workDetailOn
          ? floored
          : {
              ...floored,
              sessions: floored.sessions.map((s) => (s.files ? { ...s, files: undefined } : s)),
            };
        const user = await this.users.findByIdOrNull(snap.id);
        return user ? { ...clipped, name: user.name ?? user.email, email: user.email } : clipped;
      }),
    );
  }

  /**
   * The bucket THIS org's digest lives in — see `digest-window.ts`.
   *
   * The caller's `from` is deliberately IGNORED. Letting each client name the
   * bucket is the bug: the web sent nothing (so the server used EPOCH), the
   * weekly email used the server's Monday, and a manager's desktop used Monday
   * on that laptop. Napster shows why honouring the client is not enough of a
   * fix either — the org's week starts 00:00 UTC while its team's machines are
   * on IST, so a laptop's "Monday" is 18:30 the day before. One digest per org
   * per week means exactly one authority for when that week began, and it is
   * here.
   *
   * The desktop needs no change to follow: it pushes back whatever `from` this
   * server handed it, so normalizing on the way out lands its free result in
   * the bucket every screen reads.
   *
   * `previous` names the bucket of the week that just closed — still this
   * server's naming, one week back. The weekly email reads it: on a Monday
   * morning the current bucket is hours old and has nothing to say.
   */
  private async digestWindow(week: 'current' | 'previous' = 'current'): Promise<string> {
    const org = await this.orgs.findById(currentOrgId());
    return week === 'previous'
      ? previousDigestWindowFrom(org?.timezone)
      : digestWindowFrom(org?.timezone);
  }

  /**
   * The zone whose clock defines this member's report spans: theirs when a
   * device has reported one, the org's until then (see docs/report-windows.md
   * — worker clock for spans, date for the key, viewer clock for selection).
   */
  private async memberZone(snap: DevSnapshot): Promise<string> {
    return snap.timezone || this.orgTimeZone();
  }

  // ── member work report ────────────────────────────────────────────────────

  /**
   * What the member's own device should do for this window. Authorization and
   * evidence both come from getMemberSnapshot, which throws unless the caller is
   * the member, their team manager, or org staff.
   */
  async prepareReport(
    actorId: string,
    memberId: string,
    window: ReportWindow,
  ): Promise<ReportPreparation> {
    const snap = await this.ropeteam.getMemberSnapshot(actorId, memberId);
    const zone = await this.memberZone(snap);
    const win = resolveReportWindow(window, zone);
    const { from, label } = win;
    const to = windowEnd(win, window.to);

    const cached = await this.repo.getReport(memberId, from, label);
    if (cached && !windowIsStale(cached.createdAt, snap, win)) {
      return { status: 'up_to_date', report: cached };
    }

    const name = displayNameFrom(snap.name, snap.email) || 'This contributor';
    // Own report only: a member's stored conversations ground their OWN
    // narrative and are delivered ONLY to their own machine. A peer- or
    // manager-prepared report gets an empty map, so no one else's turns ever
    // ride into a device prompt — the excerpt door refuses them anyway.
    const excerpts =
      actorId === memberId
        ? await this.ropeteam.getOwnTranscriptExcerpts(
            memberId,
            excerptSessionIds(snap, from, to, REPORT_EXCERPT_SESSIONS),
            { perSession: REPORT_EXCERPT_PER_SESSION, total: REPORT_EXCERPT_TOTAL },
          )
        : new Map<string, string>();
    const { text, counts } = this.buildReportEvidence(snap, name, from, to, zone, excerpts);
    if (counts.sessions === 0 && counts.checkins === 0 && counts.checkinCalls === 0) {
      return { status: 'insufficient' };
    }

    const timeframe = from === EPOCH ? 'all time' : `${from.slice(0, 10)} to ${to.slice(0, 10)}`;
    return {
      status: 'ok',
      prompt: this.llm.buildReportPrompt({
        personName: name,
        timeframe: from === EPOCH ? timeframe : `${label} (${timeframe})`,
        evidence: text,
      }),
      model: this.llm.model,
      from,
      to,
      windowLabel: label,
      evidence: counts,
    };
  }

  /** Store what a device generated. The payload is untrusted and fully normalized. */
  async saveReport(
    actorId: string,
    memberId: string,
    window: ReportWindow,
    payload: unknown,
    model?: string,
    source: 'device' | 'server' = 'device',
  ): Promise<WorkReport> {
    // The snapshot was already being fetched here purely as an authorization
    // check; its sessions are what let us name each item's project ourselves.
    const snap = await this.ropeteam.getMemberSnapshot(actorId, memberId);
    const zone = await this.memberZone(snap);
    const win = resolveReportWindow(window, zone);
    const { from, label } = win;
    const to = windowEnd(win, window.to);
    const body = (payload ?? {}) as Record<string, unknown>;
    const headline = str(body.headline, 2000);
    // Canonical names on the way in: an item citing sessions stored under an
    // old clone name lands under the project entity's current name.
    const canon = canonicalizerFrom(await this.repo.listProjects());
    const items = normalizeItems(
      body.items,
      projectBySession(snap.sessions),
      metricsBySession(snap.sessions),
    ).map((i) => ({ ...i, project: canon(i.project) }));
    // The spine is rebuilt here rather than taken from the reply: days, bands,
    // projects and ids are facts, and the model is only allowed to describe
    // them. A block id it invented matches nothing and is dropped.
    const { spine } = this.buildReportEvidence(snap, '', from, to, zone);
    const days = mergeSpineProse(spine, body.blocks, items, body.days);
    if (!headline && items.length === 0) {
      throw new UnprocessableEntityException('Pushed report has neither a headline nor items.');
    }

    return this.repo.saveReport({
      ...(days.length ? { days } : {}),
      id: `${memberId}:${from}`,
      memberId,
      windowFrom: from,
      windowTo: to,
      windowLabel: label,
      headline,
      items,
      model: str(model, 60) || `${this.llm.model} (member device)`,
      source,
      createdAt: new Date().toISOString(),
    });
  }

  /** The web read. Never generates — returns whatever the last generation produced. */
  async getReport(
    actorId: string,
    memberId: string,
    from: string | undefined,
    window: ReportWindow = {},
  ): Promise<WorkReport | null> {
    const snap = await this.ropeteam.getMemberSnapshot(actorId, memberId);
    const zone = await this.memberZone(snap);
    const resolved = resolveReportWindow({ ...window, from: from ?? window.from }, zone);
    const cached = await this.repo.getReport(memberId, resolved.from, resolved.label);

    // Fall back to the server when the member's own machine hasn't produced one.
    // Progress stories already had this; reports did not, which is why a story
    // could appear while the report above it stayed empty. It also matters for
    // the long game: if generation ever moves off member machines entirely, this
    // is the path that has to already work.
    if (!cached || windowIsStale(cached.createdAt, snap, resolved)) {
      void this.refreshReportInBackground(actorId, memberId, {
        ...window,
        from: resolved.from,
        label: resolved.label,
        date: resolved.date,
      });
    }
    // windowTz/windowDate ride on the response so a client can say WHICH day
    // this is without knowing the member's zone — "Today" in two cities is
    // two different dates, and an unlabeled card reads as a bug.
    if (cached) return { ...cached, windowTz: zone, windowDate: resolved.date };

    // The period is young and its report isn't written yet — serve the most
    // recent finished one, marked as such, rather than a blank panel. Display
    // logic only: the current period's generation was already kicked above.
    const prev = previousReportWindow(resolved, zone);
    const latest = prev ? await this.repo.getReport(memberId, prev.from, prev.label) : null;
    return latest ? { ...latest, windowTz: zone, windowDate: prev?.date, latest: true } : null;
  }

  /**
   * Generate one member's report server-side. Fire-and-forget so a page load
   * never waits on a model call — the next poll picks up the result.
   *
   * No-ops without a key, which is the normal keyless deployment where the
   * member's own machine does this instead.
   */
  private async refreshReportInBackground(
    actorId: string,
    memberId: string,
    window: ReportWindow,
  ): Promise<boolean> {
    if (!this.llm.isConfigured()) return false;
    // The label is part of the key: on a Monday, Today and This Week share a
    // windowFrom and are still two different generations.
    const key = `report:${memberId}:${window.from ?? EPOCH}:${window.label ?? ''}`;
    if (this.digestInFlight.has(key)) return false;
    this.digestInFlight.add(key);
    try {
      const prep = await this.prepareReport(actorId, memberId, window);
      if (prep.status !== 'ok') return false;
      const json = await this.llm.generateJson(prep.prompt, this.llm.reportMaxTokens);
      await this.saveReport(actorId, memberId, window, json, undefined, 'server');
      this.logger.log(`Work report regenerated server-side for ${memberId} (${window.from})`);
      return true;
    } catch (err) {
      // The caller already has whatever was cached; a failed refresh is not their
      // problem and must never surface as an error on the page.
      this.logger.warn(
        `Server-side report refresh failed for ${memberId}: ${err instanceof Error ? err.message : String(err)}`,
      );
      return false;
    } finally {
      this.digestInFlight.delete(key);
    }
  }

  /**
   * The sweep's entry (see report-sweep.service.ts): same generation path a
   * read-miss takes, awaited so the sweep paces itself instead of firing the
   * whole roster at the model at once. The member acts as themself — the sweep
   * holds no reader's scope and must not need one.
   */
  async refreshReportForSweep(memberId: string, window: ReportWindow): Promise<boolean> {
    return this.refreshReportInBackground(memberId, memberId, window);
  }

  // ── team digest ───────────────────────────────────────────────────────────

  /**
   * The manager-facing read, and the place the device-first/server-fallback
   * decision actually lands.
   *
   * It never blocks on generation: the cached digest comes back immediately with
   * its own `createdAt` so the UI can be honest about freshness, and a stale one
   * kicks a background server-side refresh when a key is configured. When no key
   * is set, a manager or admin device produces it on its next tick instead.
   */
  async getDigest(
    actorId: string,
    window: ReportWindow,
    actorRole?: OrgRole,
    week: 'current' | 'previous' = 'current',
  ): Promise<(TeamDigest & TeamInsights) | null> {
    await this.assertCanReadDigest(actorId, actorRole);
    const from = await this.digestWindow(week);
    const cached = await this.repo.getDigest(from);

    // A closed week is read as it stands. Its staleness signal — anyone active
    // since it was written — fires forever once the next week starts, and a
    // rebuild would spend real money restating a week that can no longer change.
    if (week === 'current' && (await this.digestIsStale(cached, actorId, actorRole))) {
      void this.refreshDigestInBackground(actorId, { ...window, from }, actorRole);
    }
    if (!cached) return null;

    // Insights are computed at READ time, never baked into the stored digest:
    // a blocker ages, work goes quiet, and a manager acknowledges a win long
    // after the model last ran. Recomputing costs nothing and is always current.
    const adjustments = await this.repo.listAdjustments();
    const adjusted = this.applyAdjustments(cached, adjustments);
    const rawPrevious = await this.repo.getDigest(previousWindowFrom(from, cached.windowTo));
    const snapshots = await this.withCurrentNames(await this.repo.listAllSnapshots());
    // Item names were baked in at generation time, so a member renamed since
    // then would still read under the old one. Re-resolve from the healed
    // snapshots; the baked string survives only when the member no longer does.
    // Project names heal the same way, through the project entity — otherwise
    // fragmentation and knowledge-spread keep counting one repo as two.
    // Roster entries clip to the history floor like every other read: a
    // member who stopped syncing must not suppress findings forever.
    const rosterFloor = historyFloorMsFrom(
      (process.env.ROPETEAM_HISTORY_FROM ?? '').trim() || this.cfg.ropeteam.historyFrom,
    );
    const projects = (await this.repo.listProjects()).map((p) => ({
      ...p,
      members: p.members.filter(
        (m) => rosterFloor === null || Date.parse(m.lastActiveAt) >= rosterFloor,
      ),
    }));
    const canon = canonicalizerFrom(projects);
    const canonDigest = <T extends TeamDigest>(d: T): T => {
      // Rollup rows written before a fold can collapse to one name — merge
      // them, or one repo renders as two rows and pairs.ts joins on neither.
      const rollup = new Map<string, TeamDigest['projects'][number]>();
      for (const p of d.projects) {
        const name = canon(p.name);
        const cur = rollup.get(name);
        if (!cur) {
          rollup.set(name, { ...p, name });
          continue;
        }
        rollup.set(name, {
          name,
          costUsd: Number((cur.costUsd + p.costUsd).toFixed(2)),
          memberIds: [...new Set([...cur.memberIds, ...p.memberIds])],
          shipped: cur.shipped + p.shipped,
          trend:
            cur.trend === 'churning' || p.trend === 'churning'
              ? 'churning'
              : (cur.costUsd >= p.costUsd ? cur : p).trend,
        });
      }
      return {
        ...d,
        items: d.items.map((i) => ({ ...i, project: canon(i.project) })),
        projects: [...rollup.values()].sort((a, b) => b.costUsd - a.costUsd),
      };
    };
    const previous = rawPrevious ? canonDigest(rawPrevious) : null;
    const healed = canonDigest(adjusted);
    const nameOf = new Map(snapshots.map((s) => [s.id, displayNameFrom(s.name, s.email)]));
    const withOverrides = {
      ...healed,
      items: healed.items.map((i) => {
        const current = nameOf.get(i.memberId);
        return current ? { ...i, memberName: current } : i;
      }),
    };
    const visible = await this.visibleMemberIds(actorId, actorRole);
    const allReports = (await this.repo.listAllReports()).filter(
      (r) => !visible || visible.includes(r.memberId),
    );
    const insights = buildInsights({
      digest: withOverrides,
      previous,
      reports: allReports,
      snapshots,
      projects,
      adjustments,
      acknowledged: new Set(adjustments.filter((a) => a.acknowledgedAt).map((a) => a.itemKey)),
      handled: new Set(adjustments.filter((a) => a.handledAt).map((a) => a.itemKey)),
      // Everyone this actor should be seeing — the gap between this and who
      // actually has a report is itself a finding.
      expectedMemberIds: snapshots
        .map((s) => s.id)
        .filter((id) => !visible || visible.includes(id)),
      // A closed week is read as it stands: without the ceiling, Monday's
      // edits would count as last week's collisions.
      windowToMs: week === 'previous' && cached.windowTo ? Date.parse(cached.windowTo) : undefined,
      now: Date.now(),
    });
    // Insights carry names — and now Tier-1½ file paths — so they scope to
    // the reader like the items below do: a manager who may not see someone
    // must not read a collision about their work either.
    if (visible) {
      insights.insights = insights.insights.filter(
        (i) => !i.memberIds?.length || i.memberIds.every((id) => visible.includes(id)),
      );
      insights.allClear = insights.insights.every(insightNeedsNobody);
    }
    // The stored digest is an ORG artifact — one cache for the whole org — so
    // it carries every member's items. Scope it to THIS reader on the way out:
    // insights were already filtered above, and a manager who may not see
    // someone must not read model-written prose about their work either.
    const scoped = visible
      ? {
          ...withOverrides,
          items: withOverrides.items.filter((i) => !i.memberId || visible.includes(i.memberId)),
          // needs name who is stuck or colliding — scope them like the insights
          // and items, or a team manager reads a blocker about someone off-team.
          needs: (withOverrides.needs ?? []).filter(
            (n) => !n.memberIds?.length || n.memberIds.every((id) => visible.includes(id)),
          ),
          coveredMemberIds: (withOverrides.coveredMemberIds ?? []).filter((id) =>
            visible.includes(id),
          ),
        }
      : withOverrides;
    return { ...scoped, ...insights };
  }

  /**
   * A manager's correction to an item's impact, or their acknowledgement of a
   * win / a handled need. Overrides are applied on read AND fed into later
   * digest prompts, so the rubric drifts toward what this org means by
   * "important" rather than staying at a generic definition.
   */
  async adjustItem(
    actorId: string,
    input: {
      memberId?: string;
      itemTitle?: string;
      /** For insights, which have no single owning item. */
      insightKey?: string;
      /** Which digest window the insight came from, so its blocker can be found. */
      windowFrom?: string;
      impact?: number;
      acknowledge?: boolean;
      handled?: boolean;
      note?: string;
    },
    actorRole?: OrgRole,
  ): Promise<ManagerAdjustment> {
    await this.assertCanReadDigest(actorId, actorRole);
    const itemKey = input.insightKey || `${input.memberId ?? ''}:${input.itemTitle ?? ''}`;
    if (itemKey === ':') {
      throw new UnprocessableEntityException('Nothing identified to adjust.');
    }
    const now = new Date().toISOString();

    // Clearing a blocker is the one adjustment worth measuring, so capture when
    // the blocker actually started — the item stops being blocked afterwards, and
    // without this the duration could never be recovered.
    let blockerSince: string | undefined;
    if (input.handled && itemKey.startsWith('aging-blocker:')) {
      const digest = await this.repo.getDigest(input.windowFrom || EPOCH);
      const match = digest?.items.find((i) => `aging-blocker:${i.memberId}:${i.title}` === itemKey);
      blockerSince = match?.blocker?.since;
    }
    return this.repo.saveAdjustment({
      id: itemKey,
      orgId: currentOrgId(),
      itemKey,
      memberId: input.memberId ?? '',
      itemTitle: input.itemTitle ?? '',
      ...(typeof input.impact === 'number'
        ? { impact: Math.min(5, Math.max(1, Math.round(input.impact))) as RubricScore }
        : {}),
      ...(input.acknowledge ? { acknowledgedAt: now } : {}),
      ...(input.handled ? { handledAt: now } : {}),
      ...(blockerSince ? { blockerSince } : {}),
      ...(input.note ? { note: str(input.note, 400) } : {}),
      adjustedByUserId: actorId,
      updatedAt: now,
    });
  }

  /**
   * The 1:1 prep card. Generated on the SERVER when a key is configured (it is
   * small and a manager wants it on demand, not on someone else's tick), and
   * served from cache otherwise.
   */
  async getPrep(
    actorId: string,
    memberId: string,
    window: ReportWindow,
  ): Promise<OneOnOnePrep | null> {
    const snap = await this.ropeteam.getMemberSnapshot(actorId, memberId);
    const from = window.from || EPOCH;
    const cached = await this.repo.getPrep(memberId, from);
    if (cached && !hasActivitySince(cached.createdAt, snap)) return cached;
    // No key: a manager's own device generates this on its next pass, exactly
    // like the digest. Serve whatever we have rather than nothing.
    if (!this.llm.isConfigured()) return cached;

    const name = displayNameFrom(snap.name, snap.email) || 'This contributor';
    const to = window.to || new Date().toISOString();
    const excerpts = await this.ropeteam.getVisibleTranscriptExcerpts(
      actorId,
      memberId,
      excerptSessionIds(snap, from, to, PREP_EXCERPT_SESSIONS),
      { perSession: PREP_EXCERPT_PER_SESSION, total: PREP_EXCERPT_TOTAL },
      undefined,
      from,
    );
    const { text } = this.buildReportEvidence(
      snap,
      name,
      from,
      to,
      await this.orgTimeZone(),
      excerpts,
    );
    try {
      const json = (await this.llm.generateJson(
        this.llm.buildPrepPrompt({
          personName: name,
          timeframe: window.label ?? `${from.slice(0, 10)} to ${to.slice(0, 10)}`,
          evidence: text,
        }),
        this.llm.prepMaxTokens,
      )) as Record<string, unknown>;
      const list = (v: unknown): string[] =>
        Array.isArray(v)
          ? v
              .map((x) => str(x, 300))
              .filter(Boolean)
              .slice(0, 6)
          : [];
      return this.repo.savePrep({
        id: `${memberId}:${from}`,
        memberId,
        windowFrom: from,
        windowLabel: window.label,
        opener: str(json.opener, 400),
        wins: list(json.wins),
        blockers: list(json.blockers),
        questions: list(json.questions),
        model: this.llm.model,
        source: 'server',
        createdAt: new Date().toISOString(),
      });
    } catch {
      // A prep card is a convenience — never fail the page over it.
      return cached;
    }
  }

  /**
   * Prepare ONE member's 1:1 card for on-device generation, choosing the member
   * whose card is most out of date. The manager's device generates it on their
   * own Claude, exactly like the digest — which is what keeps this feature
   * working with no server key at all.
   *
   * The server picks the target rather than the device asking for a specific
   * person: scoping is a server decision, and a device that names a member is a
   * device choosing what it may see.
   */
  async preparePrep(
    actorId: string,
    window: ReportWindow,
    actorRole?: OrgRole,
  ): Promise<PrepPreparation> {
    await this.assertCanReadDigest(actorId, actorRole);
    const from = window.from || EPOCH;
    const to = window.to || new Date().toISOString();
    const visible = await this.visibleMemberIds(actorId, actorRole);
    const snapshots = (await this.withCurrentNames(await this.repo.listAllSnapshots())).filter(
      (s) => !visible || visible.includes(s.id),
    );

    const inWindow = inWindowFn(from, to);
    for (const snap of snapshots) {
      // A manager does not prep a 1:1 with themselves.
      if (snap.id === actorId) continue;
      const cached = await this.repo.getPrep(snap.id, from);
      if (cached && !hasActivitySince(cached.createdAt, snap)) continue;
      // Prep is built from their own words; with no check-ins there is nothing
      // to build it from. Decide that from the snapshot before opening a
      // transcript — reading one only to skip them writes a false access row.
      const hasCheckins =
        (snap.checkins ?? []).some((c) => inWindow(c.ts)) ||
        (snap.checkinCalls ?? []).some((c) => inWindow(c.ts));
      if (!hasCheckins) continue;
      const name = displayNameFrom(snap.name, snap.email) || 'This contributor';
      const excerpts = await this.ropeteam.getVisibleTranscriptExcerpts(
        actorId,
        snap.id,
        excerptSessionIds(snap, from, to, PREP_EXCERPT_SESSIONS),
        { perSession: PREP_EXCERPT_PER_SESSION, total: PREP_EXCERPT_TOTAL },
        actorRole,
        from,
      );
      const { text } = this.buildReportEvidence(
        snap,
        name,
        from,
        to,
        await this.orgTimeZone(),
        excerpts,
      );
      return {
        status: 'ok',
        memberId: snap.id,
        prompt: this.llm.buildPrepPrompt({
          personName: name,
          timeframe: window.label ?? `${from.slice(0, 10)} to ${to.slice(0, 10)}`,
          evidence: text,
        }),
        model: this.llm.model,
        from,
        to,
        windowLabel: window.label,
      };
    }
    return { status: 'up_to_date' };
  }

  /** Store a prep card a manager's device generated. */
  async savePushedPrep(
    actorId: string,
    memberId: string,
    window: ReportWindow,
    payload: unknown,
    model?: string,
    actorRole?: OrgRole,
  ): Promise<OneOnOnePrep> {
    await this.assertCanReadDigest(actorId, actorRole);
    // Re-check the manager may actually see this member before storing anything
    // about them — the device supplied the id, so it is not to be trusted.
    await this.ropeteam.getMemberSnapshot(actorId, memberId);
    const body = (payload ?? {}) as Record<string, unknown>;
    const list = (v: unknown): string[] =>
      Array.isArray(v)
        ? v
            .map((x) => str(x, 300))
            .filter(Boolean)
            .slice(0, 6)
        : [];
    const prep: OneOnOnePrep = {
      id: `${memberId}:${window.from || EPOCH}`,
      memberId,
      windowFrom: window.from || EPOCH,
      windowLabel: window.label,
      opener: str(body.opener, 400),
      wins: list(body.wins),
      blockers: list(body.blockers),
      questions: list(body.questions),
      model: str(model, 60) || `${this.llm.model} (manager device)`,
      source: 'device',
      createdAt: new Date().toISOString(),
    };
    if (!prep.opener && prep.wins.length === 0 && prep.questions.length === 0) {
      throw new UnprocessableEntityException('Pushed prep card is empty.');
    }
    return this.repo.savePrep(prep);
  }

  /** The digest as forwardable markdown — the manager's own status report. */
  async getOnePager(
    actorId: string,
    window: ReportWindow,
    actorRole?: OrgRole,
    week: 'current' | 'previous' = 'current',
  ): Promise<{ markdown: string } | null> {
    const digest = await this.getDigest(actorId, window, actorRole, week);
    if (!digest) return null;
    // The stored digest bakes the label it was generated under ("This Week").
    // The reader's window names what the same bucket is to THEM — the Monday
    // email renders last week's bucket, where that baked label would lie.
    const labelled = window.label ? { ...digest, windowLabel: window.label } : digest;
    return { markdown: buildOnePager(labelled, digest) };
  }

  /**
   * A manager's overrides replace the model's scores on read. The model is a
   * good first pass at "how important is this"; the manager is the authority.
   */
  private applyAdjustments(digest: TeamDigest, adjustments: ManagerAdjustment[]): TeamDigest {
    const byKey = new Map(adjustments.map((a) => [a.itemKey, a]));
    if (byKey.size === 0) return digest;
    return {
      ...digest,
      items: digest.items.map((i) => {
        const adj = byKey.get(`${i.memberId}:${i.title}`);
        if (!adj || adj.impact === undefined) return i;
        return {
          ...i,
          rubric: {
            ...i.rubric,
            impact: adj.impact,
            rationale: `${i.rubric.rationale} · impact set by a manager`,
          },
        };
      }),
    };
  }

  /**
   * What a manager/admin DEVICE should do for the team digest. Plain members
   * never get a prompt — the digest spans people they cannot see.
   */
  async prepareDigest(
    actorId: string,
    window: ReportWindow,
    actorRole?: OrgRole,
    // Rebuild even when the cache is warm. Staleness is "someone worked since
    // this was written", so after a PROMPT change the stored digest is wrong in
    // a way nothing on the clock can notice — it would sit there until the next
    // person happened to work. Operator paths only; no request route sets it.
    force = false,
  ): Promise<DigestPreparation> {
    // GENERATING is a stronger permission than reading. The prompt is built
    // org-wide on purpose (a caller-scoped build once rewrote the shared cache
    // down to one manager's teams), so whoever generates receives every
    // member's report text and runs it through the model on their own machine.
    // Reads are scoped on the way out; the prompt cannot be. So only someone
    // with org-wide visibility may ask for it.
    if (!callerIsOrgStaff(actorRole)) {
      throw new ForbiddenException('Only an admin can build the team digest');
    }
    const from = await this.digestWindow();
    const to = window.to || new Date().toISOString();

    const cached = await this.repo.getDigest(from);
    if (!force && cached && !(await this.digestIsStale(cached, actorId, actorRole))) {
      return { status: 'up_to_date', digest: cached };
    }

    const built = await this.buildDigestPrompt(actorId, from, to, window.label, actorRole);
    if (!built) return { status: 'insufficient' };
    return {
      status: 'ok',
      prompt: built.prompt,
      model: this.llm.model,
      from,
      to,
      windowLabel: window.label,
      coveredMemberIds: built.coveredMemberIds,
    };
  }

  /** Store a digest a manager's device generated. */
  async saveDigest(
    actorId: string,
    window: ReportWindow,
    payload: unknown,
    model?: string,
    actorRole?: OrgRole,
    source: 'device' | 'server' = 'device',
  ): Promise<TeamDigest> {
    await this.assertCanReadDigest(actorId, actorRole);
    const from = await this.digestWindow();
    const to = window.to || new Date().toISOString();
    return this.persistDigest(actorId, from, to, window.label, payload, model, source);
  }

  // ── internals ─────────────────────────────────────────────────────────────

  /**
   * Org staff see the whole org; a team manager sees the members of teams they
   * manage. A plain member has no digest at all — there is no version of it
   * scoped small enough to be theirs.
   */
  private async assertCanReadDigest(actorId: string, actorRole?: OrgRole): Promise<void> {
    if (callerIsOrgStaff(actorRole)) return;
    if (await this.teams.isManagerAnywhere(actorId)) return;
    throw new ForbiddenException('Only an admin or a team manager can read the team digest');
  }

  /** The member ids this actor's digest may cover. */
  private async visibleMemberIds(actorId: string, actorRole?: OrgRole): Promise<string[] | null> {
    if (callerIsOrgStaff(actorRole)) return null; // null = everyone in the org
    return [...(await this.teams.listManagedIds(actorId))];
  }

  /**
   * Stale when any covered member has synced work, or produced a report, since
   * the digest was written. Absent digest is always stale.
   */
  private async digestIsStale(
    digest: TeamDigest | null,
    actorId: string,
    actorRole?: OrgRole,
  ): Promise<boolean> {
    if (!digest) return true;
    const made = Date.parse(digest.createdAt);
    if (Number.isNaN(made)) return true;
    // A fresh digest is left alone even though people have worked since.
    //
    // "Stale" is otherwise "anyone synced after it was written", and members
    // heartbeat every 45 seconds — so a digest is stale again within a minute of
    // being written, permanently. That was harmless while generation was failing
    // and became a loop the moment it started working: six minutes to build,
    // stale on arrival, and the next read starts another one. A weekly digest
    // does not change meaningfully in a quarter of an hour, and this is the one
    // condition standing between a working fallback and an open-ended bill.
    if (Date.now() - made < MIN_DIGEST_AGE_MS) return false;
    const visible = await this.visibleMemberIds(actorId, actorRole);
    const snapshots = await this.repo.listAllSnapshots();
    return snapshots.some((s) => {
      if (visible && !visible.includes(s.id)) return false;
      const last = s.lastActivity ? Date.parse(s.lastActivity) : NaN;
      return !Number.isNaN(last) && last > made;
    });
  }

  /**
   * Assemble the digest prompt from every visible member's report. Returns null
   * when nobody has produced a report yet — there is nothing to re-score, and
   * the honest answer is to show no digest rather than invent one.
   */
  private async buildDigestPrompt(
    actorId: string,
    from: string,
    to: string,
    label: string | undefined,
    _actorRole?: OrgRole,
  ): Promise<{ prompt: string; coveredMemberIds: string[] } | null> {
    // NEVER scope generation to the caller. The digest is cached per
    // (org, week) and served to every manager, but it used to be BUILT from
    // whoever happened to trigger the rebuild — so a team manager reading the
    // Overview quietly rewrote the org's digest down to their own teams.
    // Watched live: covered 17 at noon, 10 by evening, 8 on another read, and
    // the coverage warning blamed 31 missing apps. Read access is the gate
    // (assertCanReadDigest); the artifact itself is always org-wide.
    const reports = await this.repo.listReportsForWindow(from);
    if (reports.length === 0) return null;

    const snapshots = await this.withCurrentNames(await this.repo.listAllSnapshots());
    const nameOf = new Map(
      snapshots.map((s) => [s.id, displayNameFrom(s.name, s.email) || 'This contributor']),
    );

    // Only the fields the grader needs — no raw prompts, no transcripts.
    //
    // Items are capped per member because the digest is told to keep every one
    // it is given: without a cap the reply grows with the team until it runs
    // past the token ceiling and truncates, which is how this stopped producing
    // anything at all once the roster passed a handful of people. Highest
    // impact first, so what survives the cap is what a manager needed to see.
    const memberItems = reports.map((r) => ({
      memberId: r.memberId,
      memberName: nameOf.get(r.memberId) ?? r.memberId,
      items: [...r.items]
        .sort((a, b) => (b.rubric?.impact ?? 0) - (a.rubric?.impact ?? 0))
        .slice(0, MAX_DIGEST_ITEMS_PER_MEMBER)
        .map((i) => ({
          title: stripMoney(i.title),
          project: i.project,
          status: i.status,
          bullets: i.bullets.map(stripMoney),
          // The rationale is the PREVIOUS model's justification, and the digest
          // re-scores every item on one scale anyway — so it is a hint at best,
          // and stored ones predate the no-cost rule. Keep the numbers, drop
          // the prose that carried "$10.15" into the team story.
          priorScores: i.rubric
            ? {
                complexity: i.rubric.complexity,
                impact: i.rubric.impact,
                execution: i.rubric.execution,
                executionLabel: i.rubric.executionLabel,
              }
            : undefined,
          // costUsd is deliberately withheld. The prompt tells the model it is
          // shown no money and must name none — and it was being handed a
          // dollar figure on every single item, so it kept writing them into
          // the team story. sessionIds still ride along because ownership and
          // the server's own cost sum are both derived from them.
          evidence: { ...i.evidence, costUsd: undefined },
          ...(i.blocker
            ? { blocker: { ...i.blocker, text: stripMoney(i.blocker.text ?? '') } }
            : {}),
        })),
    }));

    const contextLines: string[] = [];
    // Keyed through the project entity: reports written before a rename keep
    // their old strings, and without the fold one repo reads as two efforts.
    const canon = canonicalizerFrom(await this.repo.listProjects());
    const byProject = new Map<string, { cost: number; members: Set<string> }>();
    for (const r of reports) {
      for (const i of r.items) {
        const name = canon(i.project);
        const cur = byProject.get(name) ?? { cost: 0, members: new Set<string>() };
        cur.cost += i.evidence.costUsd;
        cur.members.add(nameOf.get(r.memberId) ?? r.memberId);
        byProject.set(name, cur);
      }
    }
    contextLines.push(`Members with reports this window: ${reports.length}`);
    contextLines.push(
      "Projects, ordered by how much of the team's effort they absorbed (largest first),\n" +
        'with who worked on them. The ORDER is the signal — no figure is given, and none\n' +
        'may be written:\n' +
        [...byProject.entries()]
          .sort((a, b) => b[1].cost - a[1].cost)
          .map(([n, v]) => `- ${n} — ${[...v.members].join(', ')}`)
          .join('\n'),
    );

    // Tier-1½ area evidence: WHAT part of each project each member edited and
    // the computed overlap between any two. Deterministic — the prompt tells
    // the model to decide coordination from these lines and nothing else, so
    // "same project" can never again read as "same work".
    const fromMs = Date.parse(from);
    const fps = areaFingerprints(snapshots, fromMs);
    const overlaps = pairwiseOverlap(fps);
    const areaCovered = new Set(fps.map((f) => f.memberId));
    const reportMembers = reports.map((r) => r.memberId);
    if (fps.length) {
      const dirSummary = (files: string[]): string => {
        const counts = new Map<string, number>();
        for (const file of files) {
          const d = file.includes('/') ? `${file.slice(0, file.lastIndexOf('/'))}/` : './';
          counts.set(d, (counts.get(d) ?? 0) + 1);
        }
        return [...counts.entries()]
          .sort((a, b) => b[1] - a[1])
          .slice(0, 4)
          .map(([d, n]) => `${d} (${n})`)
          .join(', ');
      };
      contextLines.push(
        'AREAS — what part of each project each member EDITED this window (file evidence):\n' +
          fps
            .map(
              (f) =>
                `- ${nameOf.get(f.memberId) ?? f.memberId} on ${f.project}: ${dirSummary(f.files)}`,
            )
            .join('\n'),
      );
      const overlapLines = overlaps.map((o) => {
        const pair = `${nameOf.get(o.a) ?? o.a} + ${nameOf.get(o.b) ?? o.b} on ${o.project}`;
        if (!o.sharedFiles.length) return `- ${pair}: no shared edited files`;
        const shown = o.sharedFiles.slice(0, 3).join(', ');
        const more = o.sharedFiles.length > 3 ? ` +${o.sharedFiles.length - 3}` : '';
        return `- ${pair}: ${shown}${more}`;
      });
      contextLines.push(
        'OVERLAP — computed pairwise, edits on both sides only:\n' +
          (overlapLines.length
            ? overlapLines.join('\n')
            : '- no two members edited the same project'),
      );
    }
    const noAreaData = reportMembers
      .filter((id) => !areaCovered.has(id))
      .map((id) => nameOf.get(id) ?? id);
    contextLines.push(
      `AREAS coverage: file evidence from ${areaCovered.size} member(s)` +
        (noAreaData.length
          ? `; NONE from ${noAreaData.join(', ')} (older app or work detail off) — for them, say nothing about coordination either way.`
          : reports.length
            ? '; every member with a report is covered.'
            : '.'),
    );
    // Commit evidence grounds "landed" — counted from synced sessions, never
    // taken from anyone's claim.
    const committedBy = new Map<string, number>();
    for (const snap of snapshots) {
      for (const s of snap.sessions ?? []) {
        if (!s.committed) continue;
        const at = Date.parse(s.endedAt ?? s.startedAt ?? '');
        if (Number.isNaN(at) || at < fromMs) continue;
        committedBy.set(snap.id, (committedBy.get(snap.id) ?? 0) + 1);
      }
    }
    const committedNames = reportMembers
      .filter((id) => committedBy.has(id))
      .map((id) => `${nameOf.get(id) ?? id} (${committedBy.get(id)})`);
    contextLines.push(
      'COMMITTED — git commits observed inside synced sessions this window: ' +
        (committedNames.length ? committedNames.join(', ') : 'none') +
        '. Absence here is NOT evidence: commits made outside recorded sessions, or from an' +
        ' older app, are invisible.',
    );
    const openBlockers = reports.flatMap((r) =>
      r.items
        .filter((i) => i.status === 'blocked' && i.blocker)
        .map(
          (i) =>
            `- ${nameOf.get(r.memberId) ?? r.memberId} on "${i.title}": ${i.blocker?.text ?? ''} (since ${i.blocker?.since ?? 'unknown'})`,
        ),
    );
    if (openBlockers.length) contextLines.push('Open blockers:\n' + openBlockers.join('\n'));

    const timeframe = from === EPOCH ? 'all time' : `${from.slice(0, 10)} to ${to.slice(0, 10)}`;
    return {
      prompt: this.llm.buildDigestPrompt({
        timeframe: label ? `${label} (${timeframe})` : timeframe,
        memberItems: JSON.stringify(memberItems),
        teamContext: contextLines.join('\n\n'),
      }),
      coveredMemberIds: reports.map((r) => r.memberId),
    };
  }

  /**
   * Normalize a digest payload and store it. Derived sections (spend by impact,
   * project rollups) are computed HERE rather than trusted from the model — they
   * are arithmetic over the items, and arithmetic is not something to ask a
   * language model for.
   */
  private async persistDigest(
    actorId: string,
    from: string,
    to: string,
    label: string | undefined,
    payload: unknown,
    model: string | undefined,
    source: 'device' | 'server',
  ): Promise<TeamDigest> {
    const body = (payload ?? {}) as Record<string, unknown>;
    const headline = str(body.headline, 3000);
    const rawItems = Array.isArray(body.items) ? body.items : [];
    const snapshots = await this.withCurrentNames(await this.repo.listAllSnapshots());
    const nameOf = new Map(
      snapshots.map((s) => [s.id, displayNameFrom(s.name, s.email) || 'This contributor']),
    );
    // One map across the whole team: a digest item names a member, but its
    // cited session ids are unique platform-wide, so they resolve without
    // needing to know whose they are.
    const projectOfSession = projectBySession(snapshots.flatMap((s) => s.sessions ?? []));

    // WHOSE work this is, resolved from the sessions the item cites — never
    // taken from the model.
    //
    // It used to be `str(src.memberId, 80)`, straight out of the reply. The
    // digest flattens every member's items into one list and asks the model to
    // carry each id along, and across a real team it gets some of them wrong:
    // measured at 4 of 24 items, including one person's launch work filed under
    // a colleague who had never touched it. That is not a cosmetic error — it
    // puts someone's work on another person's name in front of their manager,
    // and it fabricates findings on top ("spread across 3 projects" for someone
    // who was only ever on one).
    //
    // Session ids are unique platform-wide, so the owning snapshot is the
    // authority. The model's id survives only when an item cites nothing we
    // hold, which is also the only case where nobody can be wronged by it.
    const memberOfSession = memberBySession(snapshots);

    const metricsOfSession = metricsBySession(snapshots.flatMap((s) => s.sessions ?? []));

    const canonProject = canonicalizerFrom(await this.repo.listProjects());
    const items: TeamDigestItem[] = normalizeItems(
      rawItems,
      projectOfSession,
      metricsOfSession,
    ).map((item, idx) => {
      const src = (rawItems[idx] ?? {}) as Record<string, unknown>;
      const claimed = str(src.memberId, 80);
      const memberId = ownerOf(item.evidence.sessionIds, memberOfSession) || claimed;
      if (claimed && memberId !== claimed) {
        this.logger.warn(
          `Digest item "${item.title.slice(0, 60)}" was attributed to ${claimed}; ` +
            `its sessions belong to ${memberId} — corrected.`,
        );
      }
      return {
        ...item,
        project: canonProject(item.project),
        memberId,
        memberName: nameOf.get(memberId) ?? memberId,
      };
    });

    if (!headline && items.length === 0) {
      throw new UnprocessableEntityException('Pushed digest has neither a headline nor items.');
    }

    // Spend bucketed by what it produced. Churn is counted separately from its
    // impact tier — an expensive item going nowhere is the point of the chart.
    const spendByImpact = { high: 0, medium: 0, low: 0, churn: 0 };
    for (const i of items) {
      const cost = i.evidence.costUsd;
      if (i.rubric.execution <= 2) spendByImpact.churn += cost;
      else if (i.rubric.impact >= 4) spendByImpact.high += cost;
      else if (i.rubric.impact === 3) spendByImpact.medium += cost;
      else spendByImpact.low += cost;
    }
    for (const k of Object.keys(spendByImpact) as (keyof typeof spendByImpact)[]) {
      spendByImpact[k] = Number(spendByImpact[k].toFixed(2));
    }

    // Project rollups: arithmetic from the items, trend from the model when it
    // offered one, otherwise inferred from whether anything shipped.
    const trendByName = new Map<string, TeamDigest['projects'][number]['trend']>();
    if (Array.isArray(body.projects)) {
      for (const p of body.projects as Record<string, unknown>[]) {
        const n = str(p?.name, 80);
        const t = p?.trend;
        if (n && (t === 'converging' || t === 'steady' || t === 'churning')) trendByName.set(n, t);
      }
    }
    const projAcc = new Map<
      string,
      { costUsd: number; memberIds: Set<string>; shipped: number; churning: number }
    >();
    for (const i of items) {
      const cur = projAcc.get(i.project) ?? {
        costUsd: 0,
        memberIds: new Set<string>(),
        shipped: 0,
        churning: 0,
      };
      cur.costUsd += i.evidence.costUsd;
      if (i.memberId) cur.memberIds.add(i.memberId);
      if (i.status === 'shipped') cur.shipped += 1;
      if (i.rubric.execution <= 2) cur.churning += 1;
      projAcc.set(i.project, cur);
    }
    const projects = [...projAcc.entries()]
      .map(([name, v]) => ({
        name,
        costUsd: Number(v.costUsd.toFixed(2)),
        memberIds: [...v.memberIds],
        shipped: v.shipped,
        trend:
          trendByName.get(name) ??
          ((v.shipped === 0 && v.churning > 0
            ? 'churning'
            : v.shipped > 0
              ? 'converging'
              : 'steady') as TeamDigest['projects'][number]['trend']),
      }))
      .sort((a, b) => b.costUsd - a.costUsd);

    const saved = await this.repo.saveDigest({
      id: from,
      orgId: currentOrgId(),
      windowFrom: from,
      windowTo: to,
      windowLabel: label,
      headline,
      needs: normalizeNeeds(body.needs),
      items,
      spendByImpact,
      projects,
      // Coverage means "whose report went into the prompt", so it comes from
      // the store, never from what the model chose to keep — a thin Monday
      // report yields no items and its member silently vanished from coverage,
      // a different set on every regeneration (watched: 18 in, 16 out).
      coveredMemberIds: [
        ...new Set([
          ...(await this.repo.listReportsForWindow(from)).map((r) => r.memberId),
          ...items.map((i) => i.memberId).filter(Boolean),
        ]),
      ],
      model: str(model, 60) || `${this.llm.model} (${source})`,
      source,
      generatedByUserId: actorId,
      createdAt: new Date().toISOString(),
    });

    // The agent in the room: the digest announces itself in the managers
    // channel instead of waiting to be found on a page. Emitted, not called —
    // this layer must not import chat (S13), and it does not need to know that
    // anything listens.
    this.events.emit(REPORT_EVENTS.DIGEST_SAVED, {
      orgId: saved.orgId,
      windowFrom: saved.windowFrom,
      headline: saved.headline,
    } satisfies DigestSavedEvent);

    // The stuck↔solved matcher: a blocked member and a teammate who already
    // shipped the answer. Computed here where the digest, the opt-outs and the
    // visibility door all live, then handed to chat as an event — this layer
    // must not import chat (S13), same as the digest announcer above.
    await this.surfaceUnblocks(saved).catch((e) =>
      this.logger.warn(`Unblock matcher failed: ${e instanceof Error ? e.message : 'unknown'}`),
    );

    return saved;
  }

  /**
   * Match blocked members to teammates whose shipped work may unblock them, and
   * emit the ones worth a nudge. On by default; a member who opted out is never
   * DM'd and their work is never offered as someone else's answer. The blocked
   * member must already be able to see the solver — the suggestion names them,
   * so it rides the same peer-visibility door as the rest of the product.
   *
   * An audit row per surfaced pair records that one member's work was pointed at
   * another, keyed so the digest regenerating on every read re-stamps rather
   * than piles up. The DM's once-only guard lives on the chat side.
   */
  private async surfaceUnblocks(digest: TeamDigest): Promise<void> {
    const ranked = matchUnblocks(digest.items);
    if (!ranked.length) return;
    const optedOut = await this.optedOutMembers(digest.orgId);
    const out: UnblockMatchedEvent['matches'] = [];
    const now = new Date().toISOString();
    const chosen = new Set<string>();
    const teammatesOf = new Map<string, Set<string>>();
    for (const m of ranked) {
      if (chosen.has(m.blockedId)) continue;
      if (optedOut.has(m.blockedId) || optedOut.has(m.solverId)) continue;
      let teammates = teammatesOf.get(m.blockedId);
      if (!teammates) {
        teammates = await this.teams.listTeammateIds(m.blockedId);
        teammatesOf.set(m.blockedId, teammates);
      }
      if (!teammates.has(m.solverId)) continue;
      chosen.add(m.blockedId);
      await this.repo.appendTranscriptAccess({
        id: `unblock:${digest.windowFrom}:${m.blockedId}:${m.solverId}`,
        memberId: m.solverId,
        viewerId: m.blockedId,
        sessionId: m.solverSessionId,
        at: now,
        kind: 'unblock',
      });
      out.push({
        blockedId: m.blockedId,
        solverId: m.solverId,
        solverTitle: m.solverTitle,
        project: m.project,
      });
    }
    if (out.length) {
      this.events.emit(ROPETEAM_EVENTS.UNBLOCK_MATCHED, {
        orgId: digest.orgId,
        windowFrom: digest.windowFrom,
        matches: out,
      } satisfies UnblockMatchedEvent);
    }
  }

  private async optedOutMembers(orgId: string): Promise<Set<string>> {
    // Every membership, not just active — a member who opted out and then left
    // must still have their work kept out of a teammate's unblock nudge.
    const members = await this.memberships.listForOrg(orgId);
    return new Set(members.filter((m) => m.stuckMatchOptOut).map((m) => m.userId));
  }

  /**
   * The fallback: generate the digest on the server when it is stale and no
   * device has refreshed it. Fire-and-forget so a manager opening Overview never
   * waits on a model call; the next poll picks up the result.
   *
   * Silently does nothing without a configured key — that is the normal keyless
   * deployment, where manager devices do this work instead.
   */
  private async refreshDigestInBackground(
    actorId: string,
    window: ReportWindow,
    actorRole?: OrgRole,
  ): Promise<void> {
    if (!this.llm.isConfigured()) return;
    const from = await this.digestWindow();
    const orgId = currentOrgId();
    const key = `${orgId}:${from}`;
    if (this.digestInFlight.has(key)) return;
    this.digestInFlight.add(key);

    const to = window.to || new Date().toISOString();
    try {
      const built = await this.buildDigestPrompt(actorId, from, to, window.label, actorRole);
      if (!built) return;
      const json = await this.llm.generateJson(built.prompt, this.llm.digestMaxTokens);
      await this.persistDigest(actorId, from, to, window.label, json, undefined, 'server');
      this.logger.log(`Team digest regenerated server-side for org ${orgId} (${from})`);
    } catch (err) {
      // A failed refresh must never surface to the caller — they already have
      // the cached digest, and a device may produce a fresher one at any moment.
      this.logger.warn(
        `Server-side digest refresh failed for org ${orgId}: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      this.digestInFlight.delete(key);
    }
  }

  /**
   * The evidence block for one member's report. Differs from the story's in one
   * important way: every session carries its ID, because each work item has to
   * cite the sessions it came from so a manager can click through and check.
   */
  private buildReportEvidence(
    snap: DevSnapshot,
    name: string,
    from: string,
    to: string,
    timeZone?: string,
    excerpts?: Map<string, string>,
  ): {
    text: string;
    counts: { sessions: number; checkins: number; checkinCalls: number };
    spine: WorkDay[];
  } {
    const inWindow = inWindowFn(from, to);

    const DETAIL_CAP = 40;
    const windowSessions = (snap.sessions ?? []).filter(
      (s: SessionSummary) => !s.private && inWindow(s.endedAt || s.startedAt),
    );
    const spine = buildDaySpine(
      (snap.sessions ?? []).filter(
        (x: SessionSummary) => !x.private && inWindow(x.endedAt || x.startedAt),
      ),
      snap.dailyTrail,
      timeZone,
    );

    // Which sessions the model is even shown must not be decided by money —
    // see reportSignificance. Same ranking as the excerpt selector, so any
    // session that earned an excerpt is one of these detailed rows.
    const detailed = [...windowSessions]
      .sort((a, b) => reportSignificance(b) - reportSignificance(a))
      .slice(0, DETAIL_CAP)
      .sort((a, b) => (b.startedAt || '').localeCompare(a.startedAt || ''));
    const checkins = (snap.checkins ?? [])
      .filter((c: Checkin) => inWindow(c.ts))
      .sort((a, b) => (a.ts || '').localeCompare(b.ts || ''))
      .slice(0, 40);
    const calls = (snap.checkinCalls ?? []).filter((c) => inWindow(c.ts)).slice(0, 10);

    const lines: string[] = [];
    lines.push(`Member: ${name}${snap.role ? ` (${snap.role})` : ''}`);

    const blockers = checkins.filter((c) => c.type === 'blocker');
    if (blockers.length) {
      lines.push(
        '\nOPEN BLOCKERS (each is a candidate for a blocked item):\n' +
          blockers
            .map((c) => `- ${(c.text || '').trim().slice(0, 300)} (raised ${c.ts ?? 'unknown'})`)
            .join('\n'),
      );
    }

    // The spine the model writes up. Days and bands are the server's answer —
    // the model is handed the skeleton and supplies only prose and an outcome.
    if (spine.length) {
      lines.push(
        '\nDAY SPINE — write up every block, in this order. Ids are ours; echo them back.',
      );
      for (const day of spine) {
        // Say nothing rather than "0 tok". Day effort comes only from the
        // member's own daily buckets now — no summing of blocks, because block
        // totals are whole-session lifetimes — so a day the trail does not cover
        // is a day we genuinely cannot measure. Printing 0 would tell the model
        // a working day was idle, which it would faithfully write up.
        const eff = day.effort.tokens
          ? day.effort.words
            ? `${day.effort.tokens} tok · ${day.effort.words} words typed`
            : `${day.effort.tokens} tok`
          : '';
        lines.push(`\n${day.date}${eff ? `  (${eff})` : ''}`);
        for (const b of day.blocks) {
          lines.push(
            `  BLOCK ${b.id} · ${b.band} · ${b.project}` +
              (b.spanning
                ? ` · CONTINUED — began ${b.since ?? 'earlier'}, evidence covers the whole session`
                : ''),
          );
          const s = detailed.find((d) => d.sessionId === b.sessionIds[0]);
          if (s?.description) lines.push(`    summary: ${s.description.slice(0, 300)}`);
          else if (s?.title) lines.push(`    title: ${s.title.slice(0, 160)}`);
        }
      }
    }

    if (detailed.length) {
      lines.push(
        windowSessions.length > detailed.length
          ? `\nWORK SESSIONS (top ${detailed.length} of ${windowSessions.length} by significance, newest first).`
          : '\nWORK SESSIONS (newest first).',
      );
      lines.push('Cite these sessionIds on the items you derive from them.');
      for (const s of detailed) {
        const files = (s.subTasks ?? []).length;
        lines.push(
          // No dollar figure reaches the model. It used to see one and echo it
          // back into evidence.costUsd, which the whole money layer then treated
          // as measured. The server sums the real number from these sessions.
          `- sessionId: ${s.sessionId} | project: ${s.project ?? 'unknown'} | ` +
            `tokens: ${s.tokens?.total ?? 0} | started: ${s.startedAt?.slice(0, 10) ?? '?'}` +
            (s.title ? `\n  title: ${s.title.slice(0, 160)}` : ''),
        );
        if (s.description) lines.push(`  summary: ${s.description.slice(0, 300)}`);
        if (files) lines.push(`  sub-tasks: ${files}`);
        for (const st of (s.subTasks ?? []).slice(0, 6)) {
          if (st.summary) lines.push(`  · ${st.summary.slice(0, 160)}`);
        }
        const excerpt = excerpts?.get(s.sessionId);
        if (excerpt) {
          lines.push('  conversation excerpt (opening and latest turns, redacted):');
          for (const l of excerpt.split('\n')) lines.push(`    ${l}`);
        }
      }
    }

    if (checkins.length) {
      lines.push("\nCHECK-INS (the member's own words — use for status and blockers):");
      for (const c of checkins) {
        lines.push(
          `- [${c.type ?? 'note'}] ${(c.text || '').trim().slice(0, 300)} (${c.ts ?? ''})`,
        );
      }
    }

    if (snap.signals) {
      const s = snap.signals;
      const bits: string[] = [];
      if (typeof s.closureRate === 'number')
        bits.push(`closure rate ${Math.round(s.closureRate * 100)}%`);
      if (s.climbStage) bits.push(`stage: ${s.climbStage}`);
      if (bits.length)
        lines.push(`\nSIGNALS (device-computed, use for the execution axis): ${bits.join(' · ')}`);
    }

    return {
      text: lines.join('\n'),
      counts: {
        sessions: windowSessions.length,
        checkins: checkins.length,
        checkinCalls: calls.length,
      },
      spine,
    };
  }

  /**
   * The org's timezone — the day boundary the spine uses.
   *
   * Degrades to UTC rather than throwing when there is no tenant scope. Unlike
   * the digest bucket, which must be exact because it is a storage key, this
   * only decides which side of midnight a block is drawn on. Making a report
   * refuse to save because a timezone was unavailable would be the wrong trade.
   */
  private async orgTimeZone(): Promise<string> {
    const ctx = currentOrgContextOrNull();
    if (!ctx) return 'UTC';
    try {
      const org = await this.orgs.findById(ctx.orgId);
      return org?.timezone || 'UTC';
    } catch {
      return 'UTC';
    }
  }
}
