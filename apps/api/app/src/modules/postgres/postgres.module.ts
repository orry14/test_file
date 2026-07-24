import { Global, Module } from '@nestjs/common';
import { PostgresBaseRepository } from './postgres-base.repository.js';
import { PostgresService } from './postgres.service.js';

/**
 * Global Postgres plumbing — domain repositories inject `PostgresBaseRepository`
 * and never need to import this module explicitly. Mirrors CosmosModule; both
 * are always registered, and each module's factory picks the one the active
 * `DB_DRIVER` selects (see AppConfigService.dbDriver).
 */
@Global()
@Module({
  providers: [PostgresService, PostgresBaseRepository],
  exports: [PostgresService, PostgresBaseRepository],
})
export class PostgresModule {}
