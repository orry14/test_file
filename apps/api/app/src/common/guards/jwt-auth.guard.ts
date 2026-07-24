import {
  CanActivate,
  ExecutionContext,
  Injectable,
  Logger,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import type { Request } from 'express';
import { UsersService } from '../../modules/users/users.service.js';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator.js';
import type { AuthenticatedUser, JwtPayload } from '../types/auth.types.js';

@Injectable()
export class JwtAuthGuard implements CanActivate {
  private readonly logger = new Logger(JwtAuthGuard.name);

  constructor(
    private readonly reflector: Reflector,
    private readonly jwt: JwtService,
    // Optional so narrow test modules can wire the guard without the whole
    // users graph. In the real app CommonModule imports UsersModule, so this is
    // always present and deactivation enforcement is always on. When absent (a
    // unit test that doesn't exercise deactivation), the check is skipped.
    @Optional() private readonly users?: UsersService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      ctx.getHandler(),
      ctx.getClass(),
    ]);
    if (isPublic) return true;

    const req = ctx.switchToHttp().getRequest<Request & { user?: AuthenticatedUser }>();
    const token = this.extractToken(req);
    if (!token) throw new UnauthorizedException('Missing bearer token');

    let payload: JwtPayload;
    try {
      payload = await this.jwt.verifyAsync<JwtPayload>(token);
    } catch (err) {
      this.logger.debug(`Token verification failed: ${(err as Error).message}`);
      throw new UnauthorizedException('Invalid or expired token');
    }

    // Deactivation enforcement: a valid signature alone isn't enough — an admin
    // may have deactivated this user since the token was issued. Reject those so
    // a still-valid JWT can't keep a removed teammate in.
    //
    // Only block when the row EXISTS and is deactivated. A *missing* row is the
    // external-cleanup case the self-heal path handles (see
    // UsersService.findOrRecreateForJwt) — let it through so /api/me can recreate
    // the row and the session survives, exactly as before.
    if (this.users) {
      const user = await this.users.findByIdOrNull(payload.sub);
      if (user?.status === 'deactivated') {
        this.logger.debug(`Rejecting deactivated user ${payload.sub}`);
        throw new UnauthorizedException('Your account has been deactivated. Contact an admin.');
      }
    }

    req.user = { id: payload.sub, email: payload.email };
    return true;
  }

  private extractToken(req: Request): string | null {
    const header = req.headers.authorization;
    if (header && header.toLowerCase().startsWith('bearer ')) {
      return header.slice(7).trim();
    }
    return null;
  }
}
