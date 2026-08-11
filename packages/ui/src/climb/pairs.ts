import type { SessionSummary } from '@ropeteam/contracts';
import type {
  ClimbDigest,
  ClimbFacts,
  ClimbRecentSession,
  ClimbSignals,
  ClimbWorkPair,
} from './types.js';

/**
 * The digest → wall derivation both apps used to carry separately. Candidate
 * for @ropeteam/core once a third caller shows up — it's pure data shaping
 * with no React in it.
 */

const WEEK_MS = 7 * 86_400_000;

interface SessionCarrier {
  sessions?: SessionSummary[] | null;
}

/**
 * Dominant shared project this week — tokens decide; private sessions never
 * place anyone.
 */
export const dominantProject = (sessions?: SessionSummary[] | null): string => {
  const weekAgo = Date.now() - WEEK_MS;
  const totals = new Map<string, number>();
  for (const s of sessions ?? []) {
    if (s.private || !s.project) continue;
    const ts = Date.parse(s.endedAt ?? s.startedAt ?? '');
    if (!Number.isFinite(ts) || ts < weekAgo) continue;
    totals.set(s.project, (totals.get(s.project) ?? 0) + (s.tokens?.total ?? 0) + 1);
  }
  let best = '';
  let bestV = -1;
  for (const [name, v] of [...totals.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    if (v > bestV) {
      best = name;
      bestV = v;
    }
  }
  return best || 'No project';
};

/** Newest shared sessions with something to say — the hover card's history. */
export const recentSharedSessions = (
  sessions?: SessionSummary[] | null,
  limit = 2,
): ClimbRecentSession[] =>
  [...(sessions ?? [])]
    .filter((s) => !s.private && (s.title || s.description))
    .sort((a, b) => (b.endedAt ?? '').localeCompare(a.endedAt ?? ''))
    .slice(0, limit)
    .map((s) => ({
      id: s.sessionId,
      title: s.title || s.description || '',
      project: s.project || '',
      endedAt: s.endedAt || '',
    }));

/**
 * Reshape a digest for the wall: per-member work-item facts (impact = Σ
 * rubric.impact of shipped items), insights pinned to their people, and
 * who-worked-with-whom pairs — the digest's calibrated project view unioned
 * with live synced sessions (keyed by member id) so the wiring stays current
 * between digests. An empty or missing digest is null: the wall falls back to
 * activity sizing with an honest note in the rail.
 */
export function buildClimbSignals(
  digest: ClimbDigest | null | undefined,
  devices: Record<string, SessionCarrier>,
): ClimbSignals | null {
  if (!digest || !(digest.headline || (digest.items ?? []).length)) return null;

  const facts = new Map<string, ClimbFacts>();
  for (const it of digest.items ?? []) {
    const f = facts.get(it.memberId) ?? { shipped: 0, doing: 0, blocked: 0, impact: 0 };
    if (it.status === 'shipped') {
      f.shipped += 1;
      f.impact += it.rubric?.impact ?? 0;
    } else if (it.status === 'blocked') f.blocked += 1;
    else f.doing += 1;
    facts.set(it.memberId, f);
  }

  const insights = digest.insights ?? [];
  const insightsBy = new Map<string, ClimbSignals['insights']>();
  for (const ins of insights) {
    for (const id of ins.memberIds ?? []) {
      const list = insightsBy.get(id) ?? [];
      list.push(ins);
      insightsBy.set(id, list);
    }
  }

  const byProject = new Map<string, { ids: Set<string>; churn: boolean }>();
  for (const p of digest.projects ?? []) {
    byProject.set(p.name, { ids: new Set(p.memberIds ?? []), churn: p.trend === 'churning' });
  }
  const weekAgo = Date.now() - WEEK_MS;
  for (const [id, dev] of Object.entries(devices)) {
    for (const s of dev.sessions ?? []) {
      if (!s.project || !s.startedAt || Date.parse(s.startedAt) < weekAgo) continue;
      const entry = byProject.get(s.project) ?? { ids: new Set<string>(), churn: false };
      entry.ids.add(id);
      byProject.set(s.project, entry);
    }
  }
  const pairs = new Map<string, ClimbWorkPair>();
  for (const [name, entry] of byProject) {
    const ids = [...entry.ids].sort();
    for (let i = 0; i < ids.length; i++) {
      for (let j = i + 1; j < ids.length; j++) {
        const key = `${ids[i]}:${ids[j]}`;
        const pair = pairs.get(key) ?? { a: ids[i], b: ids[j], projects: [], churn: false };
        pair.projects.push(name);
        pair.churn = pair.churn || entry.churn;
        pairs.set(key, pair);
      }
    }
  }

  let maxImpact = 0;
  for (const f of facts.values()) maxImpact = Math.max(maxImpact, f.impact);

  return {
    facts,
    insightsBy,
    insights,
    workPairs: [...pairs.values()],
    covered: new Set(digest.coveredMemberIds ?? []),
    maxImpact,
    windowLabel: digest.windowLabel || 'This Week',
    windowFrom: digest.windowFrom,
    allClear: Boolean(digest.allClear),
  };
}
