import { Global, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { JwtModule, type JwtSignOptions } from '@nestjs/jwt';
import { AppConfigModule } from '../modules/config/config.module.js';
import { AppConfigService } from '../modules/config/config.service.js';
import { OrgsModule } from '../modules/orgs/orgs.module.js';
import { UsersModule } from '../modules/users/users.module.js';
import { JwtAuthGuard } from './guards/jwt-auth.guard.js';
import { RolesGuard } from './guards/roles.guard.js';

/**
 * The authentication/authorization backbone: the JwtModule that verifies
 * tokens, plus the two global guards that turn one into a caller.
 *
 * Guard ORDER is load-bearing. Nest applies global guards in registration
 * order, so JwtAuthGuard (which resolves `req.user`, including the caller's
 * role in the org named by the token) must be listed before RolesGuard (which
 * reads that role). Reversing these two would make every @Roles() route reject
 * everyone — see roles.guard.spec.ts / org-scope.interceptor.spec.ts, which
 * exercise the real chain rather than the guards in isolation.
 *
 * Imports:
 *   - OrgsModule — JwtAuthGuard resolves the caller's MEMBERSHIP on every
 *     authenticated request (role + tokenVersion come from the stored row, not
 *     from the token's claims).
 *   - UsersModule — the platform-level ban check (User.status).
 *
 * Neither imports CommonModule back, so this is a tree, not a cycle.
 */
@Global()
@Module({
  imports: [
    UsersModule,
    OrgsModule,
    JwtModule.registerAsync({
      imports: [AppConfigModule],
      inject: [AppConfigService],
      useFactory: (cfg: AppConfigService) => ({
        secret: cfg.auth.jwtSecret,
        signOptions: { expiresIn: cfg.auth.jwtExpiresIn } as JwtSignOptions,
      }),
    }),
  ],
  providers: [
    JwtAuthGuard,
    RolesGuard,
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: RolesGuard },
  ],
  exports: [JwtModule, JwtAuthGuard, RolesGuard],
})
export class CommonModule {}
