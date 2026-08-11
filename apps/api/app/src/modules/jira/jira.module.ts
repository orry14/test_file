import { Module } from '@nestjs/common';
import { PostgresBaseRepository } from '../postgres/postgres-base.repository.js';
import { AppConfigService } from '../config/config.service.js';
import { JiraAccountsStore } from './jira-accounts.store.js';
import { PostgresJiraAccountsStore } from './jira-accounts.store.postgres.js';
import { JiraApiService } from './jira-api.service.js';
import { JiraController } from './jira.controller.js';
import { JiraOAuthController } from './jira-oauth.controller.js';
import { JiraOAuthService } from './jira-oauth.service.js';
import { JiraOAuthStateStore } from './jira-oauth-state.store.js';
import { PostgresJiraOAuthStateStore } from './jira-oauth-state.store.postgres.js';
import { JiraTokenCryptoService } from './jira-token-crypto.service.js';

/**
 * Jira Cloud integration.
 *   - JiraOAuthController / JiraOAuthService: 3LO connect/callback/list/disconnect
 *     with encrypted refresh-token storage.
 *   - JiraController / JiraApiService: Jira REST v3 surface (projects, JQL search,
 *     single issue, assigned issues, plus create issue / comment / transition).
 *
 * AppConfigService, the PostgresBaseRepository, and the global JwtAuthGuard come
 * from the (global) AppConfigModule / PostgresModule / CommonModule, so nothing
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
      useFactory: (cfg: AppConfigService, pg: PostgresBaseRepository) => {
        const driver = cfg.dbDriver();
        if (driver === 'postgres') return new PostgresJiraAccountsStore(pg);
        return new JiraAccountsStore();
      },
      inject: [AppConfigService, PostgresBaseRepository],
    },
    {
      provide: JiraOAuthStateStore,
      useFactory: (cfg: AppConfigService, pg: PostgresBaseRepository) => {
        const driver = cfg.dbDriver();
        if (driver === 'postgres') return new PostgresJiraOAuthStateStore(pg);
        return new JiraOAuthStateStore();
      },
      inject: [AppConfigService, PostgresBaseRepository],
    },
  ],
  exports: [JiraOAuthService, JiraApiService, JiraAccountsStore],
})
export class JiraModule {}
