import type {
  DevSnapshot,
  TeamDigest,
  TeamDigestItem,
  TeamInsight,
  TeamInsights,
  WorkReport,
} from './ropeteam.types.js';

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
 * Expensive work only one person has touched. Not a productivity signal — a
 * staffing one: if they take leave, that project stops.
 */
export function detectConcentrationRisk(digest: TeamDigest): TeamInsight[] {
  return digest.projects
    .filter((p) => p.memberIds.length === 1 && p.costUsd >= CONCENTRATION_MIN_COST)
    .sort((a, b) => b.costUsd - a.costUsd)
    .map((p) => {
      const only = digest.items.find((i) => i.memberId === p.memberIds[0]);
      return {
        kind: 'concentration' as const,
        severity: 'medium' as const,
        title: `${only?.memberName ?? 'One person'} is the only one on ${p.name}`,
        detail: `$${Math.round(p.costUsd)} of work this window, all from one person. If they step away, it stops.`,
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
      severity: 'medium',
      title: `$${Math.round(spend)} went on complexity-1/2 work (${Math.round((spend / total) * 100)}% of spend)`,
      detail:
        'Simple work is absorbing a large share of the bill. A cheaper default model for ' +
        'routine changes usually costs nothing in speed or quality.',
      action: 'Set a model default for routine work',
      memberIds: [...new Set(trivial.map((i) => i.memberId).filter(Boolean))],
    },
  ];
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
  acknowledged: Set<string>;
  now: number;
}): TeamInsights {
  const { digest, previous, snapshots, acknowledged, now } = input;

  // When each session was last active — the evidence behind "this has stopped".
  const lastSessionAt = new Map<string, string>();
  for (const s of snapshots) {
    for (const sess of s.sessions ?? []) {
      const at = sess.endedAt || sess.startedAt;
      if (sess.sessionId && at) lastSessionAt.set(sess.sessionId, at);
    }
  }

  const insights = [
    ...detectAgingBlockers(digest.items, now),
    ...detectZombieItems(digest.items, lastSessionAt, now),
    ...detectSystemicChurn(digest.items),
    ...detectConcentrationRisk(digest),
    ...detectModelFit(digest.items),
    ...detectUnacknowledgedWins(digest.items, acknowledged),
  ];

  const RANK: Record<TeamInsight['kind'], number> = {
    'aging-blocker': 0,
    'quiet-risk': 1,
    'systemic-churn': 2,
    concentration: 3,
    'model-fit': 4,
    'unacknowledged-win': 5,
  };
  insights.sort((a, b) => {
    if (a.severity !== b.severity) return a.severity === 'high' ? -1 : 1;
    if (RANK[a.kind] !== RANK[b.kind]) return RANK[a.kind] - RANK[b.kind];
    return (b.ageHours ?? 0) - (a.ageHours ?? 0);
  });

  return {
    insights,
    deltas: computeDeltas(digest, previous),
    // The most useful thing a dashboard can say to a busy manager is "not today".
    // It only counts if it is trustworthy, which is why it excludes wins: an
    // unacknowledged win is not a reason to keep someone on the page.
    allClear: insights.every((i) => i.kind === 'unacknowledged-win'),
  };
}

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
  if (d.churnSpend > 0)
    lines.push(`- $${Math.round(d.churnSpend)} on work flagged as churning`);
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

  if (digest.projects.length) {
    lines.push('## Projects');
    for (const p of digest.projects.slice(0, 6)) {
      lines.push(
        `- **${p.name}** — $${Math.round(p.costUsd)}, ${p.shipped} shipped, ${p.trend}`,
      );
    }
    lines.push('');
  }

  lines.push(
    `_Generated from ${digest.coveredMemberIds.length} member report${digest.coveredMemberIds.length === 1 ? '' : 's'}. ` +
      'Scores describe the work, not the people._',
  );
  return lines.join('\n');
}
