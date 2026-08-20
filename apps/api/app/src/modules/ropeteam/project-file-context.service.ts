import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { currentOrgId } from '../../common/context/org-context.js';
import { callerIsOrgStaff } from '../teams/org-staff.js';
import { TeamsService } from '../teams/teams.service.js';
import { UsersService } from '../users/users.service.js';
import { OrgsRepository } from '../orgs/orgs.repository.js';
import { AppConfigService } from '../config/config.service.js';
import type { OrgRole } from '../orgs/orgs.types.js';
import { RopeteamRepository } from './ropeteam.repository.js';
import { DocService } from './doc.service.js';
import { ProjectAccessService } from './project-access.service.js';
import { ProjectRegistry } from './project-registry.js';
import { clipSnapshotToFloor, historyFloorMsFrom } from './history-floor.js';
import type { DevSnapshot, RopeProject } from './ropeteam.types.js';

/**
 * The gate every file-level read shares: resolve the project, prove the caller
 * may see it, and load exactly the snapshots that project's roster owns.
 *
 * Extracted because "who knows this path" and "who am I colliding with" ask the
 * same three questions before they diverge, and two copies of an authorization
 * rule is one copy too many — the second one drifts.
 *
 * NOT a Context Hub. It answers no product question of its own; it hands its
 * callers a checked, clipped, roster-scoped set of snapshots and stops.
 */
export interface ProjectFileContext {
  project: RopeProject;
  /** The derived roster — who has actually worked on this project. */
  roster: Set<string>;
  /** Roster snapshots, history-floor clipped. Empty when workDetail is off. */
  snapshots: DevSnapshot[];
  /** False when org.workDetail is off — the file sets were never synced. */
  workDetail: boolean;
  registry: ProjectRegistry;
}

@Injectable()
export class ProjectFileContextService {
  constructor(
    private readonly repo: RopeteamRepository,
    private readonly doc: DocService,
    private readonly projectAccess: ProjectAccessService,
    private readonly teams: TeamsService,
    private readonly users: UsersService,
    private readonly orgs: OrgsRepository,
    private readonly cfg: AppConfigService,
  ) {}

  /**
   * Throws unless the caller may see the project. Returns no snapshots at all
   * when `org.workDetail` is off, so a caller cannot accidentally read file
   * sets that the org never agreed to collect.
   */
  async load(
    actorId: string,
    projectKey: string,
    actorRole?: OrgRole,
    // Commit metadata is not Tier-1½ file data — a sha reveals less than a
    // session title, which this audience can already read — so that reader opts
    // out of the workDetail gate. File-level readers must never pass false.
    opts: { requireWorkDetail?: boolean } = {},
  ): Promise<ProjectFileContext> {
    const registry = new ProjectRegistry(await this.repo.listProjects());
    const project = registry.resolve(projectKey);
    // Unknown and forbidden stay indistinguishable to a prober.
    if (!project) throw new NotFoundException('Unknown project.');
    if (!(await this.doc.canRead(actorId, project.key, actorRole))) {
      throw new ForbiddenException('This project is not visible to you.');
    }

    const roster = new Set(project.members.map((m) => m.memberId));
    const org = await this.orgs.findById(currentOrgId());
    const workDetail = org?.workDetail === true || org?.transcriptSync === true;
    if (!workDetail && opts.requireWorkDetail !== false) {
      return { project, roster, snapshots: [], workDetail: false, registry };
    }

    const floor = historyFloorMsFrom(
      (process.env.ROPETEAM_HISTORY_FROM ?? '').trim() || this.cfg.ropeteam.historyFrom,
    );
    // Point reads for the roster, NOT a scan of every snapshot in the org. The
    // scan was also silently truncated at 1000 rows, so this is both cheaper and
    // correct at any org size.
    //
    // The ACTOR is always included, roster or not: a collaborator who has just
    // started working here may not have synced enough to appear on the derived
    // roster yet, and computing someone's own overlaps without their own file
    // set silently answers "no collisions".
    const wanted = new Set([...roster, actorId]);
    const snapshots = (await this.repo.listSnapshotsForMembers([...wanted]))
      .map((s) => clipSnapshotToFloor(s, floor))
      // Private sessions never contribute to a file-level read. Ingest already
      // refuses them and the client excludes them at source, so this is defence
      // in depth against a retroactive marking that raced a sync — the same
      // re-check DocService.collectEvidence makes for the same reason.
      .map((s) => ({ ...s, sessions: (s.sessions ?? []).filter((x) => !x.private) }));
    // The COMPUTED knob, not a literal. Callers that pass requireWorkDetail:
    // false reach this line with the knob off (they wanted the snapshots for
    // ungated data like commit shas), and a hardcoded `true` here told them the
    // org had opted into file sets when it had not. Callers on the default path
    // only get here when the knob is on, so nothing changes for them.
    return { project, roster, snapshots, workDetail, registry };
  }

  /**
   * Who this actor may see NAMED on this project.
   *
   * Teammates as everywhere else, plus — for anyone with project-level access,
   * whether by roster or by an active grant — that project's own contributors.
   * Both halves are load-bearing: a collaborator is deliberately not a teammate
   * of anyone on the project, and two people can work one project without
   * sharing a team.
   *
   * `hideFromPeers` is re-applied on the project branch: listTeammateIds already
   * strips hidden people, but that branch does not run through it.
   */
  async nameableFilter(
    actorId: string,
    project: Pick<RopeProject, 'key' | 'createdBy'>,
    roster: ReadonlySet<string>,
    actorRole?: OrgRole,
  ): Promise<(memberId: string) => boolean> {
    if (callerIsOrgStaff(actorRole)) return () => true;
    const teammates = await this.teams.listTeammateIds(actorId);
    // Same rule as the read door: project-level access is an active grant or
    // being the FOUNDER — never a bare touch-roster entry. Without this a
    // self-admitted member (or a teammate-of-a-member) could name the project's
    // whole contributor list, which is exactly the context the read fix denies
    // them. A revoked collaborator likewise loses it, keeping only teammates.
    const grant = await this.projectAccess.grantStatus(project.key, actorId);
    const viaProject =
      grant === 'active' || (grant === null && project.createdBy != null && project.createdBy === actorId);
    const hidden = viaProject ? await this.users.listHiddenFromPeers() : new Set<string>();
    return (memberId: string) => {
      if (memberId === actorId) return true;
      if (teammates.has(memberId)) return true;
      return viaProject && roster.has(memberId) && !hidden.has(memberId);
    };
  }

  /** Display name for a member id — the one place this lookup lives. */
  async displayName(memberId: string): Promise<string> {
    const u = await this.users.findByIdOrNull(memberId);
    return u?.name ?? u?.email ?? memberId;
  }
}
