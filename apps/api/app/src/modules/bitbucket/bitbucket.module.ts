import { Module } from '@nestjs/common';
import { CosmosBaseRepository } from '../cosmos/cosmos-base.repository.js';
import { PostgresBaseRepository } from '../postgres/postgres-base.repository.js';
import { AppConfigService } from '../config/config.service.js';
import { BitbucketAccountsStore } from './bitbucket-accounts.store.js';
import { CosmosBitbucketAccountsStore } from './bitbucket-accounts.store.cosmos.js';
import { PostgresBitbucketAccountsStore } from './bitbucket-accounts.store.postgres.js';
import { BitbucketApiService } from './bitbucket-api.service.js';
import { BitbucketController } from './bitbucket.controller.js';
import { BitbucketOAuthController } from './bitbucket-oauth.controller.js';
import { BitbucketOAuthService } from './bitbucket-oauth.service.js';
import { BitbucketOAuthStateStore } from './bitbucket-oauth-state.store.js';
import { CosmosBitbucketOAuthStateStore } from './bitbucket-oauth-state.store.cosmos.js';
import { PostgresBitbucketOAuthStateStore } from './bitbucket-oauth-state.store.postgres.js';
import { BitbucketTokenCryptoService } from './bitbucket-token-crypto.service.js';

/**
 * Bitbucket Cloud integration (read-only).
 *   - BitbucketOAuthController / BitbucketOAuthService: OAuth connect/callback/
 *     list/disconnect with encrypted refresh-token storage.
 *   - BitbucketController / BitbucketApiService: read-only REST 2.0 surface
 *     (repositories, pull requests, commits), addressed by workspace slug.
 *
 * AppConfigService, the CosmosBaseRepository, and the global JwtAuthGuard come
 * from the (global) AppConfigModule / CosmosModule / CommonModule.
 */
@Module({
  controllers: [BitbucketOAuthController, BitbucketController],
  providers: [
    BitbucketOAuthService,
    BitbucketApiService,
    BitbucketTokenCryptoService,
    // Backend chosen by dbDriver(); in-memory contract classes as fallback.
    {
      provide: BitbucketAccountsStore,
      useFactory: (
        cfg: AppConfigService,
        cosmos: CosmosBaseRepository,
        pg: PostgresBaseRepository,
      ) => {
        const driver = cfg.dbDriver();
        if (driver === 'postgres') return new PostgresBitbucketAccountsStore(pg);
        if (driver === 'cosmos') return new CosmosBitbucketAccountsStore(cosmos);
        return new BitbucketAccountsStore();
      },
      inject: [AppConfigService, CosmosBaseRepository, PostgresBaseRepository],
    },
    {
      provide: BitbucketOAuthStateStore,
      useFactory: (
        cfg: AppConfigService,
        cosmos: CosmosBaseRepository,
        pg: PostgresBaseRepository,
      ) => {
        const driver = cfg.dbDriver();
        if (driver === 'postgres') return new PostgresBitbucketOAuthStateStore(pg);
        if (driver === 'cosmos') return new CosmosBitbucketOAuthStateStore(cosmos);
        return new BitbucketOAuthStateStore();
      },
      inject: [AppConfigService, CosmosBaseRepository, PostgresBaseRepository],
    },
  ],
  exports: [BitbucketOAuthService, BitbucketApiService, BitbucketAccountsStore],
})
export class BitbucketModule {}
