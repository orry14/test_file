import { Module } from '@nestjs/common';
import { PostgresBaseRepository } from '../postgres/postgres-base.repository.js';
import { AppConfigService } from '../config/config.service.js';
import { AccountsStore } from './accounts.store.js';
import { PostgresAccountsStore } from './accounts.store.postgres.js';
import { GmailController } from './gmail.controller.js';
import { GmailService } from './gmail.service.js';
import { GoogleOAuthController } from './google-oauth.controller.js';
import { GoogleOAuthService } from './google-oauth.service.js';
import { OAuthStateStore } from './oauth-state.store.js';
import { PostgresOAuthStateStore } from './oauth-state.store.postgres.js';
import { TokenCryptoService } from './token-crypto.service.js';

/**
 * Gmail integration: connect Google accounts via OAuth and read recent inbox
 * messages across them.
 *
 * AppConfigService, the Postgres base repository, and the global JwtAuthGuard
 * come from the global AppConfigModule / PostgresModule / CommonModule, so
 * nothing extra is imported here.
 */
@Module({
  controllers: [GoogleOAuthController, GmailController],
  providers: [
    GoogleOAuthService,
    GmailService,
    TokenCryptoService,
    // Backend chosen by dbDriver(); in-memory contract classes as fallback.
    {
      provide: AccountsStore,
      useFactory: (cfg: AppConfigService, pg: PostgresBaseRepository) => {
        const driver = cfg.dbDriver();
        if (driver === 'postgres') return new PostgresAccountsStore(pg);
        return new AccountsStore();
      },
      inject: [AppConfigService, PostgresBaseRepository],
    },
    {
      provide: OAuthStateStore,
      useFactory: (cfg: AppConfigService, pg: PostgresBaseRepository) => {
        const driver = cfg.dbDriver();
        if (driver === 'postgres') return new PostgresOAuthStateStore(pg);
        return new OAuthStateStore();
      },
      inject: [AppConfigService, PostgresBaseRepository],
    },
  ],
  exports: [GoogleOAuthService, GmailService, AccountsStore],
})
export class GmailModule {}
