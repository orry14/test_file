import { Module } from '@nestjs/common';
import { AppConfigService } from '../config/config.service.js';
import { PostgresBaseRepository } from '../postgres/postgres-base.repository.js';
import { InvitesRepository } from './invites.repository.js';
import { PostgresInvitesRepository } from './invites.repository.postgres.js';
import { MembershipsRepository } from './memberships.repository.js';
import { PostgresMembershipsRepository } from './memberships.repository.postgres.js';
import { OrgsRepository } from './orgs.repository.js';
import { PostgresOrgsRepository } from './orgs.repository.postgres.js';

/**
 * The tenancy domain: orgs, their rosters and their invites.
 *
 * Repositories only — no controller, no service. The HTTP surface (create an
 * org, invite, accept, switch) and the guard that turns a request into an
 * `runInOrg()` scope land in later waves; this module exists so they have a
 * storage layer to build on, and so the doc types and key conventions are fixed
 * before anything depends on them.
 *
 * The three repositories are exported rather than hidden behind a service
 * because the auth layer needs the membership lookup directly on every request,
 * before any org-level service could meaningfully run.
 */
@Module({
  providers: [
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
  exports: [OrgsRepository, MembershipsRepository, InvitesRepository],
})
export class OrgsModule {}
