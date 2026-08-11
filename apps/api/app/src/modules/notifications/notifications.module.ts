import { Module } from '@nestjs/common';
import { PostgresBaseRepository } from '../postgres/postgres-base.repository.js';
import { AppConfigService } from '../config/config.service.js';
import { ChatModule } from '../chat/chat.module.js';
import { TeamsModule } from '../teams/teams.module.js';
import { UsersModule } from '../users/users.module.js';
import { NotificationsController } from './notifications.controller.js';
import { NotificationsListener } from './notifications.listener.js';
import { NotificationsRepository } from './notifications.repository.js';
import { PostgresNotificationsRepository } from './notifications.repository.postgres.js';
import { NotificationsService } from './notifications.service.js';

/**
 * In-app notifications — the top-bar bell's backend. Producers emit `task.*`
 * events (see tasks.events.ts); NotificationsListener translates them into
 * rows. Reads are served by the controller, always scoped to the caller.
 */
@Module({
  // ChatModule provides the stream bus the bell push rides on.
  imports: [UsersModule, TeamsModule, ChatModule],
  controllers: [NotificationsController],
  providers: [
    NotificationsService,
    NotificationsListener,
    // Backend chosen by dbDriver() — same factory pattern across every module.
    {
      provide: NotificationsRepository,
      useFactory: (cfg: AppConfigService, pg: PostgresBaseRepository) => {
        const driver = cfg.dbDriver();
        if (driver === 'postgres') return new PostgresNotificationsRepository(pg);
        return new NotificationsRepository();
      },
      inject: [AppConfigService, PostgresBaseRepository],
    },
  ],
  exports: [NotificationsService],
})
export class NotificationsModule {}
