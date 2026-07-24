import { Module } from '@nestjs/common';
import { CosmosBaseRepository } from '../cosmos/cosmos-base.repository.js';
import { PostgresBaseRepository } from '../postgres/postgres-base.repository.js';
import { AppConfigService } from '../config/config.service.js';
import { TeamsModule } from '../teams/teams.module.js';
import { UsersModule } from '../users/users.module.js';
import { NotificationsController } from './notifications.controller.js';
import { NotificationsListener } from './notifications.listener.js';
import { NotificationsRepository } from './notifications.repository.js';
import { CosmosNotificationsRepository } from './notifications.repository.cosmos.js';
import { PostgresNotificationsRepository } from './notifications.repository.postgres.js';
import { NotificationsService } from './notifications.service.js';

/**
 * In-app notifications — the top-bar bell's backend. Producers emit `task.*`
 * events (see tasks.events.ts); NotificationsListener translates them into
 * rows. Reads are served by the controller, always scoped to the caller.
 */
@Module({
  imports: [UsersModule, TeamsModule],
  controllers: [NotificationsController],
  providers: [
    NotificationsService,
    NotificationsListener,
    // Backend chosen by dbDriver() — same factory pattern across every module.
    {
      provide: NotificationsRepository,
      useFactory: (
        cfg: AppConfigService,
        cosmos: CosmosBaseRepository,
        pg: PostgresBaseRepository,
      ) => {
        const driver = cfg.dbDriver();
        if (driver === 'postgres') return new PostgresNotificationsRepository(pg);
        if (driver === 'cosmos') return new CosmosNotificationsRepository(cosmos);
        return new NotificationsRepository();
      },
      inject: [AppConfigService, CosmosBaseRepository, PostgresBaseRepository],
    },
  ],
  exports: [NotificationsService],
})
export class NotificationsModule {}
