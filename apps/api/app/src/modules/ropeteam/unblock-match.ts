import type { TeamDigestItem } from './ropeteam.types.js';

export interface UnblockMatch {
  blockedId: string;
  solverId: string;
  solverTitle: string;
  solverSessionId: string;
  project: string;
}

const STOPWORDS = new Set([
  'this',
  'that',
  'with',
  'from',
  'have',
  'been',
  'were',
  'what',
  'when',
  'while',
  'about',
  'into',
  'need',
  'needs',
  'still',
  'cannot',
  'could',
  'would',
  'should',
  'their',
  'there',
  'which',
  'work',
  'working',
  'stuck',
  'blocked',
  'waiting',
  'trying',
]);

const tokenize = (text: string): Set<string> => {
  const out = new Set<string>();
  for (const raw of text.toLowerCase().split(/[^a-z0-9]+/)) {
    if (raw.length >= 4 && !STOPWORDS.has(raw)) out.add(raw);
  }
  return out;
};

// The digest defaults a projectless item to 'unassigned', so two unrelated
// items would otherwise read as the same project. Treat the sentinel and the
// empty string as unknown.
const knownProject = (p: string | undefined): boolean => Boolean(p) && p !== 'unassigned';

/**
 * For each blocked member, the shipped items from OTHERS that fit what they are
 * stuck on, best first. Same project is the strong signal, a shared significant
 * word the fallback — a bare title match with no common ground is noise, and
 * never a member's own work. Ranked with a stable tiebreak so a regenerated
 * digest keeps the same order; the caller picks the first that clears opt-out
 * and visibility, so a hidden or opted-out top solver never swallows a valid
 * runner-up.
 */
export function matchUnblocks(items: TeamDigestItem[]): UnblockMatch[] {
  const blocked = items.filter(
    (i) => i.status === 'blocked' && i.memberId && i.blocker?.text?.trim(),
  );
  const shipped = items.filter(
    (i) => i.status === 'shipped' && i.memberId && i.evidence.sessionIds.length,
  );
  if (!blocked.length || !shipped.length) return [];

  const scored: { match: UnblockMatch; score: number }[] = [];
  for (const b of blocked) {
    const need = tokenize(`${b.blocker?.text ?? ''} ${b.title} ${b.bullets.join(' ')}`);
    for (const s of shipped) {
      if (s.memberId === b.memberId) continue;
      const sameProject = knownProject(b.project) && b.project === s.project;
      const has = tokenize(`${s.title} ${s.bullets.join(' ')}`);
      let overlap = 0;
      for (const w of need) if (has.has(w)) overlap += 1;
      if (!sameProject && overlap === 0) continue;
      const score = (sameProject ? 100 : 0) + overlap * 10 + (s.rubric?.impact ?? 0);
      scored.push({
        score,
        match: {
          blockedId: b.memberId,
          solverId: s.memberId,
          solverTitle: s.title,
          solverSessionId: s.evidence.sessionIds[0],
          project: sameProject ? b.project : knownProject(s.project) ? s.project : '',
        },
      });
    }
  }
  scored.sort(
    (a, z) =>
      a.match.blockedId.localeCompare(z.match.blockedId) ||
      z.score - a.score ||
      a.match.solverId.localeCompare(z.match.solverId) ||
      a.match.solverSessionId.localeCompare(z.match.solverSessionId),
  );
  return scored.map((s) => s.match);
}
