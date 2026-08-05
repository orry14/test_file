import { Controller, Get, Req, Res, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { Public } from '../../common/decorators/public.decorator.js';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { ChatStreamGuard } from './chat-stream.guard.js';
import type { AuthenticatedUser } from '../../common/types/auth.types.js';
import { ChatStreamRegistry } from './chat-stream.registry.js';

/**
 * The live chat stream.
 *
 * SSE rather than WebSocket: everything here is server→client (a send is an
 * ordinary POST), SSE reconnects on its own, and it rides plain HTTP through
 * whatever proxy sits in front — no upgrade handshake to negotiate.
 *
 * AUTH: an ordinary guarded route. The browser's EventSource cannot send an
 * Authorization header, so the clients use a fetch-based reader instead and
 * pass the bearer normally. That is a deliberate trade: the alternative,
 * a token in the query string, would land verbatim in the request log
 * (LoggingInterceptor records the URL), and a credential in a log is a
 * credential leaked.
 *
 * THE STREAM IS AN ACCELERATOR, NOT A SOURCE OF TRUTH. `GET /chat/thread/:key`
 * with its composite cursor stays canonical, and the clients gap-fill through
 * it on every (re)connect. A frame lost to a deploy, a proxy, or a dropped
 * socket is therefore invisible — which is why there is no replay buffer, no
 * per-connection outbox, and no delivery bookkeeping anywhere in this module.
 */
@ApiTags('chat')
@ApiBearerAuth()
@Controller('chat')
export class ChatStreamController {
  constructor(private readonly registry: ChatStreamRegistry) {}

  // @Public + its own guard, not the global one: the desktop's credential is a
  // stream ticket rather than an org JWT, and ChatStreamGuard verifies both.
  // No @Sse() — that decorator expects an Observable return; this writes frames
  // to the raw response so the registry can push at any time.
  @Get('stream')
  @Public()
  @UseGuards(ChatStreamGuard)
  stream(@CurrentUser() user: AuthenticatedUser, @Req() req: Request, @Res() res: Response): void {
    res.set({
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      // Nginx and friends buffer by default, which holds every frame until the
      // buffer fills — the stream would "work" and still feel like polling.
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders?.();

    const remove = this.registry.add({
      userId: user.id,
      orgId: user.orgId as string,
      role: user.role,
      emit: (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`),
      close: () => res.end(),
    });
    res.write(': open\n\n');

    req.on('close', () => {
      remove();
      try {
        res.end();
      } catch {
        /* already closed */
      }
    });
  }
}
