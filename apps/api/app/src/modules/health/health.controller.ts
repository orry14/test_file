import {
  Controller,
  Get,
  HttpStatus,
  Res,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { Response } from 'express';
import { ApiTags } from '@nestjs/swagger';
import {
  HealthCheck,
  HealthCheckService,
  HealthIndicatorResult,
  MemoryHealthIndicator,
} from '@nestjs/terminus';
import { Public } from '../../common/decorators/public.decorator.js';
import { AppConfigService } from '../config/config.service.js';
import { PostgresHealthIndicator } from './postgres.health.js';
import {
  COLLAB_ALERTS,
  collabAlerts,
  collabMetricsSnapshot,
  collabOverlapSnapshot,
} from '../ropeteam/collab-metrics.js';

/**
 * Heap ceiling readiness will tolerate.
 *
 * `start:prod` runs with `--max-old-space-size=512`, so V8 is entitled to grow
 * the old space to 512MB before it is under any real pressure. The previous
 * 256MB threshold therefore failed readiness on a perfectly healthy process
 * that was merely half-way through its allowed budget — the instance got pulled
 * from rotation under normal load, which looks exactly like an outage. 400MB
 * leaves ~112MB of headroom: high enough that a routine working set never trips
 * it, low enough that a genuine leak is reported before V8 starts thrashing GC
 * or the process dies with an allocation failure. Keep this in step with the
 * `--max-old-space-size` flag in package.json — if one moves, so does the other.
 */
const READINESS_HEAP_LIMIT_BYTES = 400 * 1024 * 1024;

@ApiTags('health')
@Controller('health')
export class HealthController {
  constructor(
    private readonly health: HealthCheckService,
    private readonly memory: MemoryHealthIndicator,
    private readonly postgresHealth: PostgresHealthIndicator,
    private readonly cfg: AppConfigService,
  ) {}

  /**
   * Probe whichever database backend is active (see AppConfigService.dbDriver).
   *
   * The `memory` driver has no external dependency to probe, so outside
   * production it reports "up" — that is the intended local-dev state. In
   * production it is a broken deploy: `dbDriver()` only falls back to memory
   * when no DATABASE_URL was found, which means the database env vars are
   * missing. Every signup would then be accepted, stored in a process-local
   * Map, and silently lost on the next restart or redeploy. Reporting "down"
   * makes that visible immediately (terminus turns a resolved `down` into a
   * failing check, so readiness 503s and the instance never takes traffic)
   * instead of after a week of vanished accounts.
   */
  private dbHealth(): Promise<HealthIndicatorResult> {
    if (this.cfg.dbDriver() === 'postgres') return this.postgresHealth.isHealthy('postgres');
    if (this.cfg.env === 'production') {
      return Promise.resolve({
        database: {
          status: 'down',
          driver: 'memory',
          reason:
            'In-memory database selected in production — DATABASE_URL is missing, ' +
            'so all data would be lost on restart.',
        },
      });
    }
    return Promise.resolve({ database: { status: 'up', driver: 'memory' } });
  }

  /**
   * Liveness — "is the process alive?". Deliberately touches NO dependency:
   * a transient database outage should not make the platform kill and restart
   * a process that is perfectly capable of serving once the dependency returns
   * (restarting would only add cold-start latency to an already bad minute).
   * Process-level health only — keep it that way.
   */
  @Public()
  @Get('liveness')
  @HealthCheck()
  liveness() {
    return this.health.check([
      (): Promise<HealthIndicatorResult> => Promise.resolve({ app: { status: 'up' } }),
    ]);
  }

  /**
   * Readiness — "is the process ready to serve traffic?". Includes the active
   * database because every meaningful endpoint hits it; serving while it is
   * down just yields 5xx. Failing readiness drops the pod from rotation until
   * the dependency recovers.
   */
  @Public()
  @Get('readiness')
  @HealthCheck()
  readiness() {
    return this.health.check([
      () => this.memory.checkHeap('memory_heap', READINESS_HEAP_LIMIT_BYTES),
      () => this.dbHealth(),
    ]);
  }

  /**
   * Collab feature health — metrics and breached thresholds.
   *
   * Deliberately its OWN endpoint and NOT part of readiness. Readiness failing
   * pulls the instance from rotation; a degraded Collab feature must never do
   * that, because it would turn "project context is slow" into a full outage of
   * chat, sync and check-ins. An alerting system scrapes this separately.
   *
   * Reuses terminus rather than introducing a second monitoring surface: the
   * response is the same shape every other probe returns, so whatever already
   * watches /api/health can watch this with no new integration.
   *
   * Reports counts, ratios and latency only — never any project content.
   */
  @Public()
  @Get('collab')
  @HealthCheck()
  async collab(@Res({ passthrough: true }) res: Response) {
    // ── WHY THIS IS NOT A BARE `return this.health.check(...)` ───────────────
    // Terminus signals a failing check by THROWING ServiceUnavailableException,
    // and its payload puts the failing indicators in `error` as an OBJECT. The
    // global exception filter only understands a string `message`/`error`, so
    // it fell through to the generic branch: a breached threshold rendered as
    // `{"statusCode":503,"error":"Internal server error"}` with the alerts,
    // thresholds and per-route metrics all discarded. The monitoring endpoint
    // said nothing in the one situation it exists for. Caught live in the beta
    // smoke test, once real denials had actually tripped a threshold.
    //
    // Both consumers are served here: the status code stays 503 so a scraper
    // that only knows "is it 200?" still pages, and the body keeps the detail
    // so whoever looks next can see WHICH threshold broke.
    try {
      return await this.health.check([
        (): Promise<HealthIndicatorResult> => {
          const alerts = collabAlerts();
          const metrics = collabMetricsSnapshot();
          return Promise.resolve({
            collab: {
              status: alerts.length ? 'down' : 'up',
              ...(alerts.length ? { alerts: alerts.map((a) => `${a.kind}: ${a.detail}`) } : {}),
              // The bounds this status was judged against, so a scraper does
              // not have to hard-code them and drift from the server.
              thresholds: COLLAB_ALERTS,
              // Phase D — the session-patches evidence. Counts only: every
              // member, project and path that produced them was hashed away
              // with a per-process salt before anything was counted.
              overlap: collabOverlapSnapshot(),
              routes: metrics,
            },
          });
        },
      ]);
    } catch (e) {
      res.status(HttpStatus.SERVICE_UNAVAILABLE);
      const payload = e instanceof ServiceUnavailableException ? e.getResponse() : null;
      return payload ?? { status: 'error', collab: { status: 'down' } };
    }
  }

  /** Default probe — same as readiness. */
  @Public()
  @Get()
  @HealthCheck()
  root() {
    return this.health.check([
      () => this.memory.checkHeap('memory_heap', READINESS_HEAP_LIMIT_BYTES),
      () => this.dbHealth(),
    ]);
  }
}
