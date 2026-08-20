import { Injectable, NotFoundException } from '@nestjs/common';
import { recordCoordinationLookup } from './collab-metrics.js';
import type { OrgRole } from '../orgs/orgs.types.js';
import { normalizeProjectKey } from './project-registry.js';
import { ProjectFileContextService } from './project-file-context.service.js';
import { contributorsForPath } from './path-knowledge.js';

/** Contributors returned, busiest first. A ranked answer, not a directory. */
const MAX_PEOPLE = 10;

export interface PathKnowledgeResult {
  projectKey: string;
  projectName: string;
  path: string;
  /** False when org.workDetail is off — the data simply does not exist. */
  available: boolean;
  people: {
    memberId: string;
    name: string;
    sessionCount: number;
    lastTouchedAt: string;
    sampleSessionIds: string[];
  }[];
}

/**
 * "Who has worked on this file?" — the read path over Tier-1½ file sets.
 *
 * Single-purpose on purpose. It is NOT a Context Hub: it owns one question, and
 * it borrows every door rather than inventing one.
 *
 * ── AUTHORIZATION ──────────────────────────────────────────────────────────
 * Two gates, in order:
 *
 *   1. The PROJECT door — DocService.canRead, the same rule that governs the
 *      project's docs: org staff, the roster, a teammate of someone on it, or
 *      an ACTIVE collaboration grant. No new scope, no widening.
 *
 *   2. The NAMING rule — who may be named once you are through the door.
 *      Teammates are nameable as everywhere else. A COLLABORATOR is also shown
 *      the project's own contributors, because the alternative is a tool that
 *      answers "nobody" for the one person it exists to serve: a collaborator
 *      is deliberately not a teammate of anyone on the project. That is the
 *      point of Collab, and the collaborators panel already names grant holders
 *      to anyone who can see the project.
 *
 *      `hideFromPeers` is applied explicitly on that branch. listTeammateIds
 *      already strips hidden people for the teammate branch, but the grant
 *      branch does not run through it, so the exclusion is re-applied here —
 *      someone who opted out of peer visibility stays out.
 *
 * Never returns anyone's file list, only counts and recency: file sets are
 * stripped from every client payload today and this must not reintroduce them.
 */
@Injectable()
export class PathKnowledgeService {
  constructor(private readonly ctx: ProjectFileContextService) {}

  async whoKnows(
    actorId: string,
    projectKey: string,
    path: string,
    actorRole?: OrgRole,
  ): Promise<PathKnowledgeResult> {
    // Phase D: asking who knows a file, shortly after seeing an overlap, is the
    // closest thing to a coordination action the product currently offers. Only
    // a counter results — the arguments are hashed away inside.
    recordCoordinationLookup(actorId, projectKey ?? '');
    const cleanPath = (path ?? '').trim();
    if (!cleanPath) throw new NotFoundException('A path is required.');

    // Project door, roster, history floor and workDetail all resolve here — one
    // implementation shared with the live-overlap read, so the two cannot drift.
    const { project, roster, snapshots, workDetail, registry } = await this.ctx.load(
      actorId,
      projectKey,
      actorRole,
    );
    const base = { projectKey: project.key, projectName: project.name, path: cleanPath };
    if (!workDetail) return { ...base, available: false, people: [] };

    const accepted = new Set(registry.namesOf(project.key));
    const found = contributorsForPath(snapshots, accepted, normalizeProjectKey, cleanPath);
    const nameable = await this.ctx.nameableFilter(actorId, project.key, roster, actorRole);

    const people: PathKnowledgeResult['people'] = [];
    for (const c of found) {
      if (people.length >= MAX_PEOPLE) break;
      if (!nameable(c.memberId)) continue;
      people.push({
        memberId: c.memberId,
        name: await this.ctx.displayName(c.memberId),
        sessionCount: c.sessionCount,
        lastTouchedAt: c.lastTouchedAt,
        sampleSessionIds: c.sampleSessionIds,
      });
    }
    return { ...base, available: true, people };
  }
}
