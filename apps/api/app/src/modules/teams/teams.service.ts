import {
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { v4 as uuidv4 } from 'uuid';
import { UsersService } from '../users/users.service.js';
import type { User } from '../users/users.types.js';
import { TeamsRepository } from './teams.repository.js';
import type { Team, TeamMembership, TeamRole } from './teams.types.js';

/**
 * Teams + per-team roles.
 *
 * Permission model (matches the PRD's admin/manager/member split):
 * - Platform `admin` (User.role, from `auth.bootstrapAdminEmails`) — full
 *   control over every team: create/delete, and everything a manager can do.
 * - Team `manager` (TeamMembership.role) — manages THEIR team: rename,
 *   assign/remove members, change member roles. Cannot create/delete teams.
 * - Team `member` — sees the team; manages nothing.
 *
 * Every mutating method takes the ACTING user's id and enforces the above
 * server-side — the UI's role gating is cosmetic, this is the real boundary.
 */
@Injectable()
export class TeamsService {
  private readonly logger = new Logger(TeamsService.name);

  constructor(
    private readonly repo: TeamsRepository,
    private readonly users: UsersService,
  ) {}

  // ── actor/permission helpers ────────────────────────────────────────────

  private async loadActor(actorId: string): Promise<User> {
    const actor = await this.users.findByIdOrNull(actorId);
    if (!actor) throw new ForbiddenException('Unknown acting user');
    return actor;
  }

  private isManagerOf(team: Team, userId: string): boolean {
    return team.members.some((m) => m.userId === userId && m.role === 'manager');
  }

  private isMemberOf(team: Team, userId: string): boolean {
    return team.members.some((m) => m.userId === userId);
  }

  private async assertAdmin(actorId: string): Promise<User> {
    const actor = await this.loadActor(actorId);
    if (actor.role !== 'admin') {
      throw new ForbiddenException('Only an admin can do this');
    }
    return actor;
  }

  private async assertAdminOrManager(actorId: string, team: Team): Promise<User> {
    const actor = await this.loadActor(actorId);
    if (actor.role !== 'admin' && !this.isManagerOf(team, actor.id)) {
      throw new ForbiddenException('Only an admin or a manager of this team can do this');
    }
    return actor;
  }

  private async getOrThrow(teamId: string): Promise<Team> {
    const team = await this.repo.findById(teamId);
    if (!team) throw new NotFoundException(`Team ${teamId} not found`);
    return team;
  }

  // ── reads ───────────────────────────────────────────────────────────────

  /**
   * Teams visible to the actor — admins see every team (they administer all
   * of them), everyone else sees only teams they belong to. This one endpoint
   * backs the team switcher everywhere in the UI.
   */
  async listForActor(actorId: string): Promise<Team[]> {
    const actor = await this.loadActor(actorId);
    return actor.role === 'admin' ? this.repo.listAll() : this.repo.listForUser(actor.id);
  }

  /**
   * Whether the user manages at least one team. Backs "manager-level" access
   * for cross-team read surfaces (e.g. the integrations-status table) that
   * aren't scoped to a single team.
   */
  async isManagerAnywhere(userId: string): Promise<boolean> {
    const teams = await this.repo.listForUser(userId);
    return teams.some((t) => this.isManagerOf(t, userId));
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
   * The user ids of a team's managers. Unscoped (no actor check) — this backs
   * system-side fan-out like notifying every manager when a member's task is
   * blocked, not a user-facing read. Empty array for an unknown team.
   */
  async managerIdsOfTeam(teamId: string): Promise<string[]> {
    const team = await this.repo.findById(teamId);
    if (!team) return [];
    return team.members.filter((m) => m.role === 'manager').map((m) => m.userId);
  }

  /** A single team — visible to admins and to the team's own members. */
  async getTeam(actorId: string, teamId: string): Promise<Team> {
    const team = await this.getOrThrow(teamId);
    const actor = await this.loadActor(actorId);
    if (actor.role !== 'admin' && !this.isMemberOf(team, actor.id)) {
      throw new ForbiddenException('You are not on this team');
    }
    return team;
  }

  // ── mutations ───────────────────────────────────────────────────────────

  /**
   * Create a team (admin only). Members can be seeded in the same call. The
   * creating admin automatically joins as a `manager` — whoever runs a team
   * should BE on it (and their twin/check-ins scope to it like anyone else's).
   */
  async createTeam(
    actorId: string,
    input: { name: string; description?: string; color?: string; memberIds?: string[] },
  ): Promise<Team> {
    await this.assertAdmin(actorId);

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

  /** Rename / edit description or colour (admin or team manager). */
  async updateTeam(
    actorId: string,
    teamId: string,
    patch: { name?: string; description?: string; color?: string },
  ): Promise<Team> {
    const team = await this.getOrThrow(teamId);
    await this.assertAdminOrManager(actorId, team);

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

  /** Delete a team (admin only). Membership rows die with the doc. */
  async deleteTeam(actorId: string, teamId: string): Promise<void> {
    await this.assertAdmin(actorId);
    const ok = await this.repo.delete(teamId);
    if (!ok) throw new NotFoundException(`Team ${teamId} not found`);
    this.logger.log(`Team ${teamId} deleted by ${actorId}`);
  }

  /**
   * Add users to a team (admin or team manager). Deduped — re-adding an
   * existing member is a no-op (their current role is kept, so a bulk
   * re-assign can't silently demote a manager).
   */
  async addMembers(
    actorId: string,
    teamId: string,
    userIds: string[],
    role: TeamRole = 'member',
  ): Promise<Team> {
    const team = await this.getOrThrow(teamId);
    await this.assertAdminOrManager(actorId, team);

    const existing = new Set(team.members.map((m) => m.userId));
    const freshIds = [...new Set(userIds)].filter((id) => !existing.has(id));
    const fresh = await this.buildMemberships(freshIds, role, new Date().toISOString());

    if (!fresh.length) return team;
    const updated = await this.repo.update(teamId, { members: [...team.members, ...fresh] });
    if (!updated) throw new NotFoundException(`Team ${teamId} not found`);
    return updated;
  }

  /**
   * Invite someone by email INTO a team (admin or that team's manager) — the
   * only invite surface; there is no bare org-level invite flow. A new address
   * becomes an `invited` user (domain allowlist applies, via
   * UsersService.inviteUser); an existing user is simply added. Either way
   * they land on the team as `member`. Idempotent when already on the team.
   */
  async inviteToTeam(
    actorId: string,
    teamId: string,
    email: string,
    name?: string,
  ): Promise<{ team: Team; user: User }> {
    const team = await this.getOrThrow(teamId);
    await this.assertAdminOrManager(actorId, team);

    const normalized = email.trim().toLowerCase();
    let user = await this.users.findByEmail(normalized);
    if (user?.status === 'deactivated') {
      throw new ConflictException(`${normalized} is deactivated — reactivate them first.`);
    }
    if (!user) {
      user = await this.users.inviteUser(normalized, { name });
    }
    if (this.isMemberOf(team, user.id)) return { team, user };

    const updated = await this.repo.update(teamId, {
      members: [
        ...team.members,
        { userId: user.id, role: 'member', addedAt: new Date().toISOString() },
      ],
    });
    if (!updated) throw new NotFoundException(`Team ${teamId} not found`);
    this.logger.log(`${normalized} invited to team "${team.name}" by ${actorId}`);
    return { team: updated, user };
  }

  /** Remove a member (admin or team manager). */
  async removeMember(actorId: string, teamId: string, userId: string): Promise<Team> {
    const team = await this.getOrThrow(teamId);
    await this.assertAdminOrManager(actorId, team);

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
   * Change a member's per-team role (admin or team manager). Guard: a manager
   * cannot demote the team's LAST manager (locking everyone out of managing
   * the team) — an admin can, since admins always retain control.
   */
  async setMemberRole(
    actorId: string,
    teamId: string,
    userId: string,
    role: TeamRole,
  ): Promise<Team> {
    const team = await this.getOrThrow(teamId);
    const actor = await this.assertAdminOrManager(actorId, team);

    const membership = team.members.find((m) => m.userId === userId);
    if (!membership) throw new NotFoundException(`User ${userId} is not on this team`);
    if (membership.role === role) return team;

    if (
      role === 'member' &&
      actor.role !== 'admin' &&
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
      memberships.push({ userId, role, addedAt });
    }
    return memberships;
  }
}
