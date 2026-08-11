import { describe, expect, it, jest } from '@jest/globals';
import { ReportSweepService } from './report-sweep.service.js';
import { RopeteamRepository } from './ropeteam.repository.js';
import { resolveReportWindow } from './report-window.js';
import type { OrgsRepository } from '../orgs/orgs.repository.js';
import type { ReportLlmClient } from './report-llm.client.js';
import type { ReportService, ReportWindow } from './report.service.js';
import type { DevSnapshot, WorkReport } from './ropeteam.types.js';

const snapshot = (id: string, lastActivity: string): DevSnapshot =>
  ({
    id,
    name: id,
    role: 'member',
    initials: id.slice(0, 2).toUpperCase(),
    status: 'active',
    lastActivity,
    windows: {} as DevSnapshot['windows'],
    live: null,
    trail: [],
    lastShot: null,
    sessions: [],
    checkins: [],
    signals: {},
  }) as DevSnapshot;

const report = (
  memberId: string,
  windowFrom: string,
  windowLabel: string,
  createdAt: string,
): WorkReport =>
  ({
    id: `${memberId}:${windowFrom}`,
    memberId,
    windowFrom,
    windowTo: createdAt,
    windowLabel,
    headline: 'h',
    items: [],
    createdAt,
  }) as unknown as WorkReport;

type Refresh = (memberId: string, window: ReportWindow) => Promise<boolean>;

const build = (repo: RopeteamRepository, refresh: Refresh, configured = true) => {
  const svc = new ReportSweepService(
    { listAll: async () => [{ id: 'o1', timezone: 'UTC' }] } as unknown as OrgsRepository,
    repo,
    { refreshReportForSweep: refresh } as unknown as ReportService,
    { isConfigured: () => configured } as unknown as ReportLlmClient,
  );
  // The interval is the deployment's concern; specs drive tick() directly.
  clearInterval((svc as unknown as { timer: NodeJS.Timeout }).timer);
  return svc;
};

const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000).toISOString();
const TODAY = () => resolveReportWindow({ label: 'Today' }, 'UTC').from;
const WEEK = () => resolveReportWindow({ label: 'This Week' }, 'UTC').from;

describe('ReportSweepService — reports exist before anyone clicks', () => {
  it('refreshes both manager windows for a recently active member', async () => {
    const repo = new RopeteamRepository();
    await repo.saveSnapshot(snapshot('abhi', minutesAgo(20)));
    const refresh = jest.fn<Refresh>(async () => true);
    const got = await build(repo, refresh).tick();
    expect(got.generated).toBe(2);
    expect(refresh.mock.calls.map(([id, w]) => [id, w.label, w.from])).toEqual([
      ['abhi', 'Today', TODAY()],
      ['abhi', 'This Week', WEEK()],
    ]);
  });

  it('leaves idle members alone — their reports are settled', async () => {
    const repo = new RopeteamRepository();
    await repo.saveSnapshot(snapshot('abhi', minutesAgo(27 * 60)));
    const refresh = jest.fn<Refresh>(async () => true);
    await build(repo, refresh).tick();
    expect(refresh).not.toHaveBeenCalled();
  });

  it("gives the member's own device the first claim on a fresh pause", async () => {
    const repo = new RopeteamRepository();
    // Idle five minutes: their device is generating this report right now,
    // on their subscription. The server paying for it too is the bug.
    await repo.saveSnapshot(snapshot('abhi', minutesAgo(5)));
    const refresh = jest.fn<Refresh>(async () => true);
    await build(repo, refresh).tick();
    expect(refresh).not.toHaveBeenCalled();
  });

  it('respects the age floor on a bucket that already has a report', async () => {
    const repo = new RopeteamRepository();
    await repo.saveSnapshot(snapshot('abhi', minutesAgo(16)));
    // Both buckets are stale (worked after they were written), but Today is
    // under the half-hour floor — only the week is worth a run.
    await repo.saveReport(report('abhi', TODAY(), 'Today', minutesAgo(20)));
    await repo.saveReport(report('abhi', WEEK(), 'This Week', minutesAgo(45)));
    const refresh = jest.fn<Refresh>(async () => true);
    const got = await build(repo, refresh).tick();
    expect(refresh.mock.calls.map(([, w]) => w.label)).toEqual(['This Week']);
    expect(got).toEqual({ generated: 1, skipped: 1 });
  });

  it('skips a stale-looking bucket when nothing happened since it was written', async () => {
    const repo = new RopeteamRepository();
    await repo.saveSnapshot(snapshot('abhi', minutesAgo(120)));
    await repo.saveReport(report('abhi', TODAY(), 'Today', minutesAgo(60)));
    await repo.saveReport(report('abhi', WEEK(), 'This Week', minutesAgo(60)));
    const refresh = jest.fn<Refresh>(async () => true);
    const got = await build(repo, refresh).tick();
    expect(refresh).not.toHaveBeenCalled();
    expect(got.skipped).toBe(2);
  });

  it('does nothing without a server key — devices own generation there', async () => {
    const repo = new RopeteamRepository();
    await repo.saveSnapshot(snapshot('abhi', minutesAgo(20)));
    const refresh = jest.fn<Refresh>(async () => true);
    const got = await build(repo, refresh, false).tick();
    expect(refresh).not.toHaveBeenCalled();
    expect(got).toEqual({ generated: 0, skipped: 0 });
  });

  it('can be turned off by env without removing the key', async () => {
    const repo = new RopeteamRepository();
    await repo.saveSnapshot(snapshot('abhi', minutesAgo(20)));
    const refresh = jest.fn<Refresh>(async () => true);
    process.env.ROPETEAM_REPORT_SWEEP = 'false';
    try {
      const got = await build(repo, refresh).tick();
      expect(refresh).not.toHaveBeenCalled();
      expect(got).toEqual({ generated: 0, skipped: 0 });
    } finally {
      delete process.env.ROPETEAM_REPORT_SWEEP;
    }
  });
});
