import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { Logger } from '@nestjs/common';
import { CollabAlertsService } from './collab-alerts.service.js';
import {
  COLLAB_ALERTS,
  recordContextRead,
  recordSeqConflict,
  resetCollabMetrics,
} from './collab-metrics.js';

/**
 * The push half of Collab monitoring.
 *
 * `/health/collab` reports breaches to whoever scrapes it; until someone does,
 * a breached threshold is a number nobody reads. These pin that the timer path
 * actually fires, that it fires on EDGES rather than every tick, and — the one
 * that matters most — that an alert line can never carry project content.
 */
describe('CollabAlertsService', () => {
  let svc: CollabAlertsService;
  let errors: string[];
  let logs: string[];

  beforeEach(() => {
    resetCollabMetrics();
    errors = [];
    logs = [];
    jest.spyOn(Logger.prototype, 'error').mockImplementation((m: unknown) => {
      errors.push(String(m));
    });
    jest.spyOn(Logger.prototype, 'log').mockImplementation((m: unknown) => {
      logs.push(String(m));
    });
    svc = new CollabAlertsService();
  });

  afterEach(() => {
    svc.onModuleDestroy();
    jest.restoreAllMocks();
    resetCollabMetrics();
  });

  const read = (over: Partial<Parameters<typeof recordContextRead>[0]> = {}): void =>
    recordContextRead({
      route: 'project_context',
      actorId: 'member-1',
      projectKey: 'project-1',
      outcome: 'ok',
      durationMs: 5,
      ...over,
    });

  const denials = (n: number): void => {
    for (let i = 0; i < n; i++) read({ outcome: 'denied' });
  };

  it('is quiet when nothing is wrong', () => {
    for (let i = 0; i < 50; i++) read();
    expect(svc.tick().raised).toEqual([]);
    expect(errors).toEqual([]);
  });

  it('holds its fire below the sample floor — a handful of 403s is not a page', () => {
    denials(COLLAB_ALERTS.minSamples - 1);
    expect(svc.tick().raised).toEqual([]);
    expect(errors).toEqual([]);
  });

  it('raises on the denial ratio once there are enough samples', () => {
    denials(COLLAB_ALERTS.minSamples);
    const { raised } = svc.tick();
    expect(raised).toContain('denials:project_context');
    expect(errors.some((e) => e.includes('COLLAB ALERT denials'))).toBe(true);
  });

  it('raises on failures, latency and seq conflicts', () => {
    for (let i = 0; i < COLLAB_ALERTS.minSamples; i++) {
      read({ route: 'project_commits', outcome: 'error', durationMs: 9000 });
    }
    for (let i = 0; i < COLLAB_ALERTS.seqConflicts; i++) recordSeqConflict('m', 'd', i);
    const kinds = svc.tick().raised.map((k) => k.split(':')[0]);
    expect(new Set(kinds)).toEqual(new Set(['failures', 'latency', 'seq-conflicts']));
  });

  it('logs an edge, not a level — a standing breach does not repeat every tick', () => {
    denials(COLLAB_ALERTS.minSamples);
    expect(svc.tick(1_000).raised).toHaveLength(1);
    expect(svc.tick(2_000).raised).toEqual([]);
    expect(svc.tick(60_000).raised).toEqual([]);
    expect(errors).toHaveLength(1);
  });

  it('repeats a still-breached threshold after the re-alert window', () => {
    denials(COLLAB_ALERTS.minSamples);
    svc.tick(0);
    expect(svc.tick(15 * 60_000).raised).toContain('denials:project_context');
    expect(errors).toHaveLength(2);
  });

  it('says so when a breach clears — the line that stops the search', () => {
    denials(COLLAB_ALERTS.minSamples);
    svc.tick(0);
    resetCollabMetrics();
    const { cleared } = svc.tick(1_000);
    expect(cleared).toContain('denials:project_context');
    expect(logs.some((l) => l.includes('COLLAB ALERT CLEARED'))).toBe(true);
  });

  it('can be silenced without a redeploy', () => {
    process.env.ROPETEAM_COLLAB_ALERTS = 'false';
    try {
      denials(COLLAB_ALERTS.minSamples);
      expect(svc.tick().raised).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      delete process.env.ROPETEAM_COLLAB_ALERTS;
    }
  });

  /** The rule every observability surface in this feature answers to. */
  it('never writes project content into an alert line', () => {
    // Everything an alert must not echo, offered to it at once. Note the
    // METRICS log deliberately carries actor/project at warn level for
    // forensics — this asserts about the ALERT lines, which must not.
    for (let i = 0; i < COLLAB_ALERTS.minSamples; i++) {
      read({ outcome: 'denied', projectKey: 'acme-secret-project', actorId: 'member-9911' });
    }
    for (let i = 0; i < COLLAB_ALERTS.seqConflicts; i++) {
      recordSeqConflict('member-9911', 'device-abc', i);
    }
    svc.tick();
    const all = [...errors, ...logs].join('\n');
    expect(all).not.toContain('acme-secret-project');
    expect(all).not.toContain('member-9911');
    expect(all).not.toContain('device-abc');
    expect(all.length).toBeGreaterThan(0);
  });
});
