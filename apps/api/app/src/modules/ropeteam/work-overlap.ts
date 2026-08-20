import type { DevSnapshot } from './ropeteam.types.js';

/**
 * Deterministic Tier-1½ evidence: who edited WHAT part of each project this
 * window. Collision detection is arithmetic on these sets — the model only
 * ever narrates the result, because "same project" told it nothing and it
 * filled the gap with confident prose — the measured incident where the digest
 * named a coordination problem three people building different parts of one
 * client API never had.
 *
 * Rules that keep it from crying wolf: EDITS only (reading isn't colliding),
 * lockfiles/generated/vendored paths never count, and a pair fires only on
 * shared files — shared directories merely corroborate.
 */

const STOP_FILES = new Set([
  'package-lock.json',
  'pnpm-lock.yaml',
  'yarn.lock',
  'cargo.lock',
  'composer.lock',
  'gemfile.lock',
  'go.sum',
  'poetry.lock',
  'bun.lockb',
]);
const STOP_DIR_RE =
  /(^|\/)(node_modules|dist|build|out|vendor|coverage|__snapshots__|\.next|\.turbo)(\/|$)/;
const STOP_FILE_RE = /\.(min\.(js|css)|map|snap)$/i;

export function stoplisted(path: string): boolean {
  const lower = path.toLowerCase();
  if (STOP_FILES.has(lower.split('/').pop() ?? '')) return true;
  if (STOP_DIR_RE.test(lower)) return true;
  return STOP_FILE_RE.test(lower);
}

const dirOf = (p: string): string => {
  const i = p.lastIndexOf('/');
  return i < 0 ? '.' : p.slice(0, i);
};

export interface AreaFingerprint {
  memberId: string;
  project: string;
  /** Edited files, stoplist-filtered, repo-relative, sorted. */
  files: string[];
  /** Their directories, deduped, sorted. */
  dirs: string[];
}

/**
 * One fingerprint per member per project, from the sessions active in the
 * window. Keyed on LAST activity like the history floor — sessions span
 * weeks, and the work in them is current as long as they are.
 */
export function areaFingerprints(
  snapshots: Pick<DevSnapshot, 'id' | 'sessions'>[],
  windowFromMs: number,
  // The upper bound matters for CLOSED windows: reading last week's digest on
  // a Monday must not count this week's edits as last week's collisions.
  windowToMs?: number,
): AreaFingerprint[] {
  const acc = new Map<string, { memberId: string; project: string; files: Set<string> }>();
  for (const snap of snapshots) {
    for (const s of snap.sessions ?? []) {
      if (!s.project || !s.files?.edited?.length) continue;
      const at = Date.parse(s.endedAt ?? s.startedAt ?? '');
      if (Number.isNaN(at) || at < windowFromMs) continue;
      if (windowToMs !== undefined && at >= windowToMs) continue;
      const key = `${snap.id}\u0000${s.project}`;
      let cur = acc.get(key);
      if (!cur) {
        cur = { memberId: snap.id, project: s.project, files: new Set() };
        acc.set(key, cur);
      }
      for (const f of s.files.edited) if (!stoplisted(f)) cur.files.add(f);
    }
  }
  return [...acc.values()]
    .filter((f) => f.files.size)
    .map((f) => ({
      memberId: f.memberId,
      project: f.project,
      files: [...f.files].sort(),
      dirs: [...new Set([...f.files].map(dirOf))].sort(),
    }));
}

/** Uncommitted size for one file — counts only, never content. */
export interface FileShape {
  path: string;
  added: number;
  removed: number;
}

/**
 * Per member, per project: how big their uncommitted work is, by file.
 *
 * The deliberate alternative to session patches. Overlap already says a
 * collision exists; this says how big it is, so a reader can tell a typo fix
 * from a rewrite — with no diff, no hunks and no file contents anywhere in the
 * path. Every value here is a line count the member's own git produced.
 *
 * Keyed by member AND project on purpose. `src/index.ts` exists in most
 * repositories, so a member's uncommitted work on that path in project A must
 * never be reported as their work on the same path in project B. Same reason
 * `areaFingerprints` keys the way it does.
 *
 * Later sessions win for a given path: the working tree has one current state,
 * and the most recently measured session is the closest reading of it.
 */
export function uncommittedShapes(
  snapshots: Pick<DevSnapshot, 'id' | 'sessions'>[],
  windowFromMs: number,
  windowToMs?: number,
): { memberId: string; project: string; files: Map<string, FileShape> }[] {
  const acc = new Map<string, { memberId: string; project: string; files: Map<string, FileShape>; at: Map<string, number> }>();
  for (const snap of snapshots) {
    for (const s of snap.sessions ?? []) {
      if (!s.project || !s.uncommitted?.files?.length) continue;
      const at = Date.parse(s.endedAt ?? s.startedAt ?? '');
      if (Number.isNaN(at) || at < windowFromMs) continue;
      if (windowToMs !== undefined && at >= windowToMs) continue;
      const key = `${snap.id}\u0000${s.project}`;
      let cur = acc.get(key);
      if (!cur) {
        cur = { memberId: snap.id, project: s.project, files: new Map(), at: new Map() };
        acc.set(key, cur);
      }
      for (const f of s.uncommitted.files) {
        if (!f || typeof f.path !== 'string' || stoplisted(f.path)) continue;
        const prev = cur.at.get(f.path);
        if (prev !== undefined && prev >= at) continue;
        cur.at.set(f.path, at);
        cur.files.set(f.path, {
          path: f.path,
          added: Number.isFinite(f.added) ? f.added : 0,
          removed: Number.isFinite(f.removed) ? f.removed : 0,
        });
      }
    }
  }
  return [...acc.values()].map(({ memberId, project, files }) => ({ memberId, project, files }));
}

export interface AreaOverlap {
  project: string;
  /** Member ids, sorted, so a pair has one identity per window. */
  a: string;
  b: string;
  sharedFiles: string[];
  sharedDirs: string[];
}

/** What one pair shares, ids sorted so a pair has one identity per window. */
export function overlapOf(x: AreaFingerprint, y: AreaFingerprint): AreaOverlap {
  const [p, q] = x.memberId < y.memberId ? [x, y] : [y, x];
  const qFiles = new Set(q.files);
  const qDirs = new Set(q.dirs);
  return {
    project: p.project,
    a: p.memberId,
    b: q.memberId,
    sharedFiles: p.files.filter((f) => qFiles.has(f)),
    sharedDirs: p.dirs.filter((d) => qDirs.has(d)),
  };
}

/** Every same-project pair where both members edited — with what they share. */
export function pairwiseOverlap(fps: AreaFingerprint[]): AreaOverlap[] {
  const byProject = new Map<string, AreaFingerprint[]>();
  for (const f of fps) {
    const list = byProject.get(f.project) ?? [];
    list.push(f);
    byProject.set(f.project, list);
  }
  const out: AreaOverlap[] = [];
  for (const [, list] of byProject) {
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        out.push(overlapOf(list[i], list[j]));
      }
    }
  }
  return out;
}

/**
 * The pairs worth a heads-up: two shared edited files, or one shared file
 * corroborated by shared directories. One shared barrel file alone with
 * otherwise disjoint areas is the normal shape of parallel work.
 */
export function collisionPairs(overlaps: AreaOverlap[]): AreaOverlap[] {
  return overlaps.filter(
    (o) => o.sharedFiles.length >= 2 || (o.sharedFiles.length === 1 && o.sharedDirs.length >= 2),
  );
}

/**
 * The LIVE threshold — one shared edited file is enough.
 *
 * Deliberately separate from collisionPairs() above, which stays exactly as it
 * was. The two answer different questions and are tuned oppositely on purpose:
 *
 *   · The weekly digest is retrospective and unsolicited. It must not cry wolf,
 *     so one shared barrel file with otherwise disjoint work does not qualify —
 *     that is the ordinary shape of parallel work over a week.
 *
 *   · The desk signal is about RIGHT NOW, over a window of hours, and it is
 *     dismissible. Two people in the same file today is exactly the thing worth
 *     saying, and saying it once costs a glance.
 *
 * Merging them would break one or the other. The window does most of the work:
 * a single shared file in a 24-hour window is a far stronger signal than the
 * same file shared somewhere across a week.
 */
export function liveCollisionPairs(overlaps: AreaOverlap[]): AreaOverlap[] {
  return overlaps.filter((o) => o.sharedFiles.length >= 1);
}
