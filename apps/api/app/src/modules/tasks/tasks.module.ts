import { Module } from '@nestjs/common';
import { PostgresBaseRepository } from '../postgres/postgres-base.repository.js';
import { AppConfigService } from '../config/config.service.js';
import { TeamsModule } from '../teams/teams.module.js';
import { UsersModule } from '../users/users.module.js';
import { TasksController } from './tasks.controller.js';
import { TasksRepository } from './tasks.repository.js';
import { PostgresTasksRepository } from './tasks.repository.postgres.js';
import { TasksService } from './tasks.service.js';

@Module({
  imports: [UsersModule, TeamsModule],
  controllers: [TasksController],
  providers: [
    TasksService,
    // Backend chosen by dbDriver() — same factory pattern across every module.
    {
      provide: TasksRepository,
      useFactory: (cfg: AppConfigService, pg: PostgresBaseRepository) => {
        const driver = cfg.dbDriver();
        if (driver === 'postgres') return new PostgresTasksRepository(pg);
        return new TasksRepository();
      },
      inject: [AppConfigService, PostgresBaseRepository],
    },
  ],
  exports: [TasksService],
})
export class TasksModule {}
