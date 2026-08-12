import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { EventEmitterModule } from '@nestjs/event-emitter';
import { ThrottlerModule } from '@nestjs/throttler';
import {
  THROTTLE_DEFAULT_LIMIT,
  THROTTLE_DEFAULT_TTL_MS,
} from './common/constants/throttler.constants.js';
import { CommonModule } from './common/common.module.js';
import { UserThrottlerGuard } from './common/guards/user-throttler.guard.js';
import { LoggingInterceptor } from './common/interceptors/logging.interceptor.js';
import { OrgScopeInterceptor } from './common/interceptors/org-scope.interceptor.js';
import { ResponseWrapperInterceptor } from './common/interceptors/response-wrapper.interceptor.js';
import { AppConfigModule } from './modules/config/config.module.js';
import { PostgresModule } from './modules/postgres/postgres.module.js';
import { HealthModule } from './modules/health/health.module.js';
import { AuthModule } from './modules/auth/auth.module.js';
import { UsersModule } from './modules/users/users.module.js';
import { OrgsModule } from './modules/orgs/orgs.module.js';
import { InvitesModule } from './modules/invites/invites.module.js';
import { PlatformModule } from './modules/platform/platform.module.js';
import { TeamsModule } from './modules/teams/teams.module.js';
import { TasksModule } from './modules/tasks/tasks.module.js';
import { GmailModule } from './modules/gmail/gmail.module.js';
import { JiraModule } from './modules/jira/jira.module.js';
import { IntegrationsModule } from './modules/integrations/integrations.module.js';
import { ActivityModule } from './modules/activity/activity.module.js';
import { ChatModule } from './modules/chat/chat.module.js';
import { TwinModule } from './modules/twin/twin.module.js';
import { StorageModule } from './modules/storage/storage.module.js';
import { BitbucketModule } from './modules/bitbucket/bitbucket.module.js';
import { RopeteamModule } from './modules/ropeteam/ropeteam.module.js';
import { SearchModule } from './modules/search/search.module.js';
import { NotificationsModule } from './modules/notifications/notifications.module.js';
import { WebhooksModule } from './modules/webhooks/webhooks.module.js';
import { AppController } from './app.controller.js';
import { MetaController } from './meta.controller.js';

@Module({
  imports: [
    AppConfigModule,
    // Exposes @nestjs/config's ConfigService (reads .env) for any env-var-based
    // wiring; harmless if unused.
    ConfigModule.forRoot({ isGlobal: true }),
    CommonModule,
    // App-wide event bus — producers emit domain events (e.g. `task.*`) that
    // listeners (NotificationsModule) consume, so producers stay decoupled
    // from notification/email side effects. In-process only (single instance).
    EventEmitterModule.forRoot(),
    PostgresModule,
    StorageModule,
    // In-memory rate-limit storage. Single-instance for now; swap to a shared
    // (Redis) storage adapter here if we scale horizontally — until then a
    // second instance silently doubles every limit, because each process keeps
    // its own counters.
    ThrottlerModule.forRoot([
      { name: 'default', ttl: THROTTLE_DEFAULT_TTL_MS, limit: THROTTLE_DEFAULT_LIMIT },
    ]),
    HealthModule,
    AuthModule,
    UsersModule,
    // Tenancy: org/membership/invite storage. CommonModule imports this too —
    // JwtAuthGuard resolves the caller's membership on every request.
    OrgsModule,
    InvitesModule,
    PlatformModule,
    TeamsModule,
    TasksModule,
    GmailModule,
    JiraModule,
    IntegrationsModule,
    ActivityModule,
    ChatModule,
    TwinModule,
    BitbucketModule,
    RopeteamModule,
    SearchModule,
    NotificationsModule,
    WebhooksModule,
  ],
  controllers: [AppController, MetaController],
  providers: [
    // Buckets per user, falling back to IP when nobody is signed in yet.
    { provide: APP_GUARD, useClass: UserThrottlerGuard },
    { provide: APP_INTERCEPTOR, useClass: LoggingInterceptor },
    { provide: APP_INTERCEPTOR, useClass: ResponseWrapperInterceptor },
    // LAST on purpose: global interceptors nest in registration order, so this
    // one sits innermost — its `runInOrg()` wraps the route handler and every
    // service call beneath it, and nothing but the response envelope runs
    // outside the tenant scope. Guards (which resolve `req.user`) always run
    // before interceptors, so the org is known by the time this executes.
    { provide: APP_INTERCEPTOR, useClass: OrgScopeInterceptor },
  ],
})
export class AppModule {}
