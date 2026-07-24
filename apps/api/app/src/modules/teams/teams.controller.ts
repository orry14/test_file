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
import type { AuthenticatedUser } from '../../common/types/auth.types.js';
import { AssignMembersDto } from './dto/assign-members.dto.js';
import { CreateTeamDto } from './dto/create-team.dto.js';
import { InviteToTeamDto } from './dto/invite-to-team.dto.js';
import { SetMemberRoleDto } from './dto/set-member-role.dto.js';
import { UpdateTeamDto } from './dto/update-team.dto.js';
import { TeamsService } from './teams.service.js';

/**
 * Teams + per-team roles. All routes are JWT-guarded (global guard); the
 * WHO-can-do-WHAT rules live in TeamsService, keyed off the acting user —
 * admin (platform-wide) vs team manager vs member.
 */
@ApiTags('teams')
@ApiBearerAuth()
@Controller('teams')
export class TeamsController {
  constructor(private readonly teams: TeamsService) {}

  @Get()
  @ApiOperation({
    summary:
      'Teams visible to the caller — every team for admins, own teams for ' +
      'everyone else. Backs the team switcher across the whole UI.',
  })
  list(@CurrentUser() user: AuthenticatedUser) {
    return this.teams.listForActor(user.id);
  }

  @Get(':id')
  @ApiOperation({ summary: 'One team (admin or a member of that team).' })
  get(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.teams.getTeam(user.id, id);
  }

  @Post()
  @ApiOperation({ summary: 'Create a team (admin only). Can seed members in the same call.' })
  create(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateTeamDto) {
    return this.teams.createTeam(user.id, dto);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Rename / edit description or colour (admin or team manager).' })
  update(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateTeamDto,
  ) {
    return this.teams.updateTeam(user.id, id, dto);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Delete a team (admin only).' })
  async remove(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string) {
    await this.teams.deleteTeam(user.id, id);
  }

  @Post(':id/members')
  @ApiOperation({
    summary:
      'Assign users to the team (admin or team manager). Deduped — re-adding ' +
      'an existing member keeps their current role.',
  })
  addMembers(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AssignMembersDto,
  ) {
    return this.teams.addMembers(user.id, id, dto.userIds, dto.role ?? 'member');
  }

  @Post(':id/invite')
  @ApiOperation({
    summary:
      'Invite by email into this team (admin or team manager). Creates the ' +
      '`invited` user when the address is new; existing users are just added. ' +
      'Idempotent when already a member.',
  })
  invite(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: InviteToTeamDto,
  ) {
    return this.teams.inviteToTeam(user.id, id, dto.email, dto.name);
  }

  @Delete(':id/members/:userId')
  @ApiOperation({ summary: 'Remove a member from the team (admin or team manager).' })
  removeMember(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    // No ParseUUIDPipe — legacy user rows can carry non-UUID ids.
    @Param('userId') userId: string,
  ) {
    return this.teams.removeMember(user.id, id, userId);
  }

  @Patch(':id/members/:userId')
  @ApiOperation({
    summary:
      "Change a member's per-team role (admin or team manager). A manager " +
      "can't demote the team's last manager.",
  })
  setMemberRole(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    // No ParseUUIDPipe — legacy user rows can carry non-UUID ids.
    @Param('userId') userId: string,
    @Body() dto: SetMemberRoleDto,
  ) {
    return this.teams.setMemberRole(user.id, id, userId, dto.role);
  }
}
