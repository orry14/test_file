import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import type { Request } from 'express';
import { UsersService } from '../../modules/users/users.service.js';
import type { AuthenticatedUser } from '../types/auth.types.js';

/**
 * Route guard for platform-admin-only endpoints. Runs AFTER the global
 * JwtAuthGuard (which populates req.user); loads the caller's row and requires
 * role === 'admin'. Role is checked against storage on every call — the JWT
 * carries no role claim, so a demotion takes effect immediately.
 *
 * Use per-route: `@UseGuards(AdminGuard)`. The consuming module must have
 * UsersService in scope (import UsersModule).
 */
@Injectable()
export class AdminGuard implements CanActivate {
  constructor(private readonly users: UsersService) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<Request & { user?: AuthenticatedUser }>();
    const auth = req.user;
    if (!auth) throw new ForbiddenException('Not authenticated');

    const user = await this.users.findByIdOrNull(auth.id);
    if (user?.role !== 'admin') {
      throw new ForbiddenException('Admin access required');
    }
    return true;
  }
}
