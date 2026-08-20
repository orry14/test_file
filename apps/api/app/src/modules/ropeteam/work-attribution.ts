import type { DecisionEntry, DevSnapshot, SessionSummary } from './ropeteam.types.js';
import { stoplisted } from './work-overlap.js';
import { IN_PROGRESS_WINDOW_MS } from './project-commits.service.js';

/**
 * Feature-level attribution: WHO worked on WHAT, graded by evidence.
 *
 * ── WHY THIS IS ARITHMETIC AND NOT A MODEL ─────────────────────────────────
 * "Who implemented authentication?" is a question people act on — they walk
 * over and interrupt whoever the answer names. A model asked this question
 * against thin evidence names somebody anyway; that is the exact failure the
 * digest work measured (`work-overlap.ts` header) and the doc pipeline caught
 * again when a PRD claimed unbuilt features were "implemented and verified".
 * So attribution is set arithmetic over recorded evidence, and the one place a
 * model appears is in RENDERING the result, never in producing it.
 *
 * ── THE EVIDENCE, AND THE GRADES IT CAN SUPPORT ────────────────────────────
 * Three sources, each already synced and already authorization-gated upstream:
 *
 *   · sessions   — titles, summaries, sub-task summaries: what someone SET OUT
 *                  to do. Text matches here support INFERRED, never more.
 *   · commits    — `committed: yes` and CommitRef rows: the member's own git
 *                  witnessing that matched work LANDED. Upgrades to CONFIRMED.
 *   · decisions  — the append-only log, whose entries cite session ids that
 *                  the SERVER validated at write time. A matching entry citing
 *                  a member's session is a second, independent confirmation.
 *
 * UNKNOWN is a first-class answer: when nothing matches, the honest reply is
 * "no recorded evidence", not the most plausible name in the roster.
 *
 * The matcher is the decisions filter's semantics (token-scoped containment,
 * 4-char stems, multi-token OR) — chosen there after measuring false positives
 * like "authentication" matching "then", and reused so the two features cannot
 * disagree about what a query means.
 */

const STEM_MIN = 4;

export function needlesOf(query: string): string[] {
  return String(query || '').toLowerCase().match(/[a-z0-9_.-]+/g) ?? [];
}

const wordsOf = (s: unknown): string[] =>
  String(s ?? '').toLowerCase().match(/[a-z0-9_.-]+/g) ?? [];

export function matchesText(needles: string[], ...texts: unknown[]): boolean {
  if (!needles.length) return false;
  const hay: string[] = [];
  for (const t of texts) hay.push(...wordsOf(t));
  return needles.some((n) => hay.some((w) => (w === n ? true : n.length >= STEM_MIN && w.includes(n))));
}

const sessionMatches = (s: SessionSummary, needles: string[]): boolean =>
  matchesText(needles, s.title, s.description, ...(s.subTasks ?? []).map((t) => t.summary));

export type AttributionConfidence = 'confirmed' | 'inferred';

export interface MatchedSession {
  sessionId: string;
  title?: string;
  /** Last activity, ISO. */
  at: string;
  committed: boolean;
}

export interface MemberAttribution {
  memberId: string;
  confidence: AttributionConfidence;
  /** WHY the grade is what it is — rendered, so a reader can audit it. */
  basis: {
    /** Matched sessions that landed a commit. */
    committedSessions: number;
    /** Matched decision entries citing this member's sessions. */
    decisionCitations: number;
    /** All matched sessions, committed or not. */
    matchedSessions: number;
  };
  sessions: MatchedSession[];
  /** Distinct commit shas across the matched sessions. */
  commits: number;
  /** Files the matched sessions edited — workDetail only, capped, stoplisted. */
  files?: string[];
  moreFiles?: number;
  lastActiveAt: string;
  /** Uncommitted work on a matched session, measured recently. Counts only. */
  inProgress?: { files: number; added: number; removed: number; at: string };
}

export interface FeatureAttribution {
  matched: boolean;
  members: MemberAttribution[];
  /** Decision entries the query matched — titles and dates only. */
  decisions: { title: string; date: string }[];
  sessionsMatched: number;
}

const MAX_SESSIONS_SHOWN = 6;
const MAX_FILES_SHOWN = 12;

/**
 * Attribute one feature query across the given snapshots.
 *
 * `snapshots` must already be authorization-filtered (nameable members only,
 * private sessions stripped, history-floor clipped) — this function is
 * arithmetic, not a door. Same contract as `contributorsForPath`.
 */
export function attributeFeature(
  snapshots: Pick<DevSnapshot, 'id' | 'sessions'>[],
  acceptedProjectKeys: ReadonlySet<string>,
  normalizeProjectKey: (name: string) => string,
  decisionEntries: DecisionEntry[],
  query: string,
  opts: { workDetail: boolean; nowMs: number },
): FeatureAttribution {
  const needles = needlesOf(query);
  const matchedDecisions = decisionEntries.filter((e) => matchesText(needles, e.title, e.detail));
  // Sessions a matching decision cites — the server validated these ids when
  // the entry was written, so citation ∩ member is a real link, not a guess.
  const citedIds = new Set<string>();
  for (const e of matchedDecisions) for (const id of e.sessionIds ?? []) citedIds.add(id);

  const members: MemberAttribution[] = [];
  let sessionsMatched = 0;
  const cutoff = opts.nowMs - IN_PROGRESS_WINDOW_MS;

  for (const snap of snapshots) {
    const mine: SessionSummary[] = [];
    for (const s of snap.sessions ?? []) {
      if (!s.project || !acceptedProjectKeys.has(normalizeProjectKey(s.project))) continue;
      if (sessionMatches(s, needles) || citedIds.has(s.sessionId)) mine.push(s);
    }
    if (!mine.length) continue;
    sessionsMatched += mine.length;

    mine.sort((a, b) => (b.endedAt ?? b.startedAt ?? '').localeCompare(a.endedAt ?? a.startedAt ?? ''));
    const committedSessions = mine.filter((s) => s.committed === true).length;
    const decisionCitations = mine.filter((s) => citedIds.has(s.sessionId)).length;

    const shas = new Set<string>();
    for (const s of mine) for (const c of s.commits ?? []) shas.add(c.sha);

    let files: string[] | undefined;
    let moreFiles: number | undefined;
    if (opts.workDetail) {
      const set = new Set<string>();
      for (const s of mine) for (const f of s.files?.edited ?? []) if (!stoplisted(f)) set.add(f);
      const all = [...set].sort();
      files = all.slice(0, MAX_FILES_SHOWN);
      moreFiles = Math.max(0, all.length - MAX_FILES_SHOWN);
    }

    let inProgress: MemberAttribution['inProgress'];
    for (const s of mine) {
      const u = s.uncommitted;
      if (!u?.at) continue;
      const t = Date.parse(u.at);
      if (Number.isNaN(t) || t < cutoff) continue;
      if (!inProgress || u.at > inProgress.at) {
        inProgress = {
          files: Array.isArray(u.files) ? u.files.length : 0,
          added: Number.isFinite(u.added) ? u.added : 0,
          removed: Number.isFinite(u.removed) ? u.removed : 0,
          at: u.at,
        };
      }
    }

    members.push({
      memberId: snap.id,
      // A commit or a validated decision citation is a witness; prose alone is
      // not. This line IS the anti-invention rule.
      confidence: committedSessions > 0 || decisionCitations > 0 ? 'confirmed' : 'inferred',
      basis: { committedSessions, decisionCitations, matchedSessions: mine.length },
      sessions: mine.slice(0, MAX_SESSIONS_SHOWN).map((s) => ({
        sessionId: s.sessionId,
        title: s.title,
        at: s.endedAt ?? s.startedAt ?? '',
        committed: s.committed === true,
      })),
      commits: shas.size,
      ...(files ? { files, moreFiles } : {}),
      lastActiveAt: mine[0]?.endedAt ?? mine[0]?.startedAt ?? '',
      ...(inProgress ? { inProgress } : {}),
    });
  }

  // Strongest claim first: confirmed before inferred, then most recent.
  members.sort((a, b) => {
    if (a.confidence !== b.confidence) return a.confidence === 'confirmed' ? -1 : 1;
    return b.lastActiveAt.localeCompare(a.lastActiveAt);
  });

  return {
    matched: members.length > 0 || matchedDecisions.length > 0,
    members,
    decisions: matchedDecisions.map((e) => ({ title: e.title, date: e.date })),
    sessionsMatched,
  };
}

export interface MemberWork {
  memberId: string;
  totals: { sessions: number; commits: number };
  firstActiveAt: string;
  lastActiveAt: string;
  sessions: (MatchedSession & { commits: number; filesEdited?: number })[];
  inProgress?: { files: number; added: number; removed: number; at: string; sessionTitle?: string };
}

/** Everything one member has recorded on this project — the "what did X do" view. */
export function memberWork(
  snapshot: Pick<DevSnapshot, 'id' | 'sessions'> | undefined,
  acceptedProjectKeys: ReadonlySet<string>,
  normalizeProjectKey: (name: string) => string,
  opts: { workDetail: boolean; nowMs: number },
): MemberWork | null {
  if (!snapshot) return null;
  const sessions = (snapshot.sessions ?? []).filter(
    (s) => s.project && acceptedProjectKeys.has(normalizeProjectKey(s.project)),
  );
  if (!sessions.length) return null;

  sessions.sort((a, b) => (b.endedAt ?? b.startedAt ?? '').localeCompare(a.endedAt ?? a.startedAt ?? ''));
  const shas = new Set<string>();
  for (const s of sessions) for (const c of s.commits ?? []) shas.add(c.sha);

  const cutoff = opts.nowMs - IN_PROGRESS_WINDOW_MS;
  let inProgress: MemberWork['inProgress'];
  for (const s of sessions) {
    const u = s.uncommitted;
    if (!u?.at) continue;
    const t = Date.parse(u.at);
    if (Number.isNaN(t) || t < cutoff) continue;
    if (!inProgress || u.at > inProgress.at) {
      inProgress = {
        files: Array.isArray(u.files) ? u.files.length : 0,
        added: Number.isFinite(u.added) ? u.added : 0,
        removed: Number.isFinite(u.removed) ? u.removed : 0,
        at: u.at,
        sessionTitle: s.title,
      };
    }
  }

  return {
    memberId: snapshot.id,
    totals: { sessions: sessions.length, commits: shas.size },
    firstActiveAt: sessions[sessions.length - 1]?.startedAt ?? '',
    lastActiveAt: sessions[0]?.endedAt ?? sessions[0]?.startedAt ?? '',
    sessions: sessions.slice(0, 15).map((s) => ({
      sessionId: s.sessionId,
      title: s.title,
      at: s.endedAt ?? s.startedAt ?? '',
      committed: s.committed === true,
      commits: (s.commits ?? []).length,
      ...(opts.workDetail ? { filesEdited: (s.files?.edited ?? []).length } : {}),
    })),
    ...(inProgress ? { inProgress } : {}),
  };
}
