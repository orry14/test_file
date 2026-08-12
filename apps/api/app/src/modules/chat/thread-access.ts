import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { currentOrgContextOrNull, currentOrgId } from '../../common/context/org-context.js';
import { MembershipsRepository } from '../orgs/memberships.repository.js';
import type { OrgRole } from '../orgs/orgs.types.js';
import { callerIsOrgStaff, isOrgStaff } from '../teams/org-staff.js';
import { TeamsService } from '../teams/teams.service.js';
import { UsersService } from '../users/users.service.js';
import {
  channelKeyForTeam,
  dmPeerOf,
  managersChannelKey,
  orgChannelKey,
  reservedChannelOf,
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
  ) {}

  async assertCanAccess(actorId: string, threadKey: string, actorRole?: OrgRole): Promise<void> {
    switch (threadKindOf(threadKey)) {
      case 'dm': {
        const peer = dmPeerOf(threadKey, actorId);
        if (!peer) throw new ForbiddenException('Not your conversation');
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
  ): Promise<Array<{ threadKey: string; name: string }>> {
    const orgId = currentOrgId();
    const channels = [{ threadKey: orgChannelKey(orgId), name: 'General' }];
    if (callerIsOrgStaff(actorRole) || (await this.teams.isManagerAnywhere(actorId))) {
      channels.push({ threadKey: managersChannelKey(orgId), name: 'Managers' });
    }
    const teams = await this.teams.listForActor(actorId, actorRole);
    for (const t of teams) {
      channels.push({ threadKey: channelKeyForTeam(t.id), name: t.name });
    }
    return channels;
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
