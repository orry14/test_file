/**
 * The Collab context rail's data contract.
 *
 * Every field here already exists behind an authorized Ropeteam read — the rail
 * renders what the server allows and nothing else. It performs no fetching of
 * its own: the host injects a {@link CollabDataSource}, which the desktop
 * implements over IPC and the web could implement over HTTP without touching
 * this component.
 *
 * Deliberately absent, and not addable here: transcripts, session patches, and
 * any project the caller was not granted.
 */

import type { DiffFreshness } from '../diff/types.js';

export interface CollabPrdSection {
  key: string;
  title: string;
  body: string;
}

export interface CollabProjectContext {
  projectKey: string;
  projectName: string;
  prd: {
    rev: number;
    status: 'draft' | 'reviewed';
    updatedAt: string;
    stale?: boolean;
    sections: CollabPrdSection[];
    sectionsClipped?: boolean;
  } | null;
  decisions: { count: number; updatedAt: string | null };
}

export interface CollabDecision {
  date: string;
  title: string;
  detail: string;
  sessionIds: string[];
}

export interface CollabCollaborator {
  memberId: string;
  name: string;
  status: 'pending' | 'active' | 'revoked' | 'declined';
}

export interface CollabPathPerson {
  name: string;
  sessionCount: number;
  lastTouchedAt: string;
}

/** Commit METADATA. There is no diff here — it is read from the local clone. */
export interface CollabCommit {
  sha: string;
  at: string;
  branch?: string;
  /** Normalized origin, credentials already stripped. Used ONLY to confirm a
   *  local checkout is the same repository before judging freshness. */
  remote?: string;
  memberName: string;
  sessionTitle?: string;
}

export interface CollabOverlap {
  peerId: string;
  peerName: string;
  sharedFiles: string[];
  moreSharedFiles?: number;
  /**
   * How big the peer's UNCOMMITTED work is on the shared files — counts only,
   * never content. Present per file only when a measurement exists; a file with
   * no entry has no KNOWN shape, which is not the same as a shape of zero.
   */
  sharedFileShapes?: { path: string; added: number; removed: number }[];
}

/** The result of comparing two refs in the reader's OWN clone. */
export type CollabRefCompare =
  | {
      ok: true;
      text: string;
      truncated?: boolean;
      baseSha?: string;
      headSha?: string;
      mergeBaseSha?: string;
      /** `head` is already contained in `base` — legitimately no change. */
      headIsAncestor?: boolean;
    }
  | {
      ok: false;
      reason: 'no-repo' | 'bad-ref' | 'unknown-ref' | 'unrelated' | 'diff-failed';
    };

/** The result of inspecting a commit in the reader's OWN clone. */
export type CollabCommitDiff =
  | {
      ok: true;
      text: string;
      truncated?: boolean;
      /**
       * How the reader's checkout stands against the newest commit Ropeteam
       * knows. Computed on the reader's machine from their own git; absent when
       * the host cannot or did not determine it.
       */
      freshness?: DiffFreshness;
    }
  | { ok: false; reason: 'no-repo' | 'bad-sha' | 'unknown-sha' | 'show-failed' };

/**
 * What the rail needs. Each call is expected to REJECT or resolve a falsy value
 * when the caller is not authorized — the rail renders "not available" rather
 * than inventing an explanation of its own.
 */
export interface CollabDataSource {
  projectContext(): Promise<CollabProjectContext | null>;
  decisions(): Promise<CollabDecision[]>;
  collaborators(): Promise<CollabCollaborator[]>;
  commits(): Promise<CollabCommit[]>;
  /** Who has edited `path`. Called only when a current file is known. */
  whoKnows(path: string): Promise<CollabPathPerson[]>;
  /**
   * Inspect one commit LOCALLY. Never returns a diff fetched from a server.
   *
   * `latest` is the newest commit the caller already knows about, passed so the
   * host can answer "is this checkout behind?" from local git. It carries data
   * the host already holds; nothing is sent to Ropeteam to obtain the answer.
   */
  showCommit(sha: string, latest?: { sha: string; remote?: string }): Promise<CollabCommitDiff>;
  /**
   * Compare two refs in the reader's OWN clone. Optional: a host that cannot
   * run git simply omits it and the rail offers no comparison.
   *
   * Local by construction — the diff is produced by the reader's git and no
   * request is made to Ropeteam to obtain it.
   */
  compareRefs?(base: string, head: string): Promise<CollabRefCompare>;
}
