import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import type { RopeSyncContext } from './device-signature.guard.js';

/** Resolves to the `RopeSyncContext` attached by `DeviceSignatureGuard`. */
export const RopeSync = createParamDecorator(
  (_: unknown, ctx: ExecutionContext): RopeSyncContext => {
    const req = ctx.switchToHttp().getRequest<{ ropeSync: RopeSyncContext }>();
    return req.ropeSync;
  },
);
