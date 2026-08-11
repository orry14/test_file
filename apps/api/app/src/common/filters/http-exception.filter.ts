import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import type { Request, Response } from 'express';

interface ErrorBody {
  success: false;
  statusCode: number;
  error: string;
  details?: unknown;
  correlationId?: string;
}

/**
 * Global error filter.
 *
 *   - **4xx (HttpException)**: the framework's message is safe to surface, so we
 *     pass it through (Nest's ValidationPipe, ForbiddenException, etc. all
 *     produce user-facing copy).
 *   - **5xx / non-HttpException**: the raw message often leaks third-party
 *     internals — the retired Cosmos driver was caught returning "Owner
 *     resource does not exist" + an ActivityId straight to clients. Those go in
 *     the server logs (keyed by
 *     correlationId) and the client sees a generic "Internal server error"
 *     plus the correlationId for support to look up.
 */
@Catch()
export class HttpExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(HttpExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const res = ctx.getResponse<Response>();
    const req = ctx.getRequest<Request & { correlationId?: string; user?: { id?: string } }>();

    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    let message = 'Internal server error';
    let details: unknown;

    if (exception instanceof HttpException) {
      status = exception.getStatus();
      const response = exception.getResponse();
      if (typeof response === 'string') {
        message = response;
      } else if (response && typeof response === 'object') {
        const r = response as { message?: unknown; error?: unknown };
        if (typeof r.message === 'string') message = r.message;
        else if (Array.isArray(r.message)) {
          message = (r.error as string) ?? 'Validation failed';
          details = r.message;
        } else if (typeof r.error === 'string') {
          message = r.error;
        }
      }
    }

    // 5xx — always log full internal detail server-side. For explicit
    // HttpException-derived errors (e.g. `ServiceUnavailableException` thrown
    // with a sanitized "Slack OAuth is not configured" message) the message is
    // already safe to surface — keep it. For everything else (raw Node errors,
    // third-party crashes) override with a generic message to avoid leaking
    // stack traces or vendor strings into the client.
    if (status >= 500) {
      const internalMessage = exception instanceof Error ? exception.message : String(exception);
      this.logger.error(
        `${req.method} ${req.url} → ${status} userId=${req.user?.id ?? 'anon'} ` +
          `cid=${req.correlationId ?? '-'} :: ${internalMessage}`,
        exception instanceof Error ? exception.stack : undefined,
      );
      if (!(exception instanceof HttpException)) {
        message = 'Internal server error';
        details = undefined;
      }
    }

    const body: ErrorBody = {
      success: false,
      statusCode: status,
      error: message,
      ...(details !== undefined ? { details } : {}),
      ...(req.correlationId ? { correlationId: req.correlationId } : {}),
    };
    res.status(status).json(body);
  }
}
