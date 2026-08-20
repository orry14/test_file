import type { DevSnapshot, SessionSummary } from './ropeteam.types.js';
import { stoplisted } from './work-overlap.js';

/**
 * "Who has worked on src/auth/oauth.ts?" — deterministic, no model.
 *
 * Arithmetic over the Tier-1½ file sets the digest already collects
 * (`SessionSummary.files.edited`, synced only under `org.workDetail`). Same
 * discipline as work-overlap.ts, which this borrows its stoplist from:
 *
 *   · EDITS only. Reading a file is not knowing it.
 *   · Lockfiles, build output and vendored paths never count.
 *   · Private sessions never count — the caller clips those out before here.
 *
 * Returns COUNTS and RECENCY per person. It deliberately never returns anyone's
 * file list: file sets are stripped from every client payload today
 * (getMemberSnapshot drops `sess.files`), and this tool must not become the
 * back door that reintroduces them.
 */

/** Normalize a repo-relative path for comparison. */
export function normalizePath(raw: string): string {
  return String(raw || '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/^\/+/, '')
    .toLowerCase();
}

/**
 * Does a stored path answer a query path?
 *
 * Exact match, or a suffix match on a segment boundary — a member asks about
 * `src/auth/oauth.ts` while the stored path may be repo-relative from a
 * different root, and `auth/oauth.ts` should still find it. Suffix matching is
 * anchored at `/` so `oauth.ts` never matches `not-oauth.ts`.
 */
export function pathMatches(stored: string, query: string): boolean {
  if (!stored || !query) return false;
  if (stored === query) return true;
  return stored.endsWith(`/${query}`) || query.endsWith(`/${stored}`);
}

export interface PathContributor {
  memberId: string;
  /** Sessions in which this member EDITED the path. */
  sessionCount: number;
  /** Last edit, ISO — keyed on the session's last activity. */
  lastTouchedAt: string;
  /** A few session ids as evidence, newest first. Pointers, never content. */
  sampleSessionIds: string[];
}

/** How many session ids ride along as evidence per person. */
export const MAX_SAMPLE_SESSIONS = 3;

/**
 * Contributors to one path, busiest first, then most recent.
 *
 * `snapshots` must already be clipped to the history floor and filtered to the
 * project's roster by the caller — this function does arithmetic, not
 * authorization.
 */
export function contributorsForPath(
  snapshots: Pick<DevSnapshot, 'id' | 'sessions'>[],
  acceptedProjectKeys: ReadonlySet<string>,
  normalizeProjectKey: (name: string) => string,
  queryPath: string,
): PathContributor[] {
  const query = normalizePath(queryPath);
  if (!query || stoplisted(query)) return [];

  const acc = new Map<string, { sessions: Map<string, string> }>();
  for (const snap of snapshots) {
    for (const s of (snap.sessions ?? []) as SessionSummary[]) {
      if (s.private) continue;
      if (!s.project || !acceptedProjectKeys.has(normalizeProjectKey(s.project))) continue;
      const edited = s.files?.edited;
      if (!edited?.length) continue;
      const hit = edited.some((f) => {
        const p = normalizePath(f);
        return !stoplisted(p) && pathMatches(p, query);
      });
      if (!hit) continue;
      const at = s.endedAt ?? s.startedAt ?? '';
      let cur = acc.get(snap.id);
      if (!cur) {
        cur = { sessions: new Map() };
        acc.set(snap.id, cur);
      }
      cur.sessions.set(s.sessionId, at);
    }
  }

  return [...acc.entries()]
    .map(([memberId, v]) => {
      const ordered = [...v.sessions.entries()].sort((a, b) => b[1].localeCompare(a[1]));
      return {
        memberId,
        sessionCount: ordered.length,
        lastTouchedAt: ordered[0]?.[1] ?? '',
        sampleSessionIds: ordered.slice(0, MAX_SAMPLE_SESSIONS).map(([id]) => id),
      };
    })
    .sort(
      (a, b) => b.sessionCount - a.sessionCount || b.lastTouchedAt.localeCompare(a.lastTouchedAt),
    );
}
