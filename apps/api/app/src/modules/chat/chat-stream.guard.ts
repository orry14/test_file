import {
  CanActivate,
  ExecutionContext,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import type { Request } from 'express';
import type { OrgRole } from '../orgs/orgs.types.js';

/** How long a desktop stream ticket is good for. Long enough to open a socket. */
export const STREAM_TICKET_TTL_SECONDS = 60;
/** The token type a stream ticket carries. Accepted HERE and nowhere else. */
export const STREAM_TOKEN_TYPE = 'stm';

interface StreamTicketPayload {
  typ?: string;
  sub?: string;
  org?: string;
  role?: OrgRole;
}

/**
 * Authenticates the chat stream for BOTH clients, which hold different kinds of
 * credential:
 *
 *  - the web app has an org JWT and can set an Authorization header, because it
 *    reads the stream with fetch rather than EventSource (EventSource cannot
 *    send headers at all);
 *  - the desktop has NO JWT. It proves identity by signing envelopes with its
 *    device key, which works for a POST body and not for a long-lived GET. So it
 *    exchanges one signed POST for a short-lived ticket and sends THAT.
 *
 * The ticket rides in the Authorization header, never the query string: the
 * logging interceptor records request URLs, so `?ticket=…` would write a live
 * credential into the logs.
 *
 * This guard verifies the token ITSELF rather than delegating to JwtAuthGuard.
 * The stream route is @Public() so the global guard steps aside, and JwtAuthGuard
 * returns true immediately on public routes — delegating to it would therefore
 * authenticate nobody while looking like it had.
 *
 * A ticket is deliberately useless anywhere else: JwtAuthGuard's type check is
 * total and rejects any `typ` it does not know, so `typ: 'stm'` opens a stream
 * and cannot act as a general credential.
 */
@Injectable()
export class ChatStreamGuard implements CanActivate {
  private readonly logger = new Logger(ChatStreamGuard.name);

  constructor(private readonly jwt: JwtService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<Request>();
    const header = req.headers.authorization ?? '';
    const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
    if (!token) throw new UnauthorizedException('Sign in to open the stream.');

    let payload: StreamTicketPayload;
    try {
      payload = await this.jwt.verifyAsync<StreamTicketPayload>(token);
    } catch {
      throw new UnauthorizedException('That sign-in has expired.');
    }

    // Both kinds must name a tenant: fan-out gates on it, and a stream with no
    // org would be a subscriber that matches nothing or — worse — everything.
    const orgId = payload.org;
    const userId = payload.sub;
    if (!orgId || !userId) throw new UnauthorizedException('That sign-in is not valid here.');
    if (payload.typ !== 'org' && payload.typ !== STREAM_TOKEN_TYPE) {
      this.logger.debug(`Refusing stream for typ="${String(payload.typ)}"`);
      throw new UnauthorizedException('That sign-in is not valid here.');
    }

    (req as Request & { user: unknown }).user = {
      id: userId,
      orgId,
      role: payload.role,
    };
    return true;
  }
}
