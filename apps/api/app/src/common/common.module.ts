import { Global, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { JwtModule, type JwtSignOptions } from '@nestjs/jwt';
import { AppConfigModule } from '../modules/config/config.module.js';
import { AppConfigService } from '../modules/config/config.service.js';
import { UsersModule } from '../modules/users/users.module.js';
import { JwtAuthGuard } from './guards/jwt-auth.guard.js';

/**
 * Wires up the global JwtAuthGuard plus the JwtModule it depends on.
 * Routes decorated with @Public() skip the guard.
 *
 * Imports UsersModule because the guard now loads the caller to reject
 * deactivated accounts (a valid signature isn't enough — see JwtAuthGuard).
 */
@Global()
@Module({
  imports: [
    UsersModule,
    JwtModule.registerAsync({
      imports: [AppConfigModule],
      inject: [AppConfigService],
      useFactory: (cfg: AppConfigService) => ({
        secret: cfg.auth.jwtSecret,
        signOptions: { expiresIn: cfg.auth.jwtExpiresIn } as JwtSignOptions,
      }),
    }),
  ],
  providers: [JwtAuthGuard, { provide: APP_GUARD, useClass: JwtAuthGuard }],
  exports: [JwtModule, JwtAuthGuard],
})
export class CommonModule {}
