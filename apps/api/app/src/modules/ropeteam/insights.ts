import type {
  DevSnapshot,
  RopeProject,
  TeamDigest,
  TeamDigestItem,
  TeamInsight,
  TeamInsights,
  WorkReport,
} from './ropeteam.types.js';
import { displayNameFrom } from './display-name.js';
import { areaFingerprints, collisionPairs, pairwiseOverlap } from './work-overlap.js';
import type { AreaOverlap } from './work-overlap.js';

/**
 * Deterministic pattern detection over stored reports — the half of the digest
 * that is NOT a language task.
 *
 * A model is the right tool for turning sessions into work items and judging how
 * hard something was. It is the wrong tool for "has this item been open 19 days
 * with no sessions in the last 12", which is arithmetic. Everything in this file
 * is a pure function over already-structured data, so it is instant, free,
 * unit-testable, and cannot invent a finding that isn't in the numbers.
 *
 * Each detector answers one manager question and returns a concrete action.
 * They deliberately produce NOTHING when the pattern isn't there — a quiet
 * dashboard has to be trustworthy, or the loud one gets ignored too.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

/** A blocker this old is the manager's problem, not the engineer's. */
const BLOCKER_ESCALATION_HOURS = 24;
/** An item with no sessions this long has stopped, whatever its status says. */
const ZOMBIE_QUIET_DAYS = 7;
/** Below this, "several people churning" is coincidence rather than a signal. */
const SYSTEMIC_CHURN_MIN_MEMBERS = 3;
/** Churn on work this simple points at the environment, not the person. */
const SYSTEMIC_CHURN_MAX_COMPLEXITY = 2;
/** A project this expensive with one contributor is a staffing risk. */
const CONCENTRATION_MIN_COST = 200;
/** Work worth going out of your way to acknowledge. */
const WIN_MIN_COMPLEXITY = 4;
/** Past this many projects in one window, someone is being pulled apart. */
const FRAGMENTATION_PROJECTS = 3;
/** Tracked for less than this, a member is still finding their feet. */
const RAMP_DAYS = 28;

const hoursSince = (iso: string | undefined, now: number): number => {
  const t = Date.parse(iso ?? '');
  return Number.isNaN(t) ? 0 : Math.max(0, (now - t) / HOUR_MS);
};

const round1 = (n: number): number => Math.round(n * 10) / 10;

/**
 * Blockers the manager has left sitting. This is the one detector pointed at the
 * reader rather than the team: a blocker older than a day is a decision, an
 * access grant, or a dependency — all of which are the manager's to clear.
 */
export function detectAgingBlockers(items: TeamDigestItem[], now: number): TeamInsight[] {
  return items
    .filter((i) => i.status === 'blocked' && i.blocker)
    .map((i) => ({ item: i, hours: hoursSince(i.blocker?.since, now) }))
    .filter(({ hours }) => hours >= BLOCKER_ESCALATION_HOURS)
    .sort((a, b) => b.hours - a.hours)
    .map(({ item, hours }) => ({
      kind: 'aging-blocker' as const,
      key: `aging-blocker:${item.memberId}:${item.title}`,
      severity: hours >= BLOCKER_ESCALATION_HOURS * 3 ? ('high' as const) : ('medium' as const),
      title: `${item.memberName} has been blocked ${Math.round(hours)}h on ${item.title}`,
      detail: item.blocker?.text ?? '',
      action: item.blocker?.suggestedAction ?? 'Clear the dependency or reassign the work',
      memberIds: [item.memberId],
      ageHours: round1(hours),
    }));
}

/**
 * Work that has quietly stopped. Nobody checks in "blocked" on the thing they
 * are still hopeful about, so the highest-stakes failures are silent — an
 * important item with no sessions for a week is the shape of that failure.
 */
export function detectZombieItems(
  items: TeamDigestItem[],
  lastSessionAt: Map<string, string>,
  now: number,
): TeamInsight[] {
  return items
    .filter((i) => i.status === 'in_progress' && i.rubric.impact >= 3)
    .map((i) => {
      const seen = i.evidence.sessionIds
        .map((id) => Date.parse(lastSessionAt.get(id) ?? ''))
        .filter((t) => !Number.isNaN(t));
      const newest = seen.length ? Math.max(...seen) : NaN;
      return { item: i, quietDays: Number.isNaN(newest) ? 0 : (now - newest) / DAY_MS };
    })
    .filter(({ quietDays }) => quietDays >= ZOMBIE_QUIET_DAYS)
    .sort((a, b) => b.quietDays - a.quietDays)
    .map(({ item, quietDays }) => ({
      kind: 'quiet-risk' as const,
      key: `quiet-risk:${item.memberId}:${item.title}`,
      severity: item.rubric.impact >= 4 ? ('high' as const) : ('medium' as const),
      title: `${item.title} has been quiet ${Math.round(quietDays)} days — nobody has flagged it`,
      detail:
        `${item.memberName} still has this open at impact ${item.rubric.impact}/5, but no work ` +
        'has touched it. Silent stalls do not show up as blockers.',
      action: `Ask ${item.memberName} what happened to it`,
      memberIds: [item.memberId],
      ageHours: round1(quietDays * 24),
    }));
}

/**
 * Several people struggling with EASY work at the same time. One person churning
 * is a person; three people churning on complexity-1 items is a stale
 * CLAUDE.md, a flaky test environment, or a broken local setup — one fix for
 * everyone, instead of eight awkward conversations.
 */
export function detectSystemicChurn(items: TeamDigestItem[]): TeamInsight[] {
  const churningSimple = items.filter(
    (i) => i.rubric.execution <= 2 && i.rubric.complexity <= SYSTEMIC_CHURN_MAX_COMPLEXITY,
  );
  const members = new Set(churningSimple.map((i) => i.memberId).filter(Boolean));
  if (members.size < SYSTEMIC_CHURN_MIN_MEMBERS) return [];

  const projects = [...new Set(churningSimple.map((i) => i.project))];
  return [
    {
      kind: 'systemic-churn',
      key: 'systemic-churn',
      severity: 'high',
      title: `${members.size} people are churning on simple work — this looks like the environment`,
      detail:
        `Low-complexity items are going badly for ${members.size} different people` +
        (projects.length <= 3 ? `, mostly in ${projects.join(', ')}` : '') +
        '. When easy work is hard for everyone at once, the cause is usually shared: stale ' +
        'project instructions, a flaky test setup, or a broken dependency.',
      action: 'Check the shared setup before talking to anyone individually',
      memberIds: [...members],
    },
  ];
}

/**
 * Two people demonstrably in the same code without apparent coordination.
 * Deterministic — Jaccard-style intersection of EDITED file sets, computed
 * from Tier-1½ evidence — so it can never be the model guessing "collision"
 * from project co-membership, which is the exact bug that named a
 * coordination problem three people building different parts of one API
 * never had. Members without file data produce no pairs: absence of evidence
 * is silence, not a finding.
 */
export function detectCollision(
  overlaps: AreaOverlap[],
  nameOf: Map<string, string>,
): TeamInsight[] {
  const name = (id: string) => nameOf.get(id) ?? id;
  return collisionPairs(overlaps).map((o) => {
    const shown = o.sharedFiles.slice(0, 3).join(', ');
    const more = o.sharedFiles.length > 3 ? ` +${o.sharedFiles.length - 3}` : '';
    return {
      kind: 'collision' as const,
      key: `collision:${o.project}:${o.a}:${o.b}`,
      severity: 'medium' as const,
      title: `${name(o.a)} and ${name(o.b)} are editing the same files in ${o.project}`,
      detail: `Both touched ${shown}${more} this window. Worth a sync before it becomes a merge conflict.`,
      action: 'Get the two of them talking for ten minutes',
      memberIds: [o.a, o.b],
    };
  });
}

/**
 * Expensive work only one person has touched. Not a productivity signal — a
 * staffing one: if they take leave, that project stops.
 */
export function detectConcentrationRisk(
  digest: TeamDigest,
  snapshots: DevSnapshot[] = [],
  projects: RopeProject[] = [],
): TeamInsight[] {
  // Who has actually TOUCHED each project, across the whole roster — not just
  // the people the digest happened to cover.
  //
  // `digest.projects[].memberIds` is built from digest items, and an item only
  // exists for someone whose machine produced a report. On a team where two
  // thirds have not synced, that made this fire constantly and wrongly: it told
  // a manager "Sharon is the only one on learn-api — if they step away, it
  // stops" while a colleague had sessions on learn-api the whole time and
  // simply had no report yet. A staffing claim drawn from a third of the team
  // is worse than no claim, because it reads as fact and invites a decision.
  //
  // The project entity's roster is the primary source — alias-aware, so an
  // old client's "api" sessions still suppress a "ropeteam-api" finding. The
  // snapshot scan stays unioned in while stored rows heal to canonical names.
  const touchedBy = new Map<string, Set<string>>();
  for (const s of snapshots) {
    for (const sess of s.sessions ?? []) {
      if (!sess.project) continue;
      const key = sess.project.trim().toLowerCase();
      if (!touchedBy.has(key)) touchedBy.set(key, new Set());
      touchedBy.get(key)!.add(s.id);
    }
  }
  const rosterFor = (name: string): Set<string> => {
    const key = name.trim().toLowerCase();
    const doc = projects.find((p) => p.key === key || p.aliases.includes(key));
    const ids = new Set<string>();
    // Every name the project is known under: an unsynced member's sessions
    // still sit beneath an alias, and they suppress the finding all the same.
    for (const k of doc ? [doc.key, ...doc.aliases] : [key]) {
      for (const id of touchedBy.get(k) ?? []) ids.add(id);
    }
    for (const m of doc?.members ?? []) ids.add(m.memberId);
    return ids;
  };

  return digest.projects
    .filter((p) => p.memberIds.length === 1 && p.costUsd >= CONCENTRATION_MIN_COST)
    .filter((p) => rosterFor(p.name).size <= 1)
    .sort((a, b) => b.costUsd - a.costUsd)
    .map((p) => {
      const only = digest.items.find((i) => i.memberId === p.memberIds[0]);
      return {
        kind: 'concentration' as const,
        key: `concentration:${p.name}`,
        severity: 'medium' as const,
        title: `${only?.memberName ?? 'One person'} is the only one on ${p.name}`,
        detail: `${p.shipped} shipped this window, all from one person. If they step away, it stops.`,
        action: 'Pair someone in, or accept the risk deliberately',
        memberIds: p.memberIds,
      };
    });
}

/**
 * Hard things that landed and nobody said anything about. Recognition with
 * specifics is the cheapest retention lever there is, and it is the first thing
 * to slip when a manager is busy — so the tool keeps the list.
 */
export function detectUnacknowledgedWins(
  items: TeamDigestItem[],
  acknowledgedIds: Set<string>,
): TeamInsight[] {
  return items
    .filter(
      (i) =>
        i.status === 'shipped' &&
        i.rubric.complexity >= WIN_MIN_COMPLEXITY &&
        i.rubric.execution >= 3 &&
        !acknowledgedIds.has(`${i.memberId}:${i.title}`),
    )
    .sort((a, b) => b.rubric.complexity - a.rubric.complexity)
    .map((i) => ({
      kind: 'unacknowledged-win' as const,
      key: `unacknowledged-win:${i.memberId}:${i.title}`,
      severity: 'medium' as const,
      title: `${i.memberName} shipped ${i.title}`,
      detail:
        `Complexity ${i.rubric.complexity}/5, ${i.rubric.executionLabel}. ` +
        (i.rubric.rationale || ''),
      action: 'Say something specific about it',
      memberIds: [i.memberId],
    }));
}

/**
 * Premium-model spend on trivial work. The one cost cut a manager can make
 * tomorrow without asking anybody to change how they work.
 */
export function detectModelFit(items: TeamDigestItem[]): TeamInsight[] {
  const trivial = items.filter((i) => i.rubric.complexity <= 2);
  const spend = trivial.reduce((s, i) => s + i.evidence.costUsd, 0);
  const total = items.reduce((s, i) => s + i.evidence.costUsd, 0);
  if (spend < 100 || total <= 0 || spend / total < 0.2) return [];
  return [
    {
      kind: 'model-fit',
      key: 'model-fit',
      severity: 'medium',
      title: `${Math.round((spend / total) * 100)}% of the effort went on complexity-1/2 work`,
      detail:
        "Simple work is absorbing a large share of the team's effort. A cheaper, faster " +
        'default model for routine changes usually costs nothing in quality.',
      action: 'Set a model default for routine work',
      memberIds: [...new Set(trivial.map((i) => i.memberId).filter(Boolean))],
    },
  ];
}

/**
 * How long the team takes to clear a blocker, and whether that is improving.
 *
 * This is the one metric here that measures the MANAGER. Blockers are decisions,
 * access grants and dependencies — clearing them is the job — so the honest thing
 * is to put a number on how long that takes and show it moving. It is computed
 * from the handled timestamps the manager's own clicks produce, against the time
 * the blocker actually started.
 */
export function computeClearTime(
  adjustments: { blockerSince?: string; handledAt?: string }[],
  now: number,
): TeamInsights['clearTime'] {
  const resolved = adjustments
    .filter((a) => a.blockerSince && a.handledAt)
    .map((a) => ({
      at: Date.parse(a.handledAt as string),
      hours: (Date.parse(a.handledAt as string) - Date.parse(a.blockerSince as string)) / HOUR_MS,
    }))
    .filter((r) => Number.isFinite(r.at) && Number.isFinite(r.hours) && r.hours >= 0);
  if (resolved.length === 0) return { cleared: 0 };

  const median = (xs: number[]): number => {
    if (xs.length === 0) return 0;
    const sorted = [...xs].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  };

  const RECENT_MS = 30 * DAY_MS;
  const recent = resolved.filter((r) => now - r.at <= RECENT_MS).map((r) => r.hours);
  const prior = resolved
    .filter((r) => now - r.at > RECENT_MS && now - r.at <= RECENT_MS * 2)
    .map((r) => r.hours);

  return {
    cleared: resolved.length,
    medianHours: round1(median(recent.length ? recent : resolved.map((r) => r.hours))),
    ...(prior.length ? { priorMedianHours: round1(median(prior)) } : {}),
  };
}

/**
 * What work of a given difficulty has historically cost.
 *
 * This is the rubric turned from a judgement into an estimating aid: before
 * committing to something that looks like a complexity-4, a manager can see that
 * such work has typically taken $340 and four days. Medians, not means — one
 * runaway item should not move the reference.
 *
 * Items are deduplicated by (member, title) because overlapping windows (Today
 * inside This Week inside This Month) would otherwise count the same work
 * several times and quietly halve the figures.
 */
export function computeScopingReference(reports: WorkReport[]): TeamInsights['scoping'] {
  const seen = new Map<string, { complexity: number; cost: number }>();
  for (const r of reports) {
    for (const i of r.items) {
      if (i.status !== 'shipped') continue; // only finished work is a reference
      const key = `${r.memberId}:${i.title}`;
      const existing = seen.get(key);
      // Keep the fullest picture of a repeated item rather than the first sighting.
      if (!existing || i.evidence.costUsd > existing.cost) {
        seen.set(key, { complexity: i.rubric.complexity, cost: i.evidence.costUsd });
      }
    }
  }
  const byComplexity = new Map<number, number[]>();
  for (const v of seen.values()) {
    byComplexity.set(v.complexity, [...(byComplexity.get(v.complexity) ?? []), v.cost]);
  }
  const median = (xs: number[]): number => {
    const sorted = [...xs].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  };
  return [...byComplexity.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([complexity, costs]) => ({
      complexity,
      shipped: costs.length,
      medianCostUsd: Number(median(costs).toFixed(2)),
    }));
}

/**
 * Week-over-week movement. A bare "3 shipped" decides nothing; "3 shipped, down
 * from 7" is a conversation. Every headline number gets a comparison or it does
 * not belong on the page.
 */
export function computeDeltas(
  current: TeamDigest,
  previous: TeamDigest | null,
): TeamInsights['deltas'] {
  const shippedOf = (d: TeamDigest): number => d.items.filter((i) => i.status === 'shipped').length;
  const spendOf = (d: TeamDigest): number =>
    d.spendByImpact.high + d.spendByImpact.medium + d.spendByImpact.low + d.spendByImpact.churn;
  const blockedOf = (d: TeamDigest): number => d.items.filter((i) => i.status === 'blocked').length;

  const cur = {
    shipped: shippedOf(current),
    spend: Number(spendOf(current).toFixed(2)),
    blocked: blockedOf(current),
    churnSpend: current.spendByImpact.churn,
  };
  if (!previous) return { ...cur, hasPrevious: false };
  return {
    ...cur,
    hasPrevious: true,
    shippedPrev: shippedOf(previous),
    spendPrev: Number(spendOf(previous).toFixed(2)),
    blockedPrev: blockedOf(previous),
    churnSpendPrev: previous.spendByImpact.churn,
  };
}

/**
 * People spread across too many projects at once.
 *
 * This one is aimed at the manager, not the member: thrash is nearly always an
 * assignment problem, and nobody chooses to context-switch four ways. A tool
 * that occasionally audits the person reading it is one the team can trust.
 */
export function detectFragmentation(items: TeamDigestItem[]): TeamInsight[] {
  const byMember = new Map<string, { name: string; projects: Set<string> }>();
  for (const i of items) {
    if (!i.memberId) continue;
    const cur = byMember.get(i.memberId) ?? { name: i.memberName, projects: new Set<string>() };
    cur.projects.add(i.project);
    byMember.set(i.memberId, cur);
  }
  return [...byMember.entries()]
    .filter(([, v]) => v.projects.size >= FRAGMENTATION_PROJECTS)
    .sort((a, b) => b[1].projects.size - a[1].projects.size)
    .map(([memberId, v]) => ({
      kind: 'fragmentation' as const,
      key: `fragmentation:${memberId}`,
      severity:
        v.projects.size >= FRAGMENTATION_PROJECTS + 1 ? ('high' as const) : ('medium' as const),
      title: `${v.name} is spread across ${v.projects.size} projects`,
      detail:
        `${[...v.projects].join(', ')}. Deep work needs contiguous time, and switching cost is ` +
        'paid by whoever is doing the switching — usually because of how work was handed out.',
      action: 'Take something off their plate for the week',
      memberIds: [memberId],
    }));
}

/**
 * Who is MISSING from this digest.
 *
 * The most dangerous failure mode of a dashboard is looking complete when it
 * isn't. A member whose app hasn't run produces no report, and without this the
 * manager reads a partial picture as the whole one — every other judgement on
 * the page is quietly wrong.
 */
export function detectCoverageGap(
  digest: TeamDigest,
  expectedMemberIds: string[],
  nameOf: Map<string, string>,
): TeamInsight[] {
  const covered = new Set(digest.coveredMemberIds);
  const missing = expectedMemberIds.filter((id) => !covered.has(id));
  if (missing.length === 0) return [];
  const names = missing.map((id) => nameOf.get(id) ?? id);
  return [
    {
      kind: 'coverage-gap',
      key: 'coverage-gap',
      severity: missing.length >= expectedMemberIds.length / 2 ? 'high' : 'medium',
      title: `${missing.length} of ${expectedMemberIds.length} people aren't in this digest`,
      detail:
        `No report from ${names.slice(0, 5).join(', ')}${names.length > 5 ? ` and ${names.length - 5} more` : ''}. ` +
        'Their app has not run, so this page is not the whole team — read everything above with ' +
        'that in mind.',
      action: 'Check their app is installed and signed in',
      memberIds: missing,
    },
  ];
}

/**
 * The same blocker, again. One blocker getting old is a task; the same one
 * recurring across windows is a process debt — an access model, a flaky
 * dependency, a decision nobody owns — and it will keep costing until the
 * underlying thing is fixed rather than worked around.
 */
export function detectRepeatBlockers(
  current: TeamDigestItem[],
  previous: TeamDigestItem[] | null,
): TeamInsight[] {
  if (!previous?.length) return [];
  const normalize = (s: string): string =>
    s
      .toLowerCase()
      .replace(/[^a-z0-9 ]/g, '')
      .trim();
  const before = new Map<string, string>();
  for (const p of previous) {
    if (p.status === 'blocked' && p.blocker) before.set(p.memberId, normalize(p.blocker.text));
  }
  const overlaps = (a: string, b: string): boolean => {
    const wa = new Set(a.split(/\s+/).filter((w) => w.length > 3));
    const wb = b.split(/\s+/).filter((w) => w.length > 3);
    if (wa.size === 0 || wb.length === 0) return false;
    const shared = wb.filter((w) => wa.has(w)).length;
    return shared / Math.max(wa.size, wb.length) >= 0.5;
  };
  return current
    .filter((i) => {
      if (i.status !== 'blocked' || !i.blocker) return false;
      const prior = before.get(i.memberId);
      return !!prior && overlaps(prior, normalize(i.blocker.text));
    })
    .map((i) => ({
      kind: 'repeat-blocker' as const,
      key: `repeat-blocker:${i.memberId}`,
      severity: 'high' as const,
      title: `${i.memberName} is blocked on the same thing as last window`,
      detail: `"${i.blocker?.text ?? ''}" — this has now come back. Clearing it once did not hold.`,
      action: 'Fix the underlying cause, not this instance',
      memberIds: [i.memberId],
    }));
}

/**
 * Someone doing real work in an area they have not worked in before.
 *
 * Deliberately a POSITIVE signal. Almost everything else here reports problems,
 * but a manager also wants to see knowledge spreading — and this is the moment
 * to encourage it, while it is happening.
 */
export function detectKnowledgeSpread(
  current: TeamDigestItem[],
  previous: TeamDigestItem[] | null,
): TeamInsight[] {
  if (!previous?.length) return [];
  const seen = new Set(previous.map((p) => `${p.memberId}:${p.project}`));
  const knownProjects = new Set(previous.map((p) => p.project));
  return current
    .filter(
      (i) =>
        i.memberId &&
        i.rubric.complexity >= 3 &&
        knownProjects.has(i.project) &&
        !seen.has(`${i.memberId}:${i.project}`),
    )
    .map((i) => ({
      kind: 'knowledge-spread' as const,
      key: `knowledge-spread:${i.memberId}:${i.project}`,
      severity: 'medium' as const,
      title: `${i.memberName} picked up work in ${i.project} for the first time`,
      detail: `${i.title} — complexity ${i.rubric.complexity}/5. That area had one fewer person who knew it last window.`,
      action: 'Worth encouraging while it is happening',
      memberIds: [i.memberId],
    }));
}

/**
 * People still ramping. Their first weeks should be read differently from
 * everyone else's — thin output from someone four days in is expected, and
 * comparing them to a settled teammate is the fastest way to misjudge them.
 */
export function detectRamping(
  items: TeamDigestItem[],
  snapshots: DevSnapshot[],
  now: number,
): TeamInsight[] {
  const out: TeamInsight[] = [];
  for (const snap of snapshots) {
    const firstSeen = (snap.sessions ?? [])
      .map((s) => Date.parse(s.startedAt ?? ''))
      .filter((t) => !Number.isNaN(t));
    if (firstSeen.length === 0) continue;
    const daysTracked = (now - Math.min(...firstSeen)) / DAY_MS;
    if (daysTracked > RAMP_DAYS) continue;

    const theirs = items.filter((i) => i.memberId === snap.id);
    const shipped = theirs.filter((i) => i.status === 'shipped').length;
    const name = displayNameFrom(snap.name, snap.email) || snap.id;
    out.push({
      kind: 'ramping',
      key: `ramping:${snap.id}`,
      severity: 'medium',
      title: `${name} is ${Math.max(1, Math.round(daysTracked))} days in`,
      detail:
        shipped > 0
          ? `${shipped} item${shipped === 1 ? '' : 's'} shipped already. Read their numbers as a ramp, not a baseline.`
          : 'Nothing shipped yet, which is normal this early. Read their numbers as a ramp, not a baseline.',
      action: 'Check they have someone to ask',
      memberIds: [snap.id],
      ageHours: round1(daysTracked * 24),
    });
  }
  return out;
}

/**
 * Run every detector and rank the result.
 *
 * Ordering is by what it costs to ignore, not by detector: an aging blocker
 * outranks a nice-to-know cost observation regardless of which function produced
 * it. Wins sort last — they matter, but they are never urgent.
 */
export function buildInsights(input: {
  digest: TeamDigest;
  previous: TeamDigest | null;
  reports: WorkReport[];
  snapshots: DevSnapshot[];
  /** Canonical project docs — the alias-aware roster concentration reads. */
  projects?: RopeProject[];
  /** Upper bound for window-scoped evidence — set when reading a CLOSED week. */
  windowToMs?: number;
  /** Every adjustment, so clear-time can be measured from handled timestamps. */
  adjustments?: { blockerSince?: string; handledAt?: string }[];
  acknowledged: Set<string>;
  /** Insight keys the manager has marked handled — they stop being raised. */
  handled?: Set<string>;
  /** Everyone the digest SHOULD have covered, so gaps are visible. */
  expectedMemberIds?: string[];
  now: number;
}): TeamInsights {
  const { digest, previous, snapshots, acknowledged, now } = input;
  const handled = input.handled ?? new Set<string>();

  // When each session was last active — the evidence behind "this has stopped".
  const lastSessionAt = new Map<string, string>();
  for (const s of snapshots) {
    for (const sess of s.sessions ?? []) {
      const at = sess.endedAt || sess.startedAt;
      if (sess.sessionId && at) lastSessionAt.set(sess.sessionId, at);
    }
  }

  const nameOf = new Map(snapshots.map((s) => [s.id, displayNameFrom(s.name, s.email) || s.id]));
  // Tier-1½ area evidence for this window — edits only, stoplist applied.
  const overlaps = pairwiseOverlap(
    areaFingerprints(snapshots, Date.parse(digest.windowFrom), input.windowToMs),
  );
  const insights = [
    ...detectAgingBlockers(digest.items, now),
    ...detectRepeatBlockers(digest.items, previous?.items ?? null),
    ...detectZombieItems(digest.items, lastSessionAt, now),
    ...detectSystemicChurn(digest.items),
    ...detectCoverageGap(digest, input.expectedMemberIds ?? [], nameOf),
    ...detectCollision(overlaps, nameOf),
    ...detectFragmentation(digest.items),
    ...detectConcentrationRisk(digest, snapshots, input.projects ?? []),
    ...detectRamping(digest.items, snapshots, now),
    ...detectModelFit(digest.items),
    ...detectKnowledgeSpread(digest.items, previous?.items ?? null),
    ...detectUnacknowledgedWins(digest.items, acknowledged),
    // Anything the manager has already dealt with stops asking for attention.
    // Without this the same finding nags every day and the whole page gets
    // tuned out — which costs far more than the one insight.
  ].filter((i) => !handled.has(i.key));

  // Ordered by what it costs to leave alone, not by which detector found it.
  const RANK: Record<TeamInsight['kind'], number> = {
    'repeat-blocker': 0,
    'aging-blocker': 1,
    'quiet-risk': 2,
    'coverage-gap': 3,
    'systemic-churn': 4,
    collision: 5,
    fragmentation: 6,
    concentration: 7,
    ramping: 8,
    'model-fit': 9,
    'knowledge-spread': 10,
    'unacknowledged-win': 11,
  };
  insights.sort((a, b) => {
    if (a.severity !== b.severity) return a.severity === 'high' ? -1 : 1;
    if (RANK[a.kind] !== RANK[b.kind]) return RANK[a.kind] - RANK[b.kind];
    return (b.ageHours ?? 0) - (a.ageHours ?? 0);
  });

  return {
    insights,
    deltas: computeDeltas(digest, previous),
    clearTime: computeClearTime(input.adjustments ?? [], now),
    scoping: computeScopingReference(input.reports),
    // The most useful thing a dashboard can say to a busy manager is "not today".
    // It only counts if it is trustworthy, which is why it excludes wins: an
    // unacknowledged win is not a reason to keep someone on the page.
    // Positive and contextual findings do not stop the day being clear — only
    // things that actually want the manager's hands do.
    allClear: insights.every(insightNeedsNobody),
  };
}

/** True when a finding is positive or contextual — it never wants the manager's hands. */
export const insightNeedsNobody = (i: TeamInsight): boolean =>
  i.kind === 'unacknowledged-win' || i.kind === 'knowledge-spread' || i.kind === 'ramping';

/**
 * The digest as a forwardable one-pager. Deterministic markdown — a manager
 * reports upward too, and this is that update already written.
 */
export function buildOnePager(digest: TeamDigest, insights: TeamInsights): string {
  const d = insights.deltas;
  const delta = (cur: number, prev: number | undefined, unit = ''): string => {
    if (prev === undefined) return '';
    const diff = cur - prev;
    if (diff === 0) return ' (unchanged)';
    return ` (${diff > 0 ? '+' : ''}${unit === '$' ? '$' : ''}${Math.round(Math.abs(diff)) * (diff > 0 ? 1 : -1)}${unit === '$' ? '' : unit} vs last)`;
  };

  const lines: string[] = [];
  lines.push(`# Team update — ${digest.windowLabel ?? 'this window'}`);
  lines.push('');
  if (digest.headline) lines.push(digest.headline, '');

  lines.push('## By the numbers');
  lines.push(`- **${d.shipped} items shipped**${delta(d.shipped, d.shippedPrev)}`);
  lines.push(`- **$${Math.round(d.spend)} spent**${delta(d.spend, d.spendPrev, '$')}`);
  if (d.blocked > 0 || d.blockedPrev)
    lines.push(`- **${d.blocked} blocked**${delta(d.blocked, d.blockedPrev)}`);
  if (d.churnSpend > 0) lines.push(`- $${Math.round(d.churnSpend)} on work flagged as churning`);
  lines.push('');

  const shipped = digest.items
    .filter((i) => i.status === 'shipped')
    .sort((a, b) => b.rubric.impact - a.rubric.impact)
    .slice(0, 5);
  if (shipped.length) {
    lines.push('## What shipped');
    for (const i of shipped) {
      lines.push(`- **${i.title}** (${i.project}) — ${i.memberName}. ${i.rubric.rationale}`);
    }
    lines.push('');
  }

  const needsAttention = insights.insights.filter((i) => i.kind !== 'unacknowledged-win');
  if (needsAttention.length) {
    lines.push('## Needs attention');
    for (const i of needsAttention.slice(0, 5)) {
      lines.push(`- **${i.title}** — ${i.action}`);
    }
    lines.push('');
  }

  const ct = insights.clearTime;
  if (ct.cleared > 0 && typeof ct.medianHours === 'number') {
    lines.push('## Unblocking');
    const moved =
      typeof ct.priorMedianHours === 'number' ? ` (was ${Math.round(ct.priorMedianHours)}h)` : '';
    lines.push(
      `- Median time to clear a blocker: **${Math.round(ct.medianHours)}h**${moved}, across ${ct.cleared} cleared`,
    );
    lines.push('');
  }

  if (digest.projects.length) {
    lines.push('## Projects');
    for (const p of digest.projects.slice(0, 6)) {
      lines.push(`- **${p.name}** — ${p.shipped} shipped, ${p.trend}`);
    }
    lines.push('');
  }

  lines.push(
    `_Generated from ${digest.coveredMemberIds.length} member report${digest.coveredMemberIds.length === 1 ? '' : 's'}. ` +
      'Scores describe the work, not the people._',
  );
  return lines.join('\n');
}
