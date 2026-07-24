import { Module } from '@nestjs/common';
import { CosmosBaseRepository } from '../cosmos/cosmos-base.repository.js';
import { PostgresBaseRepository } from '../postgres/postgres-base.repository.js';
import { AppConfigService } from '../config/config.service.js';
import { JiraAccountsStore } from './jira-accounts.store.js';
import { CosmosJiraAccountsStore } from './jira-accounts.store.cosmos.js';
import { PostgresJiraAccountsStore } from './jira-accounts.store.postgres.js';
import { JiraApiService } from './jira-api.service.js';
import { JiraController } from './jira.controller.js';
import { JiraOAuthController } from './jira-oauth.controller.js';
import { JiraOAuthService } from './jira-oauth.service.js';
import { JiraOAuthStateStore } from './jira-oauth-state.store.js';
import { CosmosJiraOAuthStateStore } from './jira-oauth-state.store.cosmos.js';
import { PostgresJiraOAuthStateStore } from './jira-oauth-state.store.postgres.js';
import { JiraTokenCryptoService } from './jira-token-crypto.service.js';

/**
 * Jira Cloud integration.
 *   - JiraOAuthController / JiraOAuthService: 3LO connect/callback/list/disconnect
 *     with encrypted refresh-token storage.
 *   - JiraController / JiraApiService: Jira REST v3 surface (projects, JQL search,
 *     single issue, assigned issues, plus create issue / comment / transition).
 *
 * AppConfigService, the CosmosBaseRepository, and the global JwtAuthGuard come
 * from the (global) AppConfigModule / CosmosModule / CommonModule, so nothing
 * extra is imported here.
 */
@Module({
  controllers: [JiraOAuthController, JiraController],
  providers: [
    JiraOAuthService,
    JiraApiService,
    JiraTokenCryptoService,
    // Backend chosen by dbDriver(); in-memory contract classes as fallback.
    {
      provide: JiraAccountsStore,
      useFactory: (
        cfg: AppConfigService,
        cosmos: CosmosBaseRepository,
        pg: PostgresBaseRepository,
      ) => {
        const driver = cfg.dbDriver();
        if (driver === 'postgres') return new PostgresJiraAccountsStore(pg);
        if (driver === 'cosmos') return new CosmosJiraAccountsStore(cosmos);
        return new JiraAccountsStore();
      },
      inject: [AppConfigService, CosmosBaseRepository, PostgresBaseRepository],
    },
    {
      provide: JiraOAuthStateStore,
      useFactory: (
        cfg: AppConfigService,
        cosmos: CosmosBaseRepository,
        pg: PostgresBaseRepository,
      ) => {
        const driver = cfg.dbDriver();
        if (driver === 'postgres') return new PostgresJiraOAuthStateStore(pg);
        if (driver === 'cosmos') return new CosmosJiraOAuthStateStore(cosmos);
        return new JiraOAuthStateStore();
      },
      inject: [AppConfigService, CosmosBaseRepository, PostgresBaseRepository],
    },
  ],
  exports: [JiraOAuthService, JiraApiService, JiraAccountsStore],
})
export class JiraModule {}
