import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import type { AuthenticatedUser } from '../../common/types/auth.types.js';
import { AssignMembersDto } from './dto/assign-members.dto.js';
import { CreateTeamDto } from './dto/create-team.dto.js';
import { InviteToTeamDto } from './dto/invite-to-team.dto.js';
import { SetMemberRoleDto } from './dto/set-member-role.dto.js';
import { UpdateTeamDto } from './dto/update-team.dto.js';
import { TeamsService } from './teams.service.js';

/**
 * Teams + per-team roles. All routes are JWT-guarded (global guard).
 *
 * Two layers of authorization, on purpose:
 *   - Whole-endpoint staff rules are `@Roles('owner','admin')` here, so the
 *     controller reads as the complete list of privileged routes.
 *   - Mixed rules ("staff OR a manager of THIS team") stay in TeamsService,
 *     which needs the team row to answer them. Those get the caller's per-org
 *     role passed down as `user.role` — the role on their OrgMembership for the
 *     org this request is scoped to, never the legacy global `User.role`.
 */
@ApiTags('teams')
@ApiBearerAuth()
@Controller('teams')
export class TeamsController {
  constructor(private readonly teams: TeamsService) {}

  @Get()
  @ApiOperation({
    summary:
      'Teams visible to the caller — every team for org owners/admins, own ' +
      'teams for everyone else. Backs the team switcher across the whole UI.',
  })
  list(@CurrentUser() user: AuthenticatedUser) {
    return this.teams.listForActor(user.id, user.role);
  }

  @Get(':id')
  @ApiOperation({ summary: 'One team (org owner/admin, or a member of that team).' })
  get(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.teams.getTeam(user.id, id, user.role);
  }

  @Post()
  @Roles('owner', 'admin')
  @ApiOperation({
    summary:
      'Create a team (org owners/admins). Can seed members in the same call; ' +
      'the creator joins as the first manager.',
  })
  create(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateTeamDto) {
    return this.teams.createTeam(user.id, dto);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Rename / edit description or colour (org staff or team manager).' })
  update(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateTeamDto,
  ) {
    return this.teams.updateTeam(user.id, id, dto, user.role);
  }

  @Delete(':id')
  @Roles('owner', 'admin')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Delete a team (org owners/admins).' })
  async remove(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string) {
    await this.teams.deleteTeam(user.id, id);
  }

  @Post(':id/members')
  @ApiOperation({
    summary:
      'Assign users to the team (org staff or team manager). Deduped — ' +
      're-adding an existing member keeps their current role.',
  })
  addMembers(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AssignMembersDto,
  ) {
    return this.teams.addMembers(user.id, id, dto.userIds, dto.role ?? 'member', user.role);
  }

  @Post(':id/invite')
  @ApiOperation({
    summary:
      'Invite by email into this team (org staff or team manager). Creates the ' +
      '`invited` user when the address is new; existing users are just added. ' +
      'Idempotent when already a member.',
  })
  invite(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: InviteToTeamDto,
  ) {
    return this.teams.inviteToTeam(user.id, id, dto.email, dto.name, user.role);
  }

  @Delete(':id/members/:userId')
  @ApiOperation({ summary: 'Remove a member from the team (org staff or team manager).' })
  removeMember(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    // No ParseUUIDPipe — legacy user rows can carry non-UUID ids.
    @Param('userId') userId: string,
  ) {
    return this.teams.removeMember(user.id, id, userId, user.role);
  }

  @Patch(':id/members/:userId')
  @ApiOperation({
    summary:
      "Change a member's per-team role (org staff or team manager). A manager " +
      "can't demote the team's last manager.",
  })
  setMemberRole(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    // No ParseUUIDPipe — legacy user rows can carry non-UUID ids.
    @Param('userId') userId: string,
    @Body() dto: SetMemberRoleDto,
  ) {
    return this.teams.setMemberRole(user.id, id, userId, dto.role, user.role);
  }
}

/**
 * Keeps the URL the web app has always called, but lives in this module:
 * removal now also unstaffs, and teams depend on users, so UsersController
 * cannot reach TeamsService without a cycle.
 */
@ApiTags('users')
@ApiBearerAuth()
@Controller()
export class RosterRemovalController {
  constructor(private readonly teams: TeamsService) {}

  @Post('users/:id/remove')
  @Roles('owner', 'admin')
  @ApiOperation({
    summary:
      'Remove a user from the roster — NOT destructive. Resets their status to ' +
      "'pending' (the same state a fresh signup starts in), which drops them off " +
      'every roster page, and unstaffs them from every team. Their row and synced ' +
      'data survive: logging back in restores them to the roster automatically, ' +
      'but an admin re-assigns their teams. Admin only, never your own.',
  })
  removeUser(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.teams.removeUserFromRoster(user.id, id);
  }
}
