import type { DiffDocument, DiffFile } from './types.js';

/**
 * Mark the files in someone else's diff that the reader has also been editing.
 *
 * This is the one thing a general-purpose diff viewer cannot do, and it is the
 * reason a collaborator opens a teammate's change at all: not to read it, but
 * to find out whether it lands on top of their own work.
 *
 * ── PURE, AND DELIBERATELY SO ──────────────────────────────────────────────
 * Takes the reader's own file paths as an argument and fetches nothing. The
 * caller already holds them — Workbench polls live overlap for the rail — so
 * marking a diff introduces no request, no storage and no new data of any kind.
 *
 * ── WHY FALSE NEGATIVES ARE THE ACCEPTED FAILURE ───────────────────────────
 * The overlap feed is capped (`moreSharedFiles` counts what was left out), so
 * a file the reader really did edit can be missing from `mine`. That yields an
 * unmarked file, never a wrongly-marked one. A missing flag costs a glance; a
 * false one would send someone to re-check work that never collided.
 */

/** Repo-relative paths differ only in noise; compare them on their real shape. */
function normalize(path: string): string {
  return String(path || '')
    .trim()
    .replace(/^\.\//, '')
    .replace(/^\/+/, '')
    .replace(/\/+$/, '');
}

export function overlapSet(paths: Iterable<string>): Set<string> {
  const out = new Set<string>();
  for (const p of paths ?? []) {
    const n = normalize(p);
    if (n) out.add(n);
  }
  return out;
}

/** Does this file touch anything the reader edited? Renames count on BOTH names. */
export function fileOverlaps(file: DiffFile, mine: ReadonlySet<string>): boolean {
  if (!mine || mine.size === 0) return false;
  if (mine.has(normalize(file.path))) return true;
  // A rename moves work the reader may have done under the OLD name — that is
  // still a collision, and the name it happened under is the one they know.
  if (file.previousPath && mine.has(normalize(file.previousPath))) return true;
  return false;
}

/**
 * A copy of `doc` with `overlapsMine` set per file.
 *
 * Returns the document unchanged when there is nothing to compare against, so
 * a caller with no overlap data renders exactly what it would have before —
 * absent data must never look like "no overlap".
 */
export function markOverlaps(
  doc: DiffDocument,
  mine: ReadonlySet<string> | Iterable<string> | null | undefined,
): DiffDocument {
  if (!doc) return doc;
  const set = mine instanceof Set ? mine : mine ? overlapSet(mine) : null;
  if (!set || set.size === 0) return doc;
  return {
    ...doc,
    files: doc.files.map((f) => {
      const hit = fileOverlaps(f, set);
      // Leave the field ABSENT rather than false: "not marked" and "known not
      // to overlap" are different claims, and only one of them is earned here.
      return hit ? { ...f, overlapsMine: true } : f;
    }),
  };
}
