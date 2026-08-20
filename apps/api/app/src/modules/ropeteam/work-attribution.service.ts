import { BadRequestException, Injectable } from '@nestjs/common';
import type { OrgRole } from '../orgs/orgs.types.js';
import { ProjectFileContextService } from './project-file-context.service.js';
import { RopeteamRepository } from './ropeteam.repository.js';
import { normalizeProjectKey } from './project-registry.js';
import {
  attributeFeature,
  memberWork,
  type FeatureAttribution,
  type MemberAttribution,
  type MemberWork,
} from './work-attribution.js';

/** A member row as rendered — attribution plus the display name it may carry. */
export type NamedMemberAttribution = MemberAttribution & { memberName: string };

export interface WorkAttributionResult {
  projectKey: string;
  projectName: string;
  workDetail: boolean;
  feature?: Omit<FeatureAttribution, 'members'> & { members: NamedMemberAttribution[] };
  member?: {
    resolution: 'ok' | 'not-found' | 'ambiguous';
    /** Display names of the candidates, when ambiguous. Never ids. */
    candidates?: string[];
    memberName?: string;
    work?: MemberWork | null;
  };
}

/**
 * The door-and-names wrapper around `work-attribution.ts`.
 *
 * Same shape as PathKnowledgeService: `ProjectFileContextService.load` resolves
 * the project door, the roster, the history floor and the workDetail knob in
 * one place; `nameableFilter` decides who may be NAMED to this caller; the pure
 * module does the arithmetic. Nothing here computes evidence, and nothing in
 * the pure module touches authorization — the same split every Collab read
 * uses, so this surface cannot drift into its own rules.
 */
@Injectable()
export class WorkAttributionService {
  constructor(
    private readonly ctx: ProjectFileContextService,
    private readonly repo: RopeteamRepository,
  ) {}

  async attribute(
    actorId: string,
    projectKey: string,
    query: { feature?: string; member?: string },
    actorRole?: OrgRole,
  ): Promise<WorkAttributionResult> {
    const feature = (query.feature ?? '').trim().slice(0, 200);
    const member = (query.member ?? '').trim().slice(0, 120);
    if (!feature && !member) {
      throw new BadRequestException('Ask about a feature, a person, or both.');
    }

    // requireWorkDetail: false — attribution works from titles, commits and
    // decisions even when file sets were never collected; the file lists are
    // simply absent then, and the reply says which knob is off.
    const { project, roster, snapshots, registry, workDetail } = await this.ctx.load(
      actorId,
      projectKey,
      actorRole,
      { requireWorkDetail: false },
    );
    const accepted = new Set(registry.namesOf(project.key));
    const nameable = await this.ctx.nameableFilter(actorId, project.key, roster, actorRole);
    // Only people this caller may see named can appear in ANY answer — the
    // same rule the overlap and path-knowledge reads apply.
    const visible = snapshots.filter((s) => nameable(s.id));
    const nowMs = Date.now();

    const out: WorkAttributionResult = {
      projectKey: project.key,
      projectName: project.name,
      workDetail,
    };

    if (feature) {
      const decisionsDoc = await this.repo.getProjectDoc(project.key, 'decisions');
      const attributed = attributeFeature(
        visible,
        accepted,
        normalizeProjectKey,
        decisionsDoc?.entries ?? [],
        feature,
        { workDetail, nowMs },
      );
      out.feature = {
        ...attributed,
        members: await Promise.all(
          attributed.members.map(async (m) => ({
            ...m,
            memberName: await this.ctx.displayName(m.memberId),
          })),
        ),
      };
    }

    if (member) {
      // Resolve a display name the way a human typed it: case-insensitive
      // containment against the names this caller may see. Ambiguity and
      // absence are ANSWERS, never silently resolved — naming the wrong person
      // sends the asker to interrupt someone who never touched the work.
      const candidates: { id: string; name: string }[] = [];
      const needle = member.toLowerCase();
      for (const s of visible) {
        const name = await this.ctx.displayName(s.id);
        if (name.toLowerCase().includes(needle)) candidates.push({ id: s.id, name });
      }
      if (candidates.length === 0) {
        out.member = { resolution: 'not-found' };
      } else if (candidates.length > 1) {
        out.member = { resolution: 'ambiguous', candidates: candidates.map((c) => c.name) };
      } else {
        const picked = candidates[0];
        out.member = {
          resolution: 'ok',
          memberName: picked.name,
          work: memberWork(
            visible.find((s) => s.id === picked.id),
            accepted,
            normalizeProjectKey,
            { workDetail, nowMs },
          ),
        };
      }
    }

    return out;
  }
}
