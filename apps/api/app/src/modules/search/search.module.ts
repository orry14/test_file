import { Module } from '@nestjs/common';
import { AppConfigService } from '../config/config.service.js';
import { ChatModule } from '../chat/chat.module.js';
import { OrgsModule } from '../orgs/orgs.module.js';
import { PostgresBaseRepository } from '../postgres/postgres-base.repository.js';
import { RopeteamModule } from '../ropeteam/ropeteam.module.js';
import { TeamsModule } from '../teams/teams.module.js';
import { UsersModule } from '../users/users.module.js';
import { SearchController } from './search.controller.js';
import { PostgresSearchRepository, SearchRepository } from './search.repository.js';
import { SearchService } from './search.service.js';

/**
 * Search sits OUTSIDE both the chat and ropeteam modules on purpose: it reads
 * both stores, and the S13 firewall forbids either of those directories from
 * naming the other's internals. A read surface that only serves door-checked
 * results feeds no report and stores nothing, so it may see both.
 */
@Module({
  // UsersModule and the repositories the device guard needs: the guard runs
  // HERE (see ropeteam.module.ts on why), so its whole dependency set must
  // resolve from this module's injector.
  imports: [ChatModule, RopeteamModule, OrgsModule, TeamsModule, UsersModule],
  controllers: [SearchController],
  providers: [
    SearchService,
    {
      provide: SearchRepository,
      useFactory: (cfg: AppConfigService, pg: PostgresBaseRepository) => {
        const driver = cfg.dbDriver();
        if (driver === 'postgres') return new PostgresSearchRepository(pg);
        return new SearchRepository();
      },
      inject: [AppConfigService, PostgresBaseRepository],
    },
  ],
})
export class SearchModule {}
