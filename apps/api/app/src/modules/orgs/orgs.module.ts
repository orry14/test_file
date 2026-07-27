import { Module } from '@nestjs/common';
import { TokenModule } from '../auth/token.module.js';
import { AppConfigService } from '../config/config.service.js';
import { PostgresBaseRepository } from '../postgres/postgres-base.repository.js';
import { InvitesRepository } from './invites.repository.js';
import { MeOrgsController, OrgsController } from './orgs.controller.js';
import { OrgsService } from './orgs.service.js';
import { PostgresInvitesRepository } from './invites.repository.postgres.js';
import { MembershipsRepository } from './memberships.repository.js';
import { PostgresMembershipsRepository } from './memberships.repository.postgres.js';
import { OrgsRepository } from './orgs.repository.js';
import { PostgresOrgsRepository } from './orgs.repository.postgres.js';

/**
 * The tenancy domain: orgs, their rosters and their invites.
 *
 * The three repositories are exported rather than hidden behind OrgsService
 * because the auth layer needs the membership lookup directly on every request
 * — before any org-level service could meaningfully run, and without dragging
 * the whole org surface into the guard's dependency graph.
 *
 * TokenModule (not AuthModule) supplies TokenService: creating an org has to
 * hand back an org token in the same response, because the identity token the
 * caller used to create it cannot read the org they just made. AuthModule
 * already imports THIS module, so importing it back would be a cycle — see
 * token.module.ts.
 */
@Module({
  imports: [TokenModule],
  controllers: [OrgsController, MeOrgsController],
  providers: [
    OrgsService,
    // Backend chosen by dbDriver() — same factory pattern across every module.
    {
      provide: OrgsRepository,
      useFactory: (cfg: AppConfigService, pg: PostgresBaseRepository) =>
        cfg.dbDriver() === 'postgres' ? new PostgresOrgsRepository(pg) : new OrgsRepository(),
      inject: [AppConfigService, PostgresBaseRepository],
    },
    {
      provide: MembershipsRepository,
      useFactory: (cfg: AppConfigService, pg: PostgresBaseRepository) =>
        cfg.dbDriver() === 'postgres'
          ? new PostgresMembershipsRepository(pg)
          : new MembershipsRepository(),
      inject: [AppConfigService, PostgresBaseRepository],
    },
    {
      provide: InvitesRepository,
      useFactory: (cfg: AppConfigService, pg: PostgresBaseRepository) =>
        cfg.dbDriver() === 'postgres' ? new PostgresInvitesRepository(pg) : new InvitesRepository(),
      inject: [AppConfigService, PostgresBaseRepository],
    },
  ],
  exports: [OrgsRepository, MembershipsRepository, InvitesRepository, OrgsService],
})
export class OrgsModule {}
