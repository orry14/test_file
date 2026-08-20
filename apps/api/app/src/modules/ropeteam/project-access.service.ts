import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { currentOrgId } from '../../common/context/org-context.js';
import { callerIsOrgStaff } from '../teams/org-staff.js';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { UsersService } from '../users/users.service.js';
import type { OrgRole } from '../orgs/orgs.types.js';
import { RopeteamRepository } from './ropeteam.repository.js';
import { ROPETEAM_EVENTS, type ProjectAccessChangedEvent } from './ropeteam.events.js';
import { ProjectRegistry } from './project-registry.js';
import { grantWithdrawn } from './project-standing.js';
import type {
  ProjectAccess,
  ProjectAccessScope,
  ProjectAccessStatus,
  ProjectCollaborator,
  RopeProject,
} from './ropeteam.types.js';

/**
 * Project-scoped collaboration access — the grant that lets Developer B read
 * Developer A's project context without becoming A's teammate.
 *
 * ── WHY A SEPARATE DOCUMENT ────────────────────────────────────────────────
 * `RopeProject.members` looks like the obvious place to put a collaborator and
 * is exactly the wrong one: ProjectRegistry.setMemberActivity() RECOMPUTES that
 * roster from each member's synced sessions on every sync and splices out
 * anyone with no current activity. A grant written there would survive until
 * the grantee's next sync and then vanish. So the roster stays a record of
 * touch, and this document is the record of permission.
 *
 * ── WHY NOT WIDEN listTeammateIds ──────────────────────────────────────────
 * Because that set is the org's general visibility rule: it drives the Climb,
 * digests, member analytics, DM eligibility and the people directory. Adding a
 * collaborator there would silently let B DM A, see A on the org tree, and pull
 * A into manager-facing surfaces — none of which anyone asked for. A grant is a
 * NARROW second axis, consulted only by the project-context doors.
 *
 * ── WHAT A GRANT OPENS ─────────────────────────────────────────────────────
 * `scopes` today has exactly one member, `docs`: the project's PRD and decision
 * log. Transcripts, screenshots, session patches, DMs and every other project
 * are unreachable through it, because nothing else consults this service.
 * Scopes are stored per grant so a grant issued now cannot start opening a
 * scope invented later.
 */
@Injectable()
export class ProjectAccessService {
  private readonly logger = new Logger(ProjectAccessService.name);

  /** The only scope that exists. Kept as a constant so a widening is a diff. */
  static readonly DEFAULT_SCOPES: ProjectAccessScope[] = ['docs'];

  constructor(
    private readonly repo: RopeteamRepository,
    private readonly users: UsersService,
    private readonly events: EventEmitter2,
  ) {}

  /**
   * THE authorization primitive — the one question the doc door asks.
   * Fails closed: anything other than an explicitly active grant is `false`.
   */
  async hasActiveGrant(projectKey: string, memberId: string): Promise<boolean> {
    return (await this.grantStatus(projectKey, memberId)) === 'active';
  }

  /**
   * This member's grant row for this project, or `null` if they have never been
   * invited. One read, so a door that needs both "is it active?" and "does it
   * override the roster?" does not pay for two.
   */
  async grantStatus(projectKey: string, memberId: string): Promise<ProjectAccessStatus | null> {
    if (!projectKey || !memberId) return null;
    const grant = await this.repo.getProjectAccess(projectKey, memberId);
    return grant?.status ?? null;
  }

  /**
   * Does an explicit grant row OVERRIDE this member's derived-roster entry?
   *
   * ── WHY THE ROSTER CANNOT BE TRUSTED ON ITS OWN ────────────────────────────
   * `ProjectRegistry.setMemberActivity()` adds anyone who syncs work under a
   * project's name to `RopeProject.members`. That is a record of TOUCH, and it
   * is the right thing for a roster to be. But every door below used it as a
   * record of PERMISSION, which meant a collaborator who was granted access,
   * did some work, and was then revoked kept everything the grant had given
   * them — the revoke landed on the grant and the roster quietly carried them.
   *
   * ── WHY A GRANT ROW IS THE AUTHORITY WHEN ONE EXISTS ───────────────────────
   * `invite()` refuses anyone already on the roster ("They already work on this
   * project."). So a grant row can only have been written for someone who was
   * NOT a roster member at the time. If they are on the roster now, that entry
   * is a CONSEQUENCE of the access the grant opened — it cannot be independent
   * evidence for it. Hence: once a grant row exists, it decides, and `active`
   * is the only status that opens anything.
   *
   * Note what this deliberately does NOT do. It never deletes the roster entry:
   * the work happened, the digest and the project's own history still count it,
   * and re-granting restores access with no repair step. And it never touches
   * the teammate axis — someone who can see the project because they genuinely
   * share a team with people on it keeps that, because they would have it with
   * no grant at all. Revoking withdraws what the grant gave, not what the org
   * chart gives.
   */
  async overridesRoster(projectKey: string, memberId: string): Promise<boolean> {
    return grantWithdrawn(await this.grantStatus(projectKey, memberId));
  }

  /**
   * May this actor administer the project's collaborators?
   *
   * A member of the project, or org staff. Deliberately NOT "any teammate who
   * can see it": being able to read a project is not authority to widen who
   * else can. Ruling recorded here rather than left implicit — open decision 5
   * in the Collab plan.
   */
  private async assertCanAdminister(
    actorId: string,
    projectKey: string,
    actorRole?: OrgRole,
  ): Promise<RopeProject> {
    const project = await this.resolveProject(projectKey);
    if (callerIsOrgStaff(actorRole)) return project;
    // Administering access is the FOUNDER or org staff — never a bare touch
    // roster entry, and deliberately not an active collaborator either: a grant
    // opens the project's docs, and reading a project is not authority to widen
    // who else can (the ruling recorded above). This is also the self-admission
    // fix at its highest-stakes surface — before it, anyone who fabricated a
    // session naming the project could invite and revoke, because the touch had
    // put them on the roster.
    if (project.createdBy != null && project.createdBy === actorId) {
      return project;
    }
    // Uniform with the read door: a stranger learns nothing about what exists.
    throw new ForbiddenException('Only people working on this project can manage its access.');
  }

  /**
   * The boolean form of {@link assertCanAdminister}, for a surface that must
   * SHOW-or-hide a control rather than allow-or-refuse an action — the desktop
   * People panel decides whether to render Invite/approve/revoke on this. It
   * asks the exact same question (founder or org staff) through the same private
   * method, so the client gate and the server gate cannot drift. Every write
   * still calls the asserting form, so this is convenience for rendering, never
   * the boundary: a client that renders the buttons anyway is refused on use.
   */
  async canAdminister(actorId: string, projectKey: string, actorRole?: OrgRole): Promise<boolean> {
    try {
      await this.assertCanAdminister(actorId, projectKey, actorRole);
      return true;
    } catch {
      return false;
    }
  }

  private async resolveProject(projectKey: string): Promise<RopeProject> {
    const registry = new ProjectRegistry(await this.repo.listProjects());
    // Resolved through the registry, never compared raw: a project renamed from
    // "api" to "ropeteam-api" keeps the old key as an alias, and a grant keyed
    // to either must keep matching.
    const project = registry.resolve(projectKey);
    if (!project) throw new NotFoundException('Unknown project.');
    return project;
  }

  /** Invite a member to collaborate. Idempotent per (project, member). */
  async invite(
    actorId: string,
    projectKey: string,
    inviteeId: string,
    opts: { note?: string } = {},
    actorRole?: OrgRole,
  ): Promise<ProjectAccess> {
    const project = await this.assertCanAdminister(actorId, projectKey, actorRole);
    if (inviteeId === actorId) {
      throw new BadRequestException('You already work on this project.');
    }
    // The invitee must be a real, active member of THIS org. Without this an
    // invitation could name an id from another tenant and create a grant row
    // nobody in this org can see or revoke.
    const invitee = await this.users.findByIdOrNull(inviteeId);
    if (!invitee || invitee.status === 'deactivated') {
      throw new NotFoundException('That person is not on the roster.');
    }
    // One read, used for both questions below.
    const existing = await this.repo.getProjectAccess(project.key, inviteeId);

    // "They already work on this project" is true only of the FOUNDER — the one
    // native member. A bare touch-roster entry is no longer access, so a member
    // who merely appeared in the roster (including a previously-revoked
    // collaborator, whose entry `setMemberActivity` recorded while their grant
    // was open) can and should be invited/re-invited. Refusing on touch alone
    // would make a revoke permanent and unappealable.
    if (project.createdBy === inviteeId && !existing) {
      throw new BadRequestException('They already work on this project.');
    }

    if (existing?.status === 'active') return existing;
    if (existing?.status === 'pending') return existing;

    const now = new Date().toISOString();
    const grant: ProjectAccess = {
      id: `${project.key}:${inviteeId}`,
      projectKey: project.key,
      projectName: project.name,
      memberId: inviteeId,
      status: 'pending',
      scopes: [...ProjectAccessService.DEFAULT_SCOPES],
      invitedBy: actorId,
      invitedAt: now,
      note: (opts.note ?? '').trim().slice(0, 280) || undefined,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    const saved = await this.repo.saveProjectAccess(grant);
    this.notify(inviteeId, actorId, project, 'invited');
    this.logger.log(`Project access invited: ${project.key} → ${inviteeId} by ${actorId}`);
    return saved;
  }

  /** The invitee accepts or declines. Self-only — nobody accepts on your behalf. */
  /**
   * A member asks a project for access — the other direction from `invite`.
   *
   * ── WHY THIS EXISTS ────────────────────────────────────────────────────────
   * Access used to be push-only: someone already on the project had to think of
   * you. A new joiner who knew a project existed had no way to say so, which
   * made the whole "find the project, ask, start working" path impossible.
   *
   * ── WHAT IT CANNOT DO ──────────────────────────────────────────────────────
   * A request opens NOTHING. It writes a `requested` row, and `assertReadable`
   * accepts `active` and nothing else, so the row is a message rather than a
   * key. Two guards keep it from becoming one:
   *
   *  · The project must be `discoverable`. Otherwise this endpoint would be an
   *    oracle — request every key in turn and the error messages would map out
   *    the org's entire project list.
   *  · A `revoked` grant may NOT be overwritten by the revoked person. Letting
   *    someone re-request would be harmless on its own, but it must go through
   *    an approver, and the row they would overwrite is the record of the
   *    revocation. So a revoked member's request is refused here, and the way
   *    back in is a fresh invitation from the project.
   */
  async request(actorId: string, projectKey: string, opts: { note?: string } = {}): Promise<ProjectAccess> {
    const project = await this.resolveProject(projectKey);

    // Only the FOUNDER "already works on it" natively; an active grant is
    // handled below (returns the existing grant). A touch-roster member is no
    // longer a member and may legitimately request access — which is the whole
    // point of closing the self-admission hole: touch buys nothing, you ask.
    if (project.createdBy === actorId) {
      throw new BadRequestException('You already work on this project.');
    }
    if (project.discoverable !== true) {
      // Deliberately the same shape of answer a non-existent project gets, so
      // this cannot be used to enumerate undiscoverable projects.
      throw new NotFoundException('Unknown project.');
    }

    const existing = await this.repo.getProjectAccess(project.key, actorId);
    if (existing?.status === 'active') return existing;
    if (existing?.status === 'requested') return existing;
    if (existing?.status === 'pending') {
      throw new BadRequestException('You already have an invitation to this project — accept it.');
    }
    if (existing?.status === 'revoked') {
      throw new ForbiddenException('Your access to this project was revoked.');
    }

    const now = new Date().toISOString();
    const saved = await this.repo.saveProjectAccess({
      id: `${project.key}:${actorId}`,
      projectKey: project.key,
      projectName: project.name,
      memberId: actorId,
      status: 'requested',
      scopes: [...ProjectAccessService.DEFAULT_SCOPES],
      // The requester is the one who wrote the row. `invitedBy` names the
      // author of the row in both directions, which keeps one field honest
      // rather than adding a second that means the same thing half the time.
      invitedBy: actorId,
      invitedAt: now,
      note: (opts.note ?? '').trim().slice(0, 280) || undefined,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    });
    // Everyone who could approve it hears about it. There is no single owner
    // field on a project, so the people who may administer access are its
    // native members.
    for (const m of project.members) this.notify(m.memberId, actorId, project, 'requested');
    this.logger.log(`Project access requested: ${project.key} ← ${actorId}`);
    return saved;
  }

  /**
   * An approver answers a request. The mirror of `respond`, and deliberately a
   * separate method: `respond` is the INVITEE answering an invitation, this is
   * the PROJECT answering a request. Sharing one method would mean one
   * authorization check trying to serve two opposite questions, and the failure
   * mode of getting that wrong is a requester approving their own request.
   */
  async decide(
    actorId: string,
    projectKey: string,
    memberId: string,
    approve: boolean,
    actorRole?: OrgRole,
  ): Promise<ProjectAccess> {
    const project = await this.assertCanAdminister(actorId, projectKey, actorRole);
    if (memberId === actorId) {
      throw new BadRequestException('You cannot decide your own access request.');
    }
    const grant = await this.repo.getProjectAccess(project.key, memberId);
    if (!grant || grant.status !== 'requested') {
      throw new NotFoundException('No pending access request from that person.');
    }
    const now = new Date().toISOString();
    const saved = await this.repo.saveProjectAccess({
      ...grant,
      status: approve ? 'active' : 'declined',
      // The approver, not the requester, is who granted this.
      invitedBy: actorId,
      respondedAt: now,
      updatedAt: now,
    });
    this.notify(memberId, actorId, project, approve ? 'approved' : 'rejected');
    this.logger.log(
      `Project access request ${approve ? 'approved' : 'rejected'}: ${project.key} → ${memberId} by ${actorId}`,
    );
    return saved;
  }

  async respond(actorId: string, projectKey: string, accept: boolean): Promise<ProjectAccess> {
    const project = await this.resolveProject(projectKey);
    const grant = await this.repo.getProjectAccess(project.key, actorId);
    if (!grant || grant.status !== 'pending') {
      throw new NotFoundException('No pending invitation for this project.');
    }
    const now = new Date().toISOString();
    const saved = await this.repo.saveProjectAccess({
      ...grant,
      status: accept ? 'active' : 'declined',
      respondedAt: now,
      updatedAt: now,
    });
    if (accept) this.notify(grant.invitedBy, actorId, project, 'accepted');
    this.logger.log(
      `Project access ${accept ? 'accepted' : 'declined'}: ${project.key} by ${actorId}`,
    );
    return saved;
  }

  /**
   * Revoke access. A project administrator may revoke anyone's; a collaborator
   * may always revoke their own — leaving is not a privilege.
   *
   * Takes effect on the NEXT read: every door calls hasActiveGrant() per
   * request and nothing caches the verdict. What revocation cannot do is recall
   * context already read into someone's model — the UI says so.
   */
  async revoke(
    actorId: string,
    projectKey: string,
    memberId: string,
    actorRole?: OrgRole,
  ): Promise<ProjectAccess> {
    const project = await this.resolveProject(projectKey);
    if (memberId !== actorId) {
      await this.assertCanAdminister(actorId, project.key, actorRole);
    }
    const grant = await this.repo.getProjectAccess(project.key, memberId);
    if (!grant || grant.status === 'revoked') {
      throw new NotFoundException('No access to revoke.');
    }
    const now = new Date().toISOString();
    const saved = await this.repo.saveProjectAccess({
      ...grant,
      status: 'revoked',
      revokedBy: actorId,
      revokedAt: now,
      updatedAt: now,
    });
    this.logger.log(`Project access revoked: ${project.key} → ${memberId} by ${actorId}`);
    return saved;
  }

  /**
   * The collaborators panel. Readable by anyone who may already SEE the
   * project's docs — knowing who else has access is part of the trust surface,
   * and it reveals nothing the room does not.
   */
  async listCollaborators(
    actorId: string,
    projectKey: string,
    canRead: boolean,
  ): Promise<{ projectKey: string; projectName: string; collaborators: ProjectCollaborator[] }> {
    const project = await this.resolveProject(projectKey);
    if (!canRead) throw new ForbiddenException('This project is not visible to you.');
    const grants = await this.repo.listProjectAccessForProject(project.key);
    const collaborators: ProjectCollaborator[] = [];
    for (const g of grants) {
      if (g.status === 'declined') continue;
      const u = await this.users.findByIdOrNull(g.memberId);
      collaborators.push({
        memberId: g.memberId,
        name: u?.name ?? u?.email ?? g.memberId,
        email: u?.email ?? '',
        status: g.status,
        scopes: g.scopes,
        invitedBy: g.invitedBy,
        invitedAt: g.invitedAt,
        respondedAt: g.respondedAt,
      });
    }
    return { projectKey: project.key, projectName: project.name, collaborators };
  }

  /** This member's own grants — the Inbox's "you were invited" list. */
  async listMine(actorId: string): Promise<ProjectAccess[]> {
    const grants = await this.repo.listProjectAccessForMember(actorId);
    return grants.filter((g) => g.status === 'pending' || g.status === 'active');
  }

  /**
   * Announce the change. An EVENT, not a direct call into the notification
   * domain: producers here stay decoupled from it (see app.module.ts), and a
   * courtesy notification must never be able to undo a grant already written.
   */
  private notify(
    recipientId: string,
    actorId: string,
    project: RopeProject,
    change: 'invited' | 'accepted' | 'requested' | 'approved' | 'rejected',
  ): void {
    const evt: ProjectAccessChangedEvent = {
      orgId: currentOrgId(),
      projectKey: project.key,
      projectName: project.name,
      recipientId,
      actorId,
      change,
    };
    this.events.emit(ROPETEAM_EVENTS.PROJECT_ACCESS_CHANGED, evt);
  }
}
