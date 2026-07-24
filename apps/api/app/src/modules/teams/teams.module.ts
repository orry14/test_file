import { Module } from '@nestjs/common';
import { CosmosBaseRepository } from '../cosmos/cosmos-base.repository.js';
import { PostgresBaseRepository } from '../postgres/postgres-base.repository.js';
import { AppConfigService } from '../config/config.service.js';
import { UsersModule } from '../users/users.module.js';
import { TeamsController } from './teams.controller.js';
import { TeamsRepository } from './teams.repository.js';
import { CosmosTeamsRepository } from './teams.repository.cosmos.js';
import { PostgresTeamsRepository } from './teams.repository.postgres.js';
import { TeamsService } from './teams.service.js';

@Module({
  imports: [UsersModule],
  controllers: [TeamsController],
  providers: [
    TeamsService,
    // Backend chosen by dbDriver() — same factory pattern across every module.
    {
      provide: TeamsRepository,
      useFactory: (
        cfg: AppConfigService,
        cosmos: CosmosBaseRepository,
        pg: PostgresBaseRepository,
      ) => {
        const driver = cfg.dbDriver();
        if (driver === 'postgres') return new PostgresTeamsRepository(pg);
        if (driver === 'cosmos') return new CosmosTeamsRepository(cosmos);
        return new TeamsRepository();
      },
      inject: [AppConfigService, CosmosBaseRepository, PostgresBaseRepository],
    },
  ],
  exports: [TeamsService],
})
export class TeamsModule {}
