import { Module } from '@nestjs/common';
import { GmailModule } from '../gmail/gmail.module.js';
import { JiraModule } from '../jira/jira.module.js';
import { TasksModule } from '../tasks/tasks.module.js';
import { TeamsModule } from '../teams/teams.module.js';
import { UsersModule } from '../users/users.module.js';
import { ActivityController } from './activity.controller.js';
import { ActivityService } from './activity.service.js';

/** "Today's work" aggregation for the manager dashboard's activity bars. */
@Module({
  imports: [UsersModule, TeamsModule, TasksModule, GmailModule, JiraModule],
  controllers: [ActivityController],
  providers: [ActivityService],
})
export class ActivityModule {}
