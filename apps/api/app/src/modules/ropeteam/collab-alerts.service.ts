import { Injectable, Logger } from '@nestjs/common';
import { COLLAB_ALERTS, collabAlerts, type CollabAlert } from './collab-metrics.js';

/**
 * Makes the Collab thresholds actually fire.
 *
 * `/health/collab` already reports every breach, but a pull-only surface only
 * says anything when something pulls it — and until an operator points a
 * scraper at that URL, a breached threshold is a value nobody reads. This is
 * the push half: the same `collabAlerts()` evaluated on a timer and written to
 * the process log, which is the alerting sink this deployment already has.
 *
 * Deliberately NOT a new monitoring system. There is no Prometheus, Sentry or
 * OTel in this app — the existing surfaces are terminus health checks and the
 * Nest logger, and this uses both rather than adding a third. When a scraper
 * does arrive, `/health/collab` is still the richer endpoint; this keeps
 * working alongside it with nothing to turn off.
 *
 * ── WHY EDGES, NOT LEVELS ──────────────────────────────────────────────────
 * Logging every breached threshold every tick turns one real problem into a
 * thousand lines and trains people to filter the prefix out. So a breach is
 * logged when it STARTS, again every `RE_ALERT_MS` while it persists (so a
 * sustained problem cannot scroll away unnoticed), and once more when it
 * CLEARS — which is the line that tells an operator to stop looking.
 *
 * Content safety: an alert carries a kind, a route name and counts. Never a
 * project key, a member id, a path or any project text. Asserted by test.
 */

/** Cheap: `collabAlerts()` is arithmetic over an in-process reservoir, no I/O. */
const TICK_MS = 60_000;
/** How often a STILL-breached threshold repeats itself. */
const RE_ALERT_MS = 15 * 60_000;

@Injectable()
export class CollabAlertsService {
  private readonly logger = new Logger('CollabAlerts');
  private timer: NodeJS.Timeout | null = null;
  /** `kind:route` → when it was last logged. Present means currently firing. */
  private firing = new Map<string, number>();

  constructor() {
    this.timer = setInterval(() => this.tick(), TICK_MS);
    // Never hold the process open — same as every other timer in this module.
    this.timer.unref();
  }

  /** `ROPETEAM_COLLAB_ALERTS=false` silences it without a redeploy. */
  isEnabled(): boolean {
    return (process.env.ROPETEAM_COLLAB_ALERTS ?? '').trim() !== 'false';
  }

  private static key(a: CollabAlert): string {
    return a.route ? `${a.kind}:${a.route}` : a.kind;
  }

  /**
   * Evaluate once. Returns what it logged, so a test can assert on edges
   * rather than on a timer having fired.
   */
  tick(now: number = Date.now()): { raised: string[]; cleared: string[] } {
    const raised: string[] = [];
    const cleared: string[] = [];
    if (!this.isEnabled()) return { raised, cleared };

    const current = collabAlerts();
    const seen = new Set<string>();

    for (const alert of current) {
      const key = CollabAlertsService.key(alert);
      seen.add(key);
      const last = this.firing.get(key);
      if (last !== undefined && now - last < RE_ALERT_MS) continue;
      this.firing.set(key, now);
      raised.push(key);
      // ERROR because every one of these thresholds means the feature is
      // failing its users or its own invariants — a seq conflict in particular
      // means the desktop send queue is broken, which breaks sync, not Collab.
      this.logger.error(
        `COLLAB ALERT ${alert.kind}${alert.route ? ` [${alert.route}]` : ''} — ${alert.detail}`,
      );
    }

    for (const key of [...this.firing.keys()]) {
      if (seen.has(key)) continue;
      this.firing.delete(key);
      cleared.push(key);
      this.logger.log(`COLLAB ALERT CLEARED ${key}`);
    }

    return { raised, cleared };
  }

  /** The thresholds in force, for the operator-facing surface. */
  thresholds(): typeof COLLAB_ALERTS {
    return COLLAB_ALERTS;
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
