import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { timingSafeEqual } from 'node:crypto';
import type { Request } from 'express';
import { AppConfigService } from '../config/config.service.js';

/**
 * Guards the explicit-flow tool webhooks (`/ropeteam/tools/*`) that the
 * Napster Omniagent platform calls mid-conversation. Those calls carry the
 * static header configured on the tool at creation time
 * (`headers: { "x-rope-tool-key": … }` in POST /public/functions), so the
 * guard is a constant-time comparison against ROPETEAM_TOOL_KEY.
 *
 * Closed by default: no env key configured → every request rejected.
 */
@Injectable()
export class ToolKeyGuard implements CanActivate {
  constructor(private readonly cfg: AppConfigService) {}

  canActivate(context: ExecutionContext): boolean {
    const expected = (process.env.ROPETEAM_TOOL_KEY ?? '').trim() || this.cfg.ropeteam.toolKey;
    if (!expected) throw new UnauthorizedException('Tool webhooks are not enabled on this server');

    const req = context.switchToHttp().getRequest<Request>();
    const got = String(req.headers['x-rope-tool-key'] ?? '');
    const a = Buffer.from(got);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      throw new UnauthorizedException('Bad tool key');
    }
    return true;
  }
}
