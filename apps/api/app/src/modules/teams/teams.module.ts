import { Module } from '@nestjs/common';
import { PostgresBaseRepository } from '../postgres/postgres-base.repository.js';
import { AppConfigService } from '../config/config.service.js';
import { UsersModule } from '../users/users.module.js';
import { RosterRemovalController, TeamsController } from './teams.controller.js';
import { TeamsRepository } from './teams.repository.js';
import { PostgresTeamsRepository } from './teams.repository.postgres.js';
import { TeamsService } from './teams.service.js';

@Module({
  imports: [UsersModule],
  controllers: [TeamsController, RosterRemovalController],
  providers: [
    TeamsService,
    // Backend chosen by dbDriver() — same factory pattern across every module.
    {
      provide: TeamsRepository,
      useFactory: (cfg: AppConfigService, pg: PostgresBaseRepository) => {
        const driver = cfg.dbDriver();
        if (driver === 'postgres') return new PostgresTeamsRepository(pg);
        return new TeamsRepository();
      },
      inject: [AppConfigService, PostgresBaseRepository],
    },
  ],
  exports: [TeamsService],
})
export class TeamsModule {}
