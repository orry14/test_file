import {
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { v4 as uuidv4 } from 'uuid';
import { currentOrgId } from '../../common/context/org-context.js';
import { MembershipsRepository } from '../orgs/memberships.repository.js';
import type { OrgRole } from '../orgs/orgs.types.js';
import { UsersService } from '../users/users.service.js';
import type { User } from '../users/users.types.js';
import { callerIsOrgStaff } from './org-staff.js';
import { TeamsRepository } from './teams.repository.js';
import type { Team, TeamMembership, TeamRole } from './teams.types.js';

/**
 * Teams + per-team roles.
 *
 * Permission model (matches the PRD's admin/manager/member split):
 * - Org staff — `owner` or `admin` on the caller's OrgMembership FOR THE ORG
 *   THIS REQUEST IS IN — full control over every team in that org: create,
 *   delete, and everything a manager can do.
 * - Team `manager` (TeamMembership.role) — manages THEIR team: rename,
 *   assign/remove members, change member roles. Cannot create/delete teams.
 * - Team `member` — sees the team; manages nothing.
 *
 * Every mutating method takes the ACTING user's id and enforces the above
 * server-side — the UI's role gating is cosmetic, this is the real boundary.
 *
 * The staff half of every rule now comes from `AuthenticatedUser.role`, passed
 * down by the controller (see the `actorRole` parameters below), NOT from the
 * global `User.role`. The two disagree the instant somebody is an admin in one
 * org and a member in another, and reading the global field would then grant or
 * deny the wrong thing in one of them.
 */
@Injectable()
export class TeamsService {
  private readonly logger = new Logger(TeamsService.name);

  constructor(
    private readonly repo: TeamsRepository,
    private readonly users: UsersService,
    private readonly memberships: MembershipsRepository,
  ) {}

  // ── actor/permission helpers ────────────────────────────────────────────

  /**
   * The acting user must still exist on the roster. This is an existence check
   * ONLY — it deliberately no longer reads `actor.role`, because the role that
   * authorizes anything is the per-org one on the membership, not the global
   * field on this row.
   */
  private async assertKnownActor(actorId: string): Promise<void> {
    const actor = await this.users.findByIdOrNull(actorId);
    if (!actor) throw new ForbiddenException('Unknown acting user');
  }

  private isManagerOf(team: Team, userId: string): boolean {
    return team.members.some((m) => m.userId === userId && m.role === 'manager');
  }

  private isMemberOf(team: Team, userId: string): boolean {
    return team.members.some((m) => m.userId === userId);
  }

  /**
   * Team-level write gate: org staff, or a manager OF THIS TEAM.
   *
   * The manager half is unchanged — it reads TeamMembership.role, which was
   * always per-team and therefore always correct. Only the staff half moved.
   */
  private async assertStaffOrManager(
    actorId: string,
    team: Team,
    actorRole?: OrgRole,
  ): Promise<void> {
    if (callerIsOrgStaff(actorRole)) return;
    await this.assertKnownActor(actorId);
    if (!this.isManagerOf(team, actorId)) {
      throw new ForbiddenException('Only an admin or a manager of this team can do this');
    }
  }

  private async getOrThrow(teamId: string): Promise<Team> {
    const team = await this.repo.findById(teamId);
    if (!team) throw new NotFoundException(`Team ${teamId} not found`);
    return team;
  }

  // ── reads ───────────────────────────────────────────────────────────────

  /**
   * Teams visible to the actor — org staff see every team in the org (they
   * administer all of them), everyone else sees only teams they belong to. This
   * one endpoint backs the team switcher everywhere in the UI.
   *
   * `actorRole` omitted AND no ambient org scope (a device-signed sync, a seed
   * script) narrows to "teams I belong to". That is the safe direction, but it
   * IS a narrowing for callers that used to get the admin-wide list off the
   * global `User.role` — those need to pass the caller's per-org role.
   */
  async listForActor(actorId: string, actorRole?: OrgRole): Promise<Team[]> {
    if (callerIsOrgStaff(actorRole)) return this.repo.listAll();
    await this.assertKnownActor(actorId);
    return this.repo.listForUser(actorId);
  }

  /**
   * Whether the user manages at least one team. Backs "manager-level" access
   * for cross-team read surfaces (e.g. the integrations-status table) that
   * aren't scoped to a single team.
   */
  async isManagerAnywhere(userId: string): Promise<boolean> {
    const teams = await this.repo.listForUser(userId);
    if (teams.some((t) => this.isManagerOf(t, userId))) return true;
    // Someone with direct reports on the org chart manages people even if they
    // run no team. Without this they were handed reports and no way to see
    // them: no 1:1 prep, no Overview, no drill-down.
    return (await this.users.listDirectReports(userId)).length > 0;
  }

  /**
   * Every member this user may READ: the teams they manage, plus their whole
   * reporting subtree, plus themselves.
   *
   * Teams and reporting lines answer different questions — a team is "what are
   * you working on", a reporting line is "who rolls up to you" — and BOTH
   * confer responsibility. Visibility used to come from the team role alone, so
   * the org chart bought its managers nothing at all.
   *
   * Walks down only. Nobody ever gains sight of someone above them, which is
   * what keeps this from widening what a report can see.
   */
  /**
   * Everyone ABOVE this user: their manager, that manager's manager, up to the
   * root. A reporting relationship is mutual — the alternative is your lead
   * watching your work while you cannot see theirs, which is the exact shape
   * people call surveillance. Your line only: a sibling's manager is not yours.
   */
  async listAncestorIds(userId: string): Promise<Set<string>> {
    const ids = new Set<string>();
    let cur: string | null = userId;
    const seen = new Set<string>([userId]);
    while (cur) {
      const user: { managerId?: string | null } | null = await this.users
        .findById(cur)
        .catch(() => null);
      const next: string | null = user?.managerId ?? null;
      // The store rejects cycles, but a walk must not hang if one ever exists.
      if (!next || seen.has(next)) break;
      seen.add(next);
      ids.add(next);
      cur = next;
    }
    return ids;
  }

  async listManagedIds(userId: string): Promise<Set<string>> {
    const ids = new Set<string>([userId]);
    for (const t of await this.listManagedBy(userId)) {
      for (const m of t.members) ids.add(m.userId);
    }
    // Breadth-first down the reporting lines; `seen` also guards a cycle the
    // data should not contain but must not hang on.
    //
    // A LEVEL at a time, not a person at a time. Each listDirectReports is an
    // unindexed scan over the user partition, and walking node-by-node paid
    // that latency once per person in the subtree — so the cost grew with the
    // org while the tree stayed three or four deep. Now it is one round per
    // level. (The scan itself still wants an index on managerId; that has to
    // be a real column, because an expression index over `doc` disables HOT
    // updates for the whole table — see postgres.service.ts.)
    const seen = new Set<string>([userId]);
    let level = [userId];
    while (level.length) {
      const batches = await Promise.all(level.map((id) => this.users.listDirectReports(id)));
      const next: string[] = [];
      for (const reports of batches) {
        for (const r of reports) {
          if (seen.has(r.id)) continue;
          seen.add(r.id);
          ids.add(r.id);
          next.push(r.id);
        }
      }
      level = next;
    }
    return ids;
  }

  /**
   * The teams the user MANAGES — not teams where they're a plain member.
   * This is a manager's visibility scope: they see the analytics of exactly
   * these teams' members (admins bypass this — they see everything).
   */
  async listManagedBy(userId: string): Promise<Team[]> {
    const teams = await this.repo.listForUser(userId);
    return teams.filter((t) => this.isManagerOf(t, userId));
  }

  /**
   * Everyone the user shares a team with, plus themselves — the READ scope for
   * a plain member. Teammates can see each other's work; a manager's scope is
   * still the wider `listManagedBy`, and admins bypass both.
   *
   * One function so every read door agrees. It answers ids only: what a peer
   * may then SEE about those ids is the same summarised payload a manager gets
   * (titles, AI summaries, totals — expanded conversations go through the org
   * transcript door), and writes stay with managers and admins regardless of
   * what this returns.
   */
  async listTeammateIds(userId: string): Promise<Set<string>> {
    const teams = await this.repo.listForUser(userId);
    const ids = new Set<string>([userId]);
    for (const t of teams) for (const m of t.members) ids.add(m.userId);
    // Plus anyone you manage — by team role or by reporting line. Without this
    // a manager loses sight of a report the moment they sit on another team.
    const managed = await this.listManagedIds(userId);
    for (const id of managed) ids.add(id);
    // Plus your own chain upward, so a reporting line means mutual sight no
    // matter how the teams happen to be drawn.
    const ancestors = await this.listAncestorIds(userId);
    for (const id of ancestors) ids.add(id);

    // Someone who opted out of peer visibility drops off a teammate's view, but
    // never off their own manager's — a lead still has to be able to do the job.
    const hidden = await this.users.listHiddenFromPeers();
    if (hidden.size) {
      // `managed` is the exemption: a lead still sees a report who hid, because
      // the job requires it. Ancestors get NO exemption — someone senior hiding
      // must actually disappear from the people below them.
      for (const id of hidden) {
        if (id !== userId && !managed.has(id)) ids.delete(id);
      }
    }
    return ids;
  }

  /**
   * May EVERY one of `viewerIds` see `candidateId`? The gate for naming
   * someone in a stored, room-wide artifact — an agent post cannot scope per
   * reader, so a name goes in only when the room's whole roster could open
   * that member's cards anyway. Over-suppresses for an admin viewer whose
   * teammate set doesn't carry the candidate; a dropped heads-up is the
   * right failure direction.
   */
  async visibleToAll(viewerIds: string[], candidateId: string): Promise<boolean> {
    for (const v of viewerIds) {
      if (v === candidateId) continue;
      if (!(await this.listTeammateIds(v)).has(candidateId)) return false;
    }
    return true;
  }

  /**
   * The user ids of a team's managers. Unscoped (no actor check) — this backs
   * system-side fan-out like notifying every manager when a member's task is
   * blocked, not a user-facing read. Empty array for an unknown team.
   */
  async managerIdsOfTeam(teamId: string): Promise<string[]> {
    const team = await this.repo.findById(teamId);
    if (!team) return [];
    return team.members.filter((m) => m.role === 'manager').map((m) => m.userId);
  }

  /** A single team — visible to org staff and to the team's own members. */
  async getTeam(actorId: string, teamId: string, actorRole?: OrgRole): Promise<Team> {
    const team = await this.getOrThrow(teamId);
    if (callerIsOrgStaff(actorRole)) return team;
    await this.assertKnownActor(actorId);
    if (!this.isMemberOf(team, actorId)) {
      throw new ForbiddenException('You are not on this team');
    }
    return team;
  }

  // ── mutations ───────────────────────────────────────────────────────────

  /**
   * Create a team. Members can be seeded in the same call. The creator
   * automatically joins as a `manager` — whoever runs a team should BE on it
   * (and their twin/check-ins scope to it like anyone else's).
   *
   * Staff-only, enforced by `@Roles('owner','admin')` on the route rather than
   * here: the whole endpoint is privileged, so the rule belongs where a reader
   * of the controller can see it, and RolesGuard resolves it from the
   * membership the JWT guard already validated — no second lookup.
   */
  async createTeam(
    actorId: string,
    input: { name: string; description?: string; color?: string; memberIds?: string[] },
  ): Promise<Team> {
    // Existence only — the creator becomes the team's first manager, so a team
    // must never be created owned by a userId that isn't on the roster.
    await this.assertKnownActor(actorId);

    const name = input.name.trim();
    if (await this.repo.findByName(name)) {
      throw new ConflictException(`A team named "${name}" already exists.`);
    }

    const now = new Date().toISOString();
    const seeded = await this.buildMemberships(
      (input.memberIds ?? []).filter((id) => id !== actorId),
      'member',
      now,
    );
    const members: TeamMembership[] = [
      { userId: actorId, role: 'manager', addedAt: now },
      ...seeded,
    ];

    const team = await this.repo.create({
      id: uuidv4(),
      name,
      ...(input.description?.trim() ? { description: input.description.trim() } : {}),
      ...(input.color ? { color: input.color } : {}),
      members,
      createdBy: actorId,
      createdAt: now,
    });
    this.logger.log(`Team "${team.name}" created by ${actorId} (${members.length} members)`);
    return team;
  }

  /** Rename / edit description or colour (org staff or team manager). */
  async updateTeam(
    actorId: string,
    teamId: string,
    patch: { name?: string; description?: string; color?: string },
    actorRole?: OrgRole,
  ): Promise<Team> {
    const team = await this.getOrThrow(teamId);
    await this.assertStaffOrManager(actorId, team, actorRole);

    const cleaned: Partial<Team> = {};
    if (patch.name !== undefined) {
      const name = patch.name.trim();
      const clash = await this.repo.findByName(name);
      if (clash && clash.id !== teamId) {
        throw new ConflictException(`A team named "${name}" already exists.`);
      }
      cleaned.name = name;
    }
    if (patch.description !== undefined) {
      cleaned.description = patch.description.trim() || undefined;
    }
    if (patch.color !== undefined) cleaned.color = patch.color || undefined;

    const updated = await this.repo.update(teamId, cleaned);
    if (!updated) throw new NotFoundException(`Team ${teamId} not found`);
    return updated;
  }

  /**
   * Delete a team. Membership rows die with the doc.
   *
   * Staff-only via `@Roles('owner','admin')` on the route — same reasoning as
   * {@link createTeam}: the endpoint is privileged in its entirety.
   */
  async deleteTeam(actorId: string, teamId: string): Promise<void> {
    const ok = await this.repo.delete(teamId);
    if (!ok) throw new NotFoundException(`Team ${teamId} not found`);
    this.logger.log(`Team ${teamId} deleted by ${actorId}`);
  }

  /**
   * Add users to a team (org staff or team manager). Deduped — re-adding an
   * existing member is a no-op (their current role is kept, so a bulk
   * re-assign can't silently demote a manager).
   */
  async addMembers(
    actorId: string,
    teamId: string,
    userIds: string[],
    role: TeamRole = 'member',
    actorRole?: OrgRole,
  ): Promise<Team> {
    const team = await this.getOrThrow(teamId);
    await this.assertStaffOrManager(actorId, team, actorRole);

    const existing = new Set(team.members.map((m) => m.userId));
    const freshIds = [...new Set(userIds)].filter((id) => !existing.has(id));
    const fresh = await this.buildMemberships(freshIds, role, new Date().toISOString());

    if (!fresh.length) return team;
    const updated = await this.repo.update(teamId, { members: [...team.members, ...fresh] });
    if (!updated) throw new NotFoundException(`Team ${teamId} not found`);
    return updated;
  }

  /**
   * Put an invitee on the team their invitation named.
   *
   * No actor check, and this is the only write here without one. The
   * authorisation already happened: `assertStaffOrManager` ran when the
   * invitation was created, against the person who chose the team. At accept
   * time the actor is the INVITEE, who is staff of nothing, so routing this
   * through {@link addMembers} would refuse the grant an admin had already
   * made — which is exactly what used to happen, silently: the teamId was
   * stored on the invitation, echoed back in the accept response, and never
   * applied. Measured on live data, two team-scoped invitations were accepted
   * and the team they named had zero members.
   *
   * The invitee cannot name a team of their own: `teamId` is read off the
   * stored invitation, whose token is single-use and whose OTP has just been
   * verified. `findById` is org-scoped like every read here, so an invitation
   * carrying another org's team resolves to nothing.
   *
   * Best-effort by design — a team deleted between invitation and acceptance
   * must not lock someone out of the org they were invited to.
   */
  async attachInvitedMember(teamId: string, userId: string): Promise<Team | null> {
    const team = await this.repo.findById(teamId);
    if (!team) return null;
    if (this.isMemberOf(team, userId)) return team;
    return this.repo.update(teamId, {
      members: [...team.members, { userId, role: 'member', addedAt: new Date().toISOString() }],
    });
  }

  /**
   * Load a team and prove the actor may manage it (org staff or that team's
   * manager). The door the invites module knocks on before a team-scoped
   * invitation — the permission story stays here, in one place, while the
   * invitation itself lives with the other invitations.
   */
  async requireManageable(actorId: string, teamId: string, actorRole?: OrgRole): Promise<Team> {
    const team = await this.getOrThrow(teamId);
    await this.assertStaffOrManager(actorId, team, actorRole);
    return team;
  }

  /**
   * Remove someone from the roster AND unstaff them from every team. The
   * status flip alone left ghost memberships: team cards counted a member
   * whose row never rendered, and teammates kept the removed person in their
   * visibility scope. Signing back in still restores roster presence
   * ({@link UsersService.removeUser}); staffing is redone by an admin, the
   * same as for a new joiner. Lives here because teams depend on users, so
   * the users module cannot reach back to unstaff without a cycle.
   */
  async removeUserFromRoster(actorId: string, userId: string): Promise<User> {
    const removed = await this.users.removeUser(actorId, userId);
    const teams = await this.repo.listForUser(userId);
    for (const t of teams) {
      await this.repo.update(t.id, { members: t.members.filter((m) => m.userId !== userId) });
    }
    if (teams.length) {
      this.logger.log(`${removed.email} unstaffed from ${teams.length} team(s) by ${actorId}`);
    }
    return removed;
  }

  /** Remove a member (org staff or team manager). */
  async removeMember(
    actorId: string,
    teamId: string,
    userId: string,
    actorRole?: OrgRole,
  ): Promise<Team> {
    const team = await this.getOrThrow(teamId);
    await this.assertStaffOrManager(actorId, team, actorRole);

    if (!this.isMemberOf(team, userId)) {
      throw new NotFoundException(`User ${userId} is not on this team`);
    }
    const updated = await this.repo.update(teamId, {
      members: team.members.filter((m) => m.userId !== userId),
    });
    if (!updated) throw new NotFoundException(`Team ${teamId} not found`);
    return updated;
  }

  /**
   * Change a member's per-team role (org staff or team manager). Guard: a
   * manager cannot demote the team's LAST manager (locking everyone out of
   * managing the team) — org staff can, since they always retain control.
   */
  async setMemberRole(
    actorId: string,
    teamId: string,
    userId: string,
    role: TeamRole,
    actorRole?: OrgRole,
  ): Promise<Team> {
    const team = await this.getOrThrow(teamId);
    await this.assertStaffOrManager(actorId, team, actorRole);

    const membership = team.members.find((m) => m.userId === userId);
    if (!membership) throw new NotFoundException(`User ${userId} is not on this team`);
    if (membership.role === role) return team;

    if (
      role === 'member' &&
      !callerIsOrgStaff(actorRole) &&
      team.members.filter((m) => m.role === 'manager').length <= 1
    ) {
      throw new ConflictException(
        'Cannot demote the last manager of a team — promote someone else first.',
      );
    }

    const updated = await this.repo.update(teamId, {
      members: team.members.map((m) => (m.userId === userId ? { ...m, role } : m)),
    });
    if (!updated) throw new NotFoundException(`Team ${teamId} not found`);
    return updated;
  }

  // ── internals ───────────────────────────────────────────────────────────

  /**
   * Validate that every user id exists (invited users count — assigning
   * people before first sign-in is the whole point of invites) and stamp
   * memberships. Rejects the batch on the first unknown id so a typo can't
   * half-apply.
   */
  private async buildMemberships(
    userIds: string[],
    role: TeamRole,
    addedAt: string,
  ): Promise<TeamMembership[]> {
    const memberships: TeamMembership[] = [];
    for (const userId of [...new Set(userIds)]) {
      const user = await this.users.findByIdOrNull(userId);
      if (!user) throw new NotFoundException(`User ${userId} not found — cannot assign`);
      if (user.status === 'deactivated') {
        throw new ConflictException(`${user.email} is deactivated — reactivate them first.`);
      }
      // The MEMBERSHIP is what makes them this org's person to assign — user
      // rows are global, so an id lifted from another org would otherwise
      // land on the team as a ghost the roster can't resolve. `invited` is
      // assignable by design (roster import staffs people before first
      // sign-in); the refusal reads like an unknown id so this door confirms
      // nothing about other orgs' rosters.
      const membership = await this.memberships.findByOrgAndUser(currentOrgId(), userId);
      if (!membership || membership.status === 'deactivated') {
        throw new NotFoundException(`User ${userId} not found — cannot assign`);
      }
      memberships.push({ userId, role, addedAt });
    }
    return memberships;
  }
}
