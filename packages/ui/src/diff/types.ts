/**
 * One diff, whatever produced it.
 *
 * Ropeteam will eventually show changes from four different places — a commit
 * in the reader's own clone, a teammate's uncommitted session patch, a branch
 * comparison, a pull request on a hosted provider. They differ only in where
 * the text comes from and what may be said about its author; the shape of "a
 * set of changed files, each with hunks" is identical.
 *
 * So the model is the seam. Phase 1 produces only `local-commit`, but the
 * viewer is written against this type rather than against `git show`, which is
 * what stops the next source from arriving as a second renderer.
 *
 * NOTHING here implies a server. A `DiffDocument` for a committed change is
 * built on the reader's own machine from their own clone; Ropeteam supplies the
 * sha and never the change.
 */

export type DiffSource = 'local-commit' | 'session-patch' | 'branch-compare' | 'provider-pr';

export type DiffFileStatus = 'added' | 'modified' | 'deleted' | 'renamed' | 'binary';

export type DiffLineKind =
  /** context */ ' '
  /** addition */ | '+'
  /** removal */ | '-'
  /** git's "\ No newline at end of file" — carried so it is never mistaken for content. */
  | '\\';

export interface DiffLine {
  kind: DiffLineKind;
  text: string;
  /** 1-based line number in the OLD file, absent for additions. */
  oldNumber?: number;
  /** 1-based line number in the NEW file, absent for removals. */
  newNumber?: number;
}

export interface DiffHunk {
  /** The literal `@@ -a,b +c,d @@ …` line, kept verbatim for display. */
  header: string;
  oldStart: number;
  newStart: number;
  lines: DiffLine[];
}

export interface DiffFile {
  path: string;
  /** Set only when `status === 'renamed'`. */
  previousPath?: string;
  status: DiffFileStatus;
  added: number;
  removed: number;
  /** Empty for binary files and for renames with no content change. */
  hunks: DiffHunk[];
  /**
   * The reader also edited this file recently.
   *
   * The one thing a general-purpose diff viewer cannot know and Ropeteam can.
   * Set by the caller, never by the parser.
   */
  overlapsMine?: boolean;
  /** This file's own hunks were cut short by a size cap. */
  truncated?: boolean;
}

export interface DiffOrigin {
  /** Normalized remote — credentials already stripped upstream. */
  repoRemote?: string;
  baseSha?: string;
  headSha?: string;
  branch?: string;
}

/** Whatever the freshness assessment concluded, if the caller has one. */
export interface DiffFreshness {
  state: 'current' | 'behind' | 'unknown';
  detail?: string;
}

export interface DiffDocument {
  source: DiffSource;
  origin?: DiffOrigin;
  /** Absent when the author must not be named (hideFromPeers), never faked. */
  author?: { memberId?: string; name?: string };
  /** Commit subject, patch label — whatever the source calls its title. */
  subject?: string;
  capturedAt?: string;
  files: DiffFile[];
  /**
   * The document as a whole was cut short.
   *
   * Rendered explicitly. A diff that silently stops is worse than no diff: the
   * reader concludes the change is smaller than it is.
   */
  truncated: boolean;
  freshness?: DiffFreshness;
  /**
   * This is a merge commit and git emitted no patch for it.
   *
   * `git show` suppresses the diff for merges unless asked for a combined one,
   * so the text arrives with a diffstat and zero `diff --git` sections. Without
   * this flag the viewer would report "no file changes" for a commit that
   * merged hundreds of files — the exact shape of a confidently wrong answer.
   */
  isMerge?: boolean;
  /**
   * Why this document is empty, when "empty" needs explaining.
   *
   * A comparison whose head is already contained in its base is legitimately
   * no-change under merge-base semantics — but rendering only "no file changes"
   * hides the reason and reads like a failure. The note carries it.
   */
  note?: string;
  /**
   * Lines the parser could not place. Kept rather than dropped so a malformed
   * or clipped patch degrades into "here is what we could read" instead of
   * either an exception or a confident half-truth.
   */
  unparsed?: string[];
}
