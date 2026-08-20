import { Injectable } from '@nestjs/common';
import type { OrgRole } from '../orgs/orgs.types.js';
import { ProjectFileContextService } from './project-file-context.service.js';
import { normalizeProjectKey } from './project-registry.js';
import type { CommitRef } from './ropeteam.types.js';

/** Commits returned. A recent-activity list, not a history browser. */
export const MAX_COMMITS = 25;

/**
 * How long uncommitted work counts as "in progress right now".
 *
 * Uncommitted shape is measured when a session syncs; a working tree from last
 * week is stale news, not current work. 72h matches the live-overlap intuition
 * (a window of hours-to-days) rather than the weekly digest's.
 */
export const IN_PROGRESS_WINDOW_MS = 72 * 3600_000;

/**
 * One member's work-in-flight, as COUNTS ONLY.
 *
 * Deliberately narrower than the live-overlap shapes: overlap names the shared
 * paths because the reader already edits them; this row is project-wide, so it
 * carries no paths at all — how many files, how big, how recent, and whose.
 * The content of uncommitted work stays on its author's machine per the
 * standing session-patches ruling (DEFER, collab-session-patches-decision.md).
 */
export interface InProgressWork {
  memberId: string;
  memberName: string;
  sessionId: string;
  sessionTitle?: string;
  /** How many files carry uncommitted edits. Never which. */
  files: number;
  added: number;
  removed: number;
  /** When the working tree was measured, ISO. */
  at: string;
}

export interface ProjectCommit extends CommitRef {
  /** Who landed it. */
  memberId: string;
  memberName: string;
  /** The session it came out of — a pointer, never its content. */
  sessionId: string;
  sessionTitle?: string;
}

/**
 * Recent committed changes on a project — METADATA ONLY.
 *
 * The whole point of this feature is what it does NOT do: Ropeteam stores a
 * sha, a branch and a remote, and stops. A collaborator inspects the change by
 * running `git show` against THEIR OWN clone, so source code is never uploaded,
 * proxied or stored here. This service could not serve a diff if it wanted to —
 * there is none to serve.
 *
 * Rides the same project door as every other Collab read, and the same session
 * pipeline as everything else: private sessions, the history floor and
 * retraction all apply because the commits live ON the sessions rather than in
 * a store of their own.
 */
@Injectable()
export class ProjectCommitsService {
  constructor(private readonly ctx: ProjectFileContextService) {}

  async recentCommits(
    actorId: string,
    projectKey: string,
    actorRole?: OrgRole,
  ): Promise<{
    projectKey: string;
    projectName: string;
    commits: ProjectCommit[];
  }> {
    // requireWorkDetail: false — a commit sha is not file-set data, and gating
    // it on Tier 1½ would hide landed work from the people it is meant for.
    const { project, roster, snapshots, registry } = await this.ctx.load(
      actorId,
      projectKey,
      actorRole,
      { requireWorkDetail: false },
    );
    const accepted = new Set(registry.namesOf(project.key));
    const nameable = await this.ctx.nameableFilter(actorId, project.key, roster, actorRole);

    const rows: ProjectCommit[] = [];
    const seen = new Set<string>();
    for (const snap of snapshots) {
      if (!nameable(snap.id)) continue;
      const memberName = await this.ctx.displayName(snap.id);
      for (const s of snap.sessions ?? []) {
        // Private sessions are already stripped by the loader; this is the
        // project filter, so another project's commits can never appear here.
        if (!s.project || !accepted.has(normalizeProjectKey(s.project))) continue;
        for (const c of s.commits ?? []) {
          if (seen.has(c.sha)) continue;
          seen.add(c.sha);
          rows.push({
            ...c,
            memberId: snap.id,
            memberName,
            sessionId: s.sessionId,
            sessionTitle: s.title,
          });
        }
      }
    }

    rows.sort((a, b) => String(b.at).localeCompare(String(a.at)));
    return {
      projectKey: project.key,
      projectName: project.name,
      commits: rows.slice(0, MAX_COMMITS),
    };
  }

  /**
   * The full change picture: what LANDED, and what is IN FLIGHT.
   *
   * Committed changes are the `recentCommits` feed — metadata only, ungated by
   * workDetail because a sha is not file-set data. In-flight work is new here:
   * per member, the size of their current uncommitted edits as counts with no
   * paths. It answers "is anyone mid-change on this project right now?" without
   * the reader having to collide with them first (live overlap only reports
   * intersections with the READER's own files).
   *
   * The in-flight half IS gated on workDetail: uncommitted shape is Tier-1½
   * data, collected only under that org knob, and this must not become the one
   * read that leaks it without the knob. `workDetail: false` in the reply says
   * "not collected", which the renderer must keep distinct from "nobody is
   * mid-change".
   */
  async recentChanges(
    actorId: string,
    projectKey: string,
    actorRole?: OrgRole,
  ): Promise<{
    projectKey: string;
    projectName: string;
    workDetail: boolean;
    commits: ProjectCommit[];
    inProgress: InProgressWork[];
  }> {
    const { project, roster, snapshots, registry, workDetail } = await this.ctx.load(
      actorId,
      projectKey,
      actorRole,
      { requireWorkDetail: false },
    );
    const accepted = new Set(registry.namesOf(project.key));
    const nameable = await this.ctx.nameableFilter(actorId, project.key, roster, actorRole);

    const commits: ProjectCommit[] = [];
    const seenSha = new Set<string>();
    const inProgress: InProgressWork[] = [];
    const cutoff = Date.now() - IN_PROGRESS_WINDOW_MS;

    for (const snap of snapshots) {
      if (!nameable(snap.id)) continue;
      const memberName = await this.ctx.displayName(snap.id);
      // Latest fresh uncommitted measurement per member — a working tree has
      // one current state, so older sessions' shapes are superseded, not added.
      let flight: InProgressWork | null = null;
      for (const s of snap.sessions ?? []) {
        if (!s.project || !accepted.has(normalizeProjectKey(s.project))) continue;
        for (const c of s.commits ?? []) {
          if (seenSha.has(c.sha)) continue;
          seenSha.add(c.sha);
          commits.push({
            ...c,
            memberId: snap.id,
            memberName,
            sessionId: s.sessionId,
            sessionTitle: s.title,
          });
        }
        if (!workDetail) continue;
        const u = s.uncommitted;
        if (!u || !u.at) continue;
        const measured = Date.parse(u.at);
        if (Number.isNaN(measured) || measured < cutoff) continue;
        if (!flight || u.at > flight.at) {
          flight = {
            memberId: snap.id,
            memberName,
            sessionId: s.sessionId,
            sessionTitle: s.title,
            files: Array.isArray(u.files) ? u.files.length : 0,
            added: Number.isFinite(u.added) ? u.added : 0,
            removed: Number.isFinite(u.removed) ? u.removed : 0,
            at: u.at,
          };
        }
      }
      if (flight && (flight.added > 0 || flight.removed > 0 || flight.files > 0)) {
        inProgress.push(flight);
      }
    }

    commits.sort((a, b) => String(b.at).localeCompare(String(a.at)));
    inProgress.sort((a, b) => b.at.localeCompare(a.at));
    return {
      projectKey: project.key,
      projectName: project.name,
      workDetail,
      commits: commits.slice(0, MAX_COMMITS),
      inProgress,
    };
  }
}
