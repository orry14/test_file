import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { currentOrgContextOrNull, currentOrgId } from '../../common/context/org-context.js';
import { projectStanding } from '../ropeteam/project-standing.js';
import { MembershipsRepository } from '../orgs/memberships.repository.js';
import type { OrgRole } from '../orgs/orgs.types.js';
import { callerIsOrgStaff, isOrgStaff } from '../teams/org-staff.js';
import { TeamsService } from '../teams/teams.service.js';
import { ChatRepository } from './chat.repository.js';

/** "Active in the window" for a project room — the digest's week, roughly. */
export const PROJECT_ACTIVE_WINDOW_MS = 7 * 24 * 3600e3;

export const hourQuantized = (iso: string): string => {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? iso : new Date(Math.floor(t / 3600e3) * 3600e3).toISOString();
};
import { UsersService } from '../users/users.service.js';
import {
  channelKeyForTeam,
  dmPeerOf,
  isAgentSender,
  managersChannelKey,
  orgChannelKey,
  reservedChannelOf,
  projectChannelKey,
  projectChannelOf,
  sessionThreadOf,
  teamIdFromChannelKey,
  threadKindOf,
} from './chat.types.js';

/**
 * The one door for every thread kind. Read or post, DM or channel or session —
 * who-may-touch-what resolves here, so the check can never fork into a second
 * read path that drifts from the snapshot's own visibility.
 *
 * DMs keep the widget's original rule verbatim: share a team, or either party
 * is org staff. Channels resolve through team membership (`getTeam` already
 * throws for non-members). Session threads answer to the work-visibility
 * rule: whoever may read the owner's sessions may read the thread about one.
 * The owner rides in the key, and denial never depends on the session
 * existing — a stranger's probe learns nothing.
 */
@Injectable()
export class ThreadAccess {
  constructor(
    private readonly users: UsersService,
    private readonly teams: TeamsService,
    // Optional so unit tests can construct without the orgs domain; without it
    // the peer-staff exemption simply never applies, which is the safe default.
    @Optional() private readonly memberships?: MembershipsRepository,
    // Optional the same way: without it every project channel refuses.
    @Optional() private readonly chatRepo?: ChatRepository,
  ) {}

  async assertCanAccess(actorId: string, threadKey: string, actorRole?: OrgRole): Promise<void> {
    switch (threadKindOf(threadKey)) {
      case 'dm': {
        const peer = dmPeerOf(threadKey, actorId);
        if (!peer) throw new ForbiddenException('Not your conversation');
        // The agent DMs a member directly (a collision, a possible unblock).
        // The member is the only human party and always the one it is for, so
        // they may open it; the pair-shares-a-team rule is about two people and
        // has no agent to resolve.
        if (isAgentSender(peer)) return;
        return this.assertDmPair(actorId, peer);
      }
      case 'channel':
        return this.assertChannel(actorId, threadKey, actorRole);
      case 'session': {
        const session = sessionThreadOf(threadKey);
        if (session) {
          if (session.ownerId === actorId || callerIsOrgStaff(actorRole)) return;
          const teammates = await this.teams.listTeammateIds(actorId);
          if (teammates.has(session.ownerId)) return;
        }
        throw new ForbiddenException('That session has no shared thread');
      }
    }
  }

  /**
   * Every channel this user may open — the door answering "what exists for me",
   * not just "may I touch this one". Channels are derived from teams, so a new
   * member sees their team's channel immediately without anyone posting first.
   */
  async listChannelsFor(
    actorId: string,
    actorRole?: OrgRole,
  ): Promise<Array<{ threadKey: string; name: string; lastWorkAt?: string }>> {
    const orgId = currentOrgId();
    const channels: Array<{ threadKey: string; name: string; lastWorkAt?: string }> = [
      { threadKey: orgChannelKey(orgId), name: 'General' },
    ];
    if (callerIsOrgStaff(actorRole) || (await this.teams.isManagerAnywhere(actorId))) {
      channels.push({ threadKey: managersChannelKey(orgId), name: 'Managers' });
    }
    const teams = await this.teams.listForActor(actorId, actorRole);
    for (const t of teams) {
      channels.push({ threadKey: channelKeyForTeam(t.id), name: t.name });
    }
    // Project rooms: derived like team channels, never provisioned. One
    // appears once REAL collaboration exists — two roster members active in
    // the window — so a solo scratch repo never spawns a room. lastWorkAt is
    // hour-quantized so the sidebar cannot reshuffle within the hour.
    const projects = (await this.chatRepo?.listChannelProjects()) ?? [];
    if (projects.length) {
      const staff = callerIsOrgStaff(actorRole);
      const teammates = staff ? null : await this.teams.listTeammateIds(actorId);
      const now = Date.now();
      for (const p of projects) {
        // The roster stays complete on the write side, but a room's existence
        // and recency are computed from the members THIS actor may see —
        // otherwise a hidden person's activity spawns rooms and moves
        // lastWorkAt for the very peers they are hidden from. listTeammateIds
        // already keeps hidden people for their manager and drops them for
        // everyone else, so the visibility rule cannot drift from the rest of
        // the product.
        const mine = staff
          ? p.members
          : p.members.filter((m) => m.memberId === actorId || teammates!.has(m.memberId));
        const active = mine.filter(
          (m) => now - Date.parse(m.lastActiveAt) <= PROJECT_ACTIVE_WINDOW_MS,
        );
        if (active.length < 2) continue;
        const newest = mine.reduce((top, m) => (m.lastActiveAt > top ? m.lastActiveAt : top), '');
        channels.push({
          threadKey: projectChannelKey(orgId, p.key),
          name: p.name,
          lastWorkAt: hourQuantized(newest),
        });
      }
    }
    return channels;
  }

  /**
   * The member ids of a thread, by kind, each tagged with its org role — the
   * data behind the channel members panel. SCOPED to what the actor may see:
   * org staff get everyone, everyone else gets the intersection with their
   * teammates (the same Set the directory's people list runs through, so the
   * two never drift and a hidden person never leaks in here either).
   *
   * The caller asserts access first; this only enumerates. Reserved and project
   * keys carry their own org, which the access door already refused on mismatch.
   */
  async listChannelMemberIds(
    actorId: string,
    threadKey: string,
    actorRole?: OrgRole,
  ): Promise<Array<{ userId: string; role?: OrgRole }>> {
    const roster = (await this.memberships?.listForOrg(currentOrgId(), 'active')) ?? [];
    const roleById = new Map(roster.map((m) => [m.userId, m.role]));
    const staff = callerIsOrgStaff(actorRole);
    const teammates = staff ? null : await this.teams.listTeammateIds(actorId);

    const ids = new Set<string>();
    switch (threadKindOf(threadKey)) {
      case 'channel': {
        const project = projectChannelOf(threadKey);
        const reserved = reservedChannelOf(threadKey);
        if (project) {
          const doc = await this.chatRepo?.findChannelProject(project.projectKey);
          for (const m of doc?.members ?? []) ids.add(m.memberId);
        } else if (reserved?.kind === 'org') {
          for (const m of roster) ids.add(m.userId);
        } else if (reserved?.kind === 'managers') {
          for (const m of roster) if (isOrgStaff(m.role)) ids.add(m.userId);
          const teams = await this.teams.listForActor(actorId, actorRole);
          for (const t of teams) {
            for (const m of t.members) if (m.role === 'manager') ids.add(m.userId);
          }
        } else {
          const teamId = teamIdFromChannelKey(threadKey);
          if (teamId) {
            const team = await this.teams.getTeam(actorId, teamId, actorRole);
            for (const m of team.members) ids.add(m.userId);
          }
        }
        break;
      }
      case 'dm': {
        ids.add(actorId);
        const peer = dmPeerOf(threadKey, actorId);
        if (peer && !isAgentSender(peer)) ids.add(peer);
        break;
      }
      case 'session': {
        ids.add(actorId);
        const session = sessionThreadOf(threadKey);
        if (session) ids.add(session.ownerId);
        break;
      }
    }

    return [...ids]
      .filter((id) => staff || teammates!.has(id))
      .map((userId) => ({ userId, role: roleById.get(userId) }));
  }

  /** Every VISIBLE member's newest work instant, hour-quantized — the
   *  sidebar's second sort tier. Scoped to the actor like every other read,
   *  so a hidden member's recency never rides out through this map. */
  async lastWorkByMember(actorId: string, actorRole?: OrgRole): Promise<Map<string, string>> {
    const projects = (await this.chatRepo?.listChannelProjects()) ?? [];
    if (!projects.length) return new Map();
    const staff = callerIsOrgStaff(actorRole);
    const teammates = staff ? null : await this.teams.listTeammateIds(actorId);
    const byMember = new Map<string, string>();
    for (const p of projects) {
      for (const m of p.members) {
        if (!staff && m.memberId !== actorId && !teammates!.has(m.memberId)) continue;
        const cur = byMember.get(m.memberId);
        if (!cur || m.lastActiveAt > cur) byMember.set(m.memberId, m.lastActiveAt);
      }
    }
    for (const [id, at] of byMember) byMember.set(id, hourQuantized(at));
    return byMember;
  }

  /** DM pair rule — the single implementation the widget also runs through. */
  async assertDmPair(actorId: string, peerId: string): Promise<void> {
    if (actorId === peerId) throw new ConflictException('That’s you — pick someone else.');
    const [actor, peer] = await Promise.all([
      this.users.findByIdOrNull(actorId),
      this.users.findByIdOrNull(peerId),
    ]);
    if (!actor) throw new ForbiddenException('Unknown acting user');
    if (!peer || peer.status === 'deactivated') {
      throw new NotFoundException('That person is not on the roster');
    }
    if (callerIsOrgStaff() || isOrgStaff(await this.peerOrgRole(peerId))) return;

    const myTeams = await this.teams.listForActor(actorId);
    const shared = myTeams.some((t) => t.members.some((m) => m.userId === peerId));
    if (!shared) {
      throw new ForbiddenException('You can only message people on your teams');
    }
  }

  private async assertChannel(
    actorId: string,
    threadKey: string,
    actorRole?: OrgRole,
  ): Promise<void> {
    const project = projectChannelOf(threadKey);
    if (project) {
      // The work-visibility rule, roster edition: the project's own people,
      // anyone who can see one of them, staff — and anyone with a membership
      // row, because going quiet mutes a room but never evicts you from it.
      // Refusals stay uniform: a probe learns nothing about what exists.
      //
      // What a Collab grant must NOT do is satisfy any of it. A collaborator
      // who syncs work under this project's name joins the DERIVED roster, and
      // the roster alone used to open the room — so a grant whose only scope is
      // `docs` was quietly handing out the team's conversation as well.
      if (project.orgId !== currentOrgId()) throw new ForbiddenException('Unknown channel');
      if (callerIsOrgStaff(actorRole)) return;
      const doc = await this.chatRepo?.findChannelProject(project.projectKey);
      const roster = new Set((doc?.members ?? []).map((m) => m.memberId));
      // Grants are filed under the CANONICAL key, which is not always the key
      // in the thread key — a rename leaves aliases behind and old rooms keep
      // resolving through them, so ask with the key the project doc reports.
      const grant =
        (await this.chatRepo?.findProjectAccessStatus(doc?.key ?? project.projectKey, actorId)) ??
        null;
      const standing = projectStanding(roster.has(actorId), grant);

      // 1. The project's own people — native membership only.
      if (standing === 'native') return;

      // 2. Anyone who can see one of them. `id !== actorId` is load-bearing
      //    now: listTeammateIds seeds its set with the caller, so without it a
      //    collaborator sitting on the roster matches their OWN entry and walks
      //    straight back in through rule 1's side door. It was unreachable
      //    while rule 1 admitted every roster member, and a hole the moment it
      //    stopped. Left running for a collaborator who genuinely shares a team
      //    with someone here: they would have this room with no grant at all.
      if (roster.size) {
        const teammates = await this.teams.listTeammateIds(actorId);
        for (const id of roster) if (id !== actorId && teammates.has(id)) return;
      }

      // 3. A membership row — but only for someone Collab was never involved
      //    with. The clause exists so a native member whose roster entry decayed
      //    keeps the room they were already in. It must not be the way a
      //    collaborator makes one visit permanent, which is precisely what it
      //    had become: a single read wrote a CHAT_THREAD_MEMBER row, and from
      //    then on access outlived both the roster and the revoke.
      if (standing === 'none' && (await this.chatRepo?.findMembership(actorId, threadKey))) return;

      throw new ForbiddenException('Unknown channel');
    }
    const reserved = reservedChannelOf(threadKey);
    if (reserved) {
      // The key names its tenant, and the door compares it. Without this the
      // check for #general is existence-only against a GLOBAL user row, so a
      // member of any org would pass — safe today only because the repository
      // injects org_id on the read, and not safe at all for a push stream that
      // never touches the repository.
      if (reserved.orgId !== currentOrgId()) {
        throw new ForbiddenException('Unknown channel');
      }
      if (reserved.kind === 'org') {
        const actor = await this.users.findByIdOrNull(actorId);
        if (!actor) throw new ForbiddenException('Unknown acting user');
        return;
      }
      if (callerIsOrgStaff(actorRole) || (await this.teams.isManagerAnywhere(actorId))) return;
      throw new ForbiddenException('The managers channel is for admins and team managers');
    }
    const teamId = teamIdFromChannelKey(threadKey);
    if (!teamId) throw new ForbiddenException('Unknown channel');
    // getTeam throws Forbidden/NotFound unless the actor is on the team or staff.
    await this.teams.getTeam(actorId, teamId, actorRole);
  }

  /** The PEER's role in the current org, or null when it cannot be resolved. */
  private async peerOrgRole(peerId: string): Promise<OrgRole | null> {
    const ctx = currentOrgContextOrNull();
    if (!ctx || !this.memberships) return null;
    const m = await this.memberships.findByOrgAndUser(ctx.orgId, peerId);
    return m && m.status === 'active' ? m.role : null;
  }
}
