import { Controller, Get } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  HealthCheck,
  HealthCheckService,
  HealthIndicatorResult,
  MemoryHealthIndicator,
} from '@nestjs/terminus';
import { Public } from '../../common/decorators/public.decorator.js';
import { AppConfigService } from '../config/config.service.js';
import { CosmosHealthIndicator } from './cosmos.health.js';
import { PostgresHealthIndicator } from './postgres.health.js';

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
    private readonly cosmosHealth: CosmosHealthIndicator,
    private readonly postgresHealth: PostgresHealthIndicator,
    private readonly cfg: AppConfigService,
  ) {}

  /**
   * Probe whichever database backend is active (see AppConfigService.dbDriver).
   *
   * The `memory` driver has no external dependency to probe, so outside
   * production it reports "up" — that is the intended local-dev state. In
   * production it is a broken deploy: `dbDriver()` only falls back to memory
   * when no DATABASE_URL and no Cosmos config were found, which means the
   * database env vars are missing. Every signup would then be accepted, stored
   * in a process-local Map, and silently lost on the next restart or redeploy.
   * Reporting "down" makes that visible immediately (terminus turns a resolved
   * `down` into a failing check, so readiness 503s and the instance never
   * takes traffic) instead of after a week of vanished accounts.
   */
  private dbHealth(): Promise<HealthIndicatorResult> {
    const driver = this.cfg.dbDriver();
    if (driver === 'postgres') return this.postgresHealth.isHealthy('postgres');
    if (driver === 'cosmos') return this.cosmosHealth.isHealthy('cosmos');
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
