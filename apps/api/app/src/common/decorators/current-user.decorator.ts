import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import type { AuthenticatedUser } from '../types/auth.types.js';

/**
 * Resolves to the authenticated user attached by JwtAuthGuard.
 * Optionally pass a field name to pluck a single property.
 */
export const CurrentUser = createParamDecorator(
  (field: keyof AuthenticatedUser | undefined, ctx: ExecutionContext) => {
    const req = ctx.switchToHttp().getRequest<{ user?: AuthenticatedUser }>();
    if (!req.user) return undefined;
    return field ? req.user[field] : req.user;
  },
);
