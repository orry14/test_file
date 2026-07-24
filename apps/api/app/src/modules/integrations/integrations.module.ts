import { Module } from '@nestjs/common';
import { GmailModule } from '../gmail/gmail.module.js';
import { JiraModule } from '../jira/jira.module.js';
import { TeamsModule } from '../teams/teams.module.js';
import { UsersModule } from '../users/users.module.js';
import { IntegrationsStatusController } from './integrations-status.controller.js';

/** Cross-integration read surfaces (per-user connection status for admins/managers). */
@Module({
  imports: [UsersModule, TeamsModule, GmailModule, JiraModule],
  controllers: [IntegrationsStatusController],
})
export class IntegrationsModule {}
