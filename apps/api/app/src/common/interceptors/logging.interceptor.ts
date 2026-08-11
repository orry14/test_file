import { CallHandler, ExecutionContext, Injectable, Logger, NestInterceptor } from '@nestjs/common';
import type { Request, Response } from 'express';
import { Observable, tap } from 'rxjs';
import { v4 as uuid } from 'uuid';

@Injectable()
export class LoggingInterceptor implements NestInterceptor {
  private readonly logger = new Logger('HTTP');

  intercept(ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    const req = ctx.switchToHttp().getRequest<Request & { correlationId?: string }>();
    const res = ctx.switchToHttp().getResponse<Response>();
    const cid = (req.headers['x-correlation-id'] as string) || uuid();
    req.correlationId = cid;
    res.setHeader('X-Correlation-Id', cid);

    const start = Date.now();
    return next.handle().pipe(
      tap({
        next: () => this.log(req, res, start, cid),
        error: () => this.log(req, res, start, cid),
      }),
    );
  }

  private log(req: Request, res: Response, start: number, cid: string): void {
    const ms = Date.now() - start;
    this.logger.log(`${req.method} ${req.originalUrl} ${res.statusCode} ${ms}ms cid=${cid}`);
  }
}
