import { Controller, ForbiddenException, Get } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../../common/types/auth.types.js';
import { AccountsStore } from '../gmail/accounts.store.js';
import { JiraAccountsStore } from '../jira/jira-accounts.store.js';
import { callerIsOrgStaff } from '../teams/org-staff.js';
import { TeamsService } from '../teams/teams.service.js';
import { UsersService } from '../users/users.service.js';

export interface UserIntegrationStatus {
  userId: string;
  gmail: boolean;
  jira: boolean;
}

/**
 * Cross-team read surface: which users have connected which integrations.
 * Visible to platform admins and to anyone managing at least one team — the
 * "did my people wire up their tools?" table. Connection FLAGS only — no
 * tokens, no account emails, nothing sensitive leaves the stores.
 */
@ApiTags('integrations')
@ApiBearerAuth()
@Controller('integrations')
export class IntegrationsStatusController {
  constructor(
    private readonly users: UsersService,
    private readonly teams: TeamsService,
    private readonly gmailAccounts: AccountsStore,
    private readonly jiraAccounts: JiraAccountsStore,
  ) {}

  @Get('status')
  @ApiOperation({
    summary:
      'Per-user connection flags for every integration (gmail, jira). ' +
      'Admins and team managers only. The UI joins this with the roster.',
  })
  async status(@CurrentUser() actor: AuthenticatedUser): Promise<UserIntegrationStatus[]> {
    // actor.role is the caller's role IN THE CURRENT ORG, resolved by
    // JwtAuthGuard from the stored membership — not the legacy global field.
    const allowed = callerIsOrgStaff(actor.role) || (await this.teams.isManagerAnywhere(actor.id));
    if (!allowed) {
      throw new ForbiddenException('Only an admin or a team manager can view this');
    }

    const [gmailUserIds, jiraUserIds, roster] = await Promise.all([
      this.gmailAccounts.listAllUserIds(),
      this.jiraAccounts.listAllUserIds(),
      this.users.listAssignable(),
    ]);
    const gmail = new Set(gmailUserIds);
    const jira = new Set(jiraUserIds);

    return roster.map((u) => ({
      userId: u.id,
      gmail: gmail.has(u.id),
      jira: jira.has(u.id),
    }));
  }
}
