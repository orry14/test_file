import { Module } from '@nestjs/common';
import { CosmosBaseRepository } from '../cosmos/cosmos-base.repository.js';
import { PostgresBaseRepository } from '../postgres/postgres-base.repository.js';
import { AppConfigService } from '../config/config.service.js';
import { TasksModule } from '../tasks/tasks.module.js';
import { TeamsModule } from '../teams/teams.module.js';
import { UsersModule } from '../users/users.module.js';
import { OmniagentClient } from './omniagent.client.js';
import { TwinController } from './twin.controller.js';
import { TwinRepository } from './twin.repository.js';
import { CosmosTwinRepository } from './twin.repository.cosmos.js';
import { PostgresTwinRepository } from './twin.repository.postgres.js';
import { TwinService } from './twin.service.js';

@Module({
  imports: [UsersModule, TeamsModule, TasksModule],
  controllers: [TwinController],
  providers: [
    TwinService,
    OmniagentClient,
    // Backend chosen by dbDriver() — house pattern.
    {
      provide: TwinRepository,
      useFactory: (
        cfg: AppConfigService,
        cosmos: CosmosBaseRepository,
        pg: PostgresBaseRepository,
      ) => {
        const driver = cfg.dbDriver();
        if (driver === 'postgres') return new PostgresTwinRepository(pg);
        if (driver === 'cosmos') return new CosmosTwinRepository(cosmos);
        return new TwinRepository();
      },
      inject: [AppConfigService, CosmosBaseRepository, PostgresBaseRepository],
    },
  ],
  exports: [TwinService],
})
export class TwinModule {}
