import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import type { OrgRole } from '../orgs/orgs.types.js';
import { callerIsOrgStaff } from '../teams/org-staff.js';
import { UsersService } from '../users/users.service.js';
import { ProjectRegistry } from './project-registry.js';
import { RopeteamRepository } from './ropeteam.repository.js';
import type { RopeProject } from './ropeteam.types.js';

/** One row of the founder-management panel — a member and whether they are it. */
export interface ProjectMemberRow {
  memberId: string;
  name: string;
  isFounder: boolean;
}

export interface ProjectAdminView {
  projectKey: string;
  projectName: string;
  discoverable: boolean;
  /** Null on a legacy project whose founder was never established. */
  founder: { memberId: string; name: string } | null;
  /** The roster — the only members eligible to be named founder. */
  members: ProjectMemberRow[];
}

/**
 * Owner/admin management of the two project-entity settings that authorization
 * depends on: who the FOUNDER is (native read access) and whether the project
 * is DISCOVERABLE (requestable by non-members).
 *
 * ── WHY THIS EXISTS, AND WHY IT IS STAFF-ONLY ──────────────────────────────
 * `createdBy` is normally stamped by the server from the authenticated device
 * that first established a project, and it must never be taken from a session
 * field. But projects created before that field existed have no founder, and
 * for multi-member legacy projects the server deliberately refuses to guess
 * one. This surface is the sanctioned way to set it — an explicit act by an
 * org owner/admin, never inferred from client-supplied metadata, always
 * audited. Both settings widen or gate access, so only org staff may change
 * them; a project member (even the founder) cannot.
 *
 * Cross-org isolation is free: the repository is org-scoped, so a staff member
 * acting in their org can only resolve and mutate their own org's projects.
 */
@Injectable()
export class ProjectAdminService {
  private readonly logger = new Logger(ProjectAdminService.name);

  constructor(
    private readonly repo: RopeteamRepository,
    private readonly users: UsersService,
  ) {}

  private assertStaff(actorRole?: OrgRole): void {
    if (!callerIsOrgStaff(actorRole)) {
      // Uniform with the read door: a non-staff caller learns nothing about
      // what exists, and cannot tell "not allowed" from "no such project".
      throw new ForbiddenException('Only an org owner or admin can manage project settings.');
    }
  }

  private async resolveProject(projectKey: string): Promise<RopeProject> {
    const registry = new ProjectRegistry(await this.repo.listProjects());
    const project = registry.resolve(projectKey);
    if (!project) throw new NotFoundException('Unknown project.');
    return project;
  }

  private async viewOf(project: RopeProject): Promise<ProjectAdminView> {
    const ids = [...project.members.map((m) => m.memberId)];
    if (project.createdBy) ids.push(project.createdBy);
    const users = await this.users.findManyByIds(ids);
    const nameOf = (id: string): string => {
      const u = users.get(id);
      return u?.name ?? u?.email ?? id;
    };
    return {
      projectKey: project.key,
      projectName: project.name,
      discoverable: project.discoverable === true,
      founder: project.createdBy ? { memberId: project.createdBy, name: nameOf(project.createdBy) } : null,
      members: project.members.map((m) => ({
        memberId: m.memberId,
        name: nameOf(m.memberId),
        isFounder: m.memberId === project.createdBy,
      })),
    };
  }

  /** Inspect a project's founder, discoverability and eligible members. Staff only. */
  async inspect(projectKey: string, actorRole?: OrgRole): Promise<ProjectAdminView> {
    this.assertStaff(actorRole);
    return this.viewOf(await this.resolveProject(projectKey));
  }

  /**
   * Set the founder. Staff only, audited, and guarded against blind overwrite.
   *
   *  · The target must be a real, active member of THIS org who has ACTUALLY
   *    worked on the project (is on its roster) — you cannot anoint an outsider.
   *  · `expectedCurrentFounder` is the server-side confirmation token: the
   *    caller must state what they believe the current founder is, so two
   *    admins cannot silently clobber each other and the UI's confirmation is
   *    enforced rather than trusted. Omit it only to force with no check.
   *  · A correct existing assignment is never disturbed — a no-op returns the
   *    current view unchanged and writes nothing.
   */
  async setFounder(
    actorId: string,
    projectKey: string,
    memberId: string,
    opts: { expectedCurrentFounder?: string | null },
    actorRole?: OrgRole,
  ): Promise<ProjectAdminView> {
    this.assertStaff(actorRole);
    const project = await this.resolveProject(projectKey);
    const current = project.createdBy ?? null;

    if (
      opts.expectedCurrentFounder !== undefined &&
      (opts.expectedCurrentFounder ?? null) !== current
    ) {
      throw new ConflictException(
        'This project’s founder changed since you loaded it. Reload and confirm again.',
      );
    }

    const target = await this.users.findByIdOrNull(memberId);
    if (!target || target.status === 'deactivated') {
      throw new NotFoundException('That person is not on the roster.');
    }
    // Founder ∈ current roster: the founder is someone who genuinely worked on
    // the project, chosen from the people who did — never an arbitrary id.
    if (!project.members.some((m) => m.memberId === memberId)) {
      throw new BadRequestException(
        'The founder must be a member who has worked on this project.',
      );
    }

    if (current === memberId) return this.viewOf(project); // no-op, nothing written

    const updated: RopeProject = {
      ...project,
      createdBy: memberId,
      updatedAt: new Date().toISOString(),
    };
    await this.repo.saveProject(updated);
    // Audit: attributable, server-side, old→new. Same shape as the access log.
    this.logger.log(
      `Project founder set: ${project.key} createdBy ${current ?? '(none)'} → ${memberId} by ${actorId}`,
    );
    return this.viewOf(updated);
  }

  /** Enable or disable discovery. Staff only, audited, idempotent. */
  async setDiscoverable(
    actorId: string,
    projectKey: string,
    discoverable: boolean,
    actorRole?: OrgRole,
  ): Promise<ProjectAdminView> {
    this.assertStaff(actorRole);
    const project = await this.resolveProject(projectKey);
    if ((project.discoverable === true) === discoverable) return this.viewOf(project); // no-op

    const updated: RopeProject = {
      ...project,
      discoverable,
      updatedAt: new Date().toISOString(),
    };
    await this.repo.saveProject(updated);
    this.logger.log(
      `Project discoverability set: ${project.key} → ${discoverable} by ${actorId}`,
    );
    return this.viewOf(updated);
  }
}
