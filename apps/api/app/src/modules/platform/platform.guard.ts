import { CanActivate, ExecutionContext, Injectable, NotFoundException } from '@nestjs/common';
import { AppConfigService } from '../config/config.service.js';
import type { AuthenticatedUser } from '../../common/types/auth.types.js';

/**
 * Gate for the platform-operator surface — us, not a customer.
 *
 * Two deliberate choices:
 *
 *  - The allowlist is **env-only** (`AUTH_PLATFORM_OPERATOR_EMAILS`). A role
 *    stored on a row can be granted from inside the product, so any
 *    privilege-escalation bug in a tenant surface would reach the platform.
 *    This list changes by deploy or not at all.
 *
 *  - A non-operator gets **404, not 403**. 403 confirms the route exists and
 *    tells an attacker exactly which address to go after; 404 says nothing.
 *    Operators know the surface is there because they were told.
 *
 * Identity comes from the verified token, never from a header or body — so this
 * cannot be spoofed by a caller who merely knows an operator's address.
 */
@Injectable()
export class PlatformOperatorGuard implements CanActivate {
  constructor(private readonly cfg: AppConfigService) {}

  canActivate(ctx: ExecutionContext): boolean {
    const req = ctx.switchToHttp().getRequest<{ user?: AuthenticatedUser }>();
    if (!this.cfg.isPlatformOperator(req.user?.email)) {
      throw new NotFoundException('Cannot GET/PATCH this path.');
    }
    return true;
  }
}
