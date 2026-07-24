import { Module } from '@nestjs/common';
import { CosmosBaseRepository } from '../cosmos/cosmos-base.repository.js';
import { PostgresBaseRepository } from '../postgres/postgres-base.repository.js';
import { AppConfigService } from '../config/config.service.js';
import { UsersController } from './users.controller.js';
import { UsersRepository } from './users.repository.js';
import { CosmosUsersRepository } from './users.repository.cosmos.js';
import { PostgresUsersRepository } from './users.repository.postgres.js';
import { UsersService } from './users.service.js';

@Module({
  controllers: [UsersController],
  providers: [
    UsersService,
    // Backend chosen by AppConfigService.dbDriver(): Postgres or Cosmos when
    // configured, else the in-memory contract class (so login works out of the
    // box on a fresh checkout before any DB is wired). Flip with DB_DRIVER.
    {
      provide: UsersRepository,
      useFactory: (
        cfg: AppConfigService,
        cosmos: CosmosBaseRepository,
        pg: PostgresBaseRepository,
      ) => {
        const driver = cfg.dbDriver();
        if (driver === 'postgres') return new PostgresUsersRepository(pg);
        if (driver === 'cosmos') return new CosmosUsersRepository(cosmos);
        return new UsersRepository();
      },
      inject: [AppConfigService, CosmosBaseRepository, PostgresBaseRepository],
    },
  ],
  exports: [UsersService],
})
export class UsersModule {}
