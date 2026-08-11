import { Module } from '@nestjs/common';
import { PostgresBaseRepository } from '../postgres/postgres-base.repository.js';
import { AppConfigService } from '../config/config.service.js';
import { OrgsModule } from '../orgs/orgs.module.js';
import { UsersController } from './users.controller.js';
import { UsersRepository } from './users.repository.js';
import { PostgresUsersRepository } from './users.repository.postgres.js';
import { UsersService } from './users.service.js';

@Module({
  // OrgsModule: USER is a global doc type, so every roster listing must
  // intersect with the current org's memberships — see
  // UsersService.orgMemberships for why the storage layer can't do this one.
  // Safe to import: OrgsModule pulls in only TokenModule, so no cycle.
  imports: [OrgsModule],
  controllers: [UsersController],
  providers: [
    UsersService,
    // Backend chosen by AppConfigService.dbDriver(): Postgres when configured,
    // else the in-memory contract class (so login works out of the box on a
    // fresh checkout before any DB is wired). Flip with DB_DRIVER.
    {
      provide: UsersRepository,
      useFactory: (cfg: AppConfigService, pg: PostgresBaseRepository) => {
        const driver = cfg.dbDriver();
        if (driver === 'postgres') return new PostgresUsersRepository(pg);
        return new UsersRepository();
      },
      inject: [AppConfigService, PostgresBaseRepository],
    },
  ],
  exports: [UsersService],
})
export class UsersModule {}
