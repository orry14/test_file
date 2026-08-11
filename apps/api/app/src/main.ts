// MUST be first — strips empty env vars before AppModule's ConfigModule.forRoot()
// runs at import-evaluation time. See the file comment for the full story.
import './bootstrap/strip-empty-env.js';

import 'reflect-metadata';
import { Logger, ValidationPipe, VERSION_NEUTRAL, VersioningType } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import type { NestExpressApplication } from '@nestjs/platform-express';
import helmet from 'helmet';
import { AppModule } from './app.module.js';
import { HttpExceptionFilter } from './common/filters/http-exception.filter.js';
import { AppConfigService } from './modules/config/config.service.js';
import { DEFAULT_CORS_HEADERS, DEFAULT_CORS_METHODS } from './common/constants/cors.constants.js';

/**
 * Last-resort process guards. Node's default for both of these is to print a
 * bare stack to stderr and (for unhandled rejections since Node 15) exit — the
 * trace lands outside the Nest logger, so on Railway it is missing the context
 * prefix and timestamp every other line has, which makes it easy to miss when
 * scanning deploy logs for the reason a container died. Routing through the
 * Nest Logger costs nothing and buys a consistent, greppable crash record.
 *
 * We still exit non-zero rather than soldiering on: after an uncaught throw the
 * process holds indeterminate state (a half-run request handler, a client
 * checked out of the pg pool and never released), and Railway restarting a
 * clean container is strictly safer than serving from a poisoned one.
 */
function installProcessGuards(logger: Logger): void {
  process.on('unhandledRejection', (reason) => {
    const err = reason instanceof Error ? reason : new Error(String(reason));
    logger.error(`Unhandled promise rejection: ${err.message}`, err.stack);
    process.exit(1);
  });
  process.on('uncaughtException', (err) => {
    logger.error(`Uncaught exception: ${err.message}`, err.stack);
    process.exit(1);
  });
}

async function bootstrap(): Promise<void> {
  const logger = new Logger('Bootstrap');
  installProcessGuards(logger);

  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    logger: ['error', 'warn', 'log', 'debug', 'verbose'],
    // Long-lived connections (the chat stream) never end on their own, so
    // without this `httpServer.close()` waits for them forever and the platform
    // SIGKILLs the process instead. That kills every stream mid-frame with no
    // goodbye, and the whole fleet reconnects in the same instant — a herd that
    // exhausts the Postgres pool for EVERY request, not just the streams.
    forceCloseConnections: true,
    // Keep the raw request body so signed webhooks (the Resend/Svix endpoint)
    // can verify signatures over the exact bytes received.
    rawBody: true,
  });

  const cfg = app.get(AppConfigService);

  // Railway (like every managed edge) terminates TLS and proxies to us, so the
  // socket address is always the proxy's — without this, Express reports one
  // client IP for the entire internet and ThrottlerGuard buckets every visitor
  // together. The first person to hit /api/auth/otp would then burn the shared
  // 10/min budget and lock everyone else out of signup: a self-inflicted DoS.
  // `1` (not `true`) means "trust exactly one hop" — the platform's own proxy —
  // so a forged X-Forwarded-For from a client can't spoof its way to a fresh
  // rate-limit bucket. Set before listen so it applies to the first request.
  app.set('trust proxy', 1);

  // carry an inline base64 avatar data URL; a 256px square stays well under
  // this, but we leave headroom rather than risk a surprise 413.
  app.useBodyParser('json', { limit: '2mb' });
  app.setGlobalPrefix('api', { exclude: ['/', 'health', 'health/{*splat}'] });
  app.enableVersioning({
    type: VersioningType.URI,
    defaultVersion: [VERSION_NEUTRAL, '1'],
    prefix: 'v',
  });

  app.use(helmet());

  // `origin: true` reflects whatever Origin the caller sent, which combined with
  // `credentials: true` means any website can make authenticated calls with the
  // user's session — fine on a laptop where the only caller is localhost:5173,
  // catastrophic in production. An empty SERVER_CORS_ORIGINS in prod is almost
  // always a forgotten env var, so fail the deploy loudly here instead of
  // shipping a wide-open API that looks healthy. (The config schema guards this
  // too; this check costs one comparison and survives schema refactors.)
  if (cfg.env === 'production' && cfg.corsOrigins.length === 0) {
    throw new Error(
      'SERVER_CORS_ORIGINS is empty in production. Refusing to boot with a ' +
        'reflect-any-origin CORS policy — set it to the comma-separated list of ' +
        'web origins allowed to call this API (e.g. https://app.ropeteam.ai).',
    );
  }

  app.enableCors({
    origin: cfg.corsOrigins.length > 0 ? cfg.corsOrigins : true,
    methods: DEFAULT_CORS_METHODS,
    allowedHeaders: DEFAULT_CORS_HEADERS,
    credentials: true,
  });

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: true,
      transformOptions: { enableImplicitConversion: true },
    }),
  );
  app.useGlobalFilters(new HttpExceptionFilter());

  // Swagger publishes the full route surface, every DTO shape, and the auth
  // scheme — a free reconnaissance map for anyone probing the public hostname.
  // Off in production unless someone deliberately opts in (ENABLE_SWAGGER=true,
  // e.g. to debug a prod-only contract mismatch), on everywhere else because
  // that is where it earns its keep.
  const swaggerEnabled = cfg.env !== 'production' || process.env.ENABLE_SWAGGER === 'true';
  if (swaggerEnabled) {
    const swaggerConfig = new DocumentBuilder()
      .setTitle('Ropeteam API')
      .setDescription('Ropeteam — AI team-management OS. Email + OTP authenticated backend.')
      .setVersion('0.1.0')
      .addBearerAuth()
      .build();
    const document = SwaggerModule.createDocument(app, swaggerConfig);
    SwaggerModule.setup('api/docs', app, document);
  }

  app.enableShutdownHooks();

  const port = cfg.port;
  await app.listen(port, '0.0.0.0');
  logger.log(
    `ropeteam-api listening on :${port} ` +
      `(env=${cfg.env}, dataMode=${cfg.dataMode}, db=${describeDataStore(cfg)})`,
  );
  if (swaggerEnabled) logger.log(`Swagger UI → http://localhost:${port}/api/docs`);
}

/**
 * One-line description of the store we will actually read and write.
 *
 * An operator looks here first to confirm a deploy is pointed at the right
 * data, so this reports the driver the repositories are bound to (see
 * AppConfigService.dbDriver) and that driver's own target — never a target the
 * process isn't actually using.
 */
function describeDataStore(cfg: AppConfigService): string {
  if (cfg.dbDriver() === 'postgres') return `postgres table="${cfg.dataTable}"`;
  return 'memory (NOT PERSISTENT — data is lost on restart)';
}

bootstrap().catch((err: unknown) => {
  // Same reasoning as installProcessGuards: a boot failure is the log line an
  // operator reads first, so it goes through the Nest Logger like everything
  // else rather than landing as an unformatted stack on stderr.
  const error = err instanceof Error ? err : new Error(String(err));
  new Logger('Bootstrap').error(`Fatal bootstrap error: ${error.message}`, error.stack);
  process.exit(1);
});
