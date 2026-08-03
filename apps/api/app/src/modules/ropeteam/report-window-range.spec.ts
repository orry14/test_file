import { RopeteamRepository } from './ropeteam.repository.js';
import type { WorkReport } from './ropeteam.types.js';

/**
 * Measured live: the digest read the IST bucket 2026-08-02T18:30Z while two
 * US-timezone machines wrote their week reports to 2026-08-03T04:00Z — those
 * members vanished from every digest and the coverage warning blamed their
 * app. A member's laptop keys the week to ITS local Monday, so week reports
 * match by range; the label is what keeps Monday's "Today" window out.
 */
describe('listReportsForWindow — timezone range', () => {
  const IST = '2026-08-02T18:30:00.000Z';
  const rep = (
    memberId: string,
    windowFrom: string,
    windowLabel: string,
    createdAt = '2026-08-03T10:00:00.000Z',
  ): WorkReport =>
    ({
      id: `${memberId}:${windowFrom}`,
      memberId,
      windowFrom,
      windowTo: '2026-08-09',
      windowLabel,
      headline: 'x',
      items: [],
      createdAt,
    }) as unknown as WorkReport;

  const load = async (rows: WorkReport[]) => {
    const repo = new RopeteamRepository();
    for (const r of rows) await repo.saveReport(r);
    return repo.listReportsForWindow(IST);
  };

  it('includes a week report keyed to a US Monday', async () => {
    const got = await load([
      rep('ist-member', IST, 'This Week'),
      rep('us-member', '2026-08-03T04:00:00.000Z', 'This Week'),
    ]);
    expect(got.map((r) => r.memberId).sort()).toEqual(['ist-member', 'us-member']);
  });

  it("refuses Monday's Today window even though it is in range", async () => {
    const got = await load([rep('m', '2026-08-03T04:00:00.000Z', 'Today')]);
    expect(got).toHaveLength(0);
  });

  it('keeps one report per member, preferring the exact org bucket', async () => {
    const got = await load([
      rep('m', '2026-08-03T04:00:00.000Z', 'This Week', '2026-08-03T12:00:00.000Z'),
      rep('m', IST, 'This Week', '2026-08-03T09:00:00.000Z'),
    ]);
    expect(got).toHaveLength(1);
    expect(got[0].windowFrom).toBe(IST);
  });

  it('ignores adjacent WEEKS — a day either side, not a week', async () => {
    const got = await load([rep('m', '2026-07-26T18:30:00.000Z', 'This Week')]);
    expect(got).toHaveLength(0);
  });
});

describe('Monday collision and old clients', () => {
  const IST = '2026-08-02T18:30:00.000Z';
  const mk = (
    m: string,
    wf: string,
    label: string | undefined,
    days: number,
    created: string,
  ): WorkReport =>
    ({
      id: 'x',
      memberId: m,
      windowFrom: wf,
      windowTo: new Date(Date.parse(wf) + days * 86400e3).toISOString(),
      windowLabel: label,
      headline: 'h',
      items: [],
      createdAt: created,
    }) as unknown as WorkReport;

  it("a Monday 'Today' push does not overwrite the week report", async () => {
    const repo = new RopeteamRepository();
    await repo.saveReport(mk('m', IST, 'This Week', 7, '2026-08-03T08:00:00.000Z'));
    await repo.saveReport(mk('m', IST, 'Today', 1, '2026-08-03T08:05:00.000Z'));
    const got = await repo.listReportsForWindow(IST);
    expect(got).toHaveLength(1);
    expect(got[0].windowLabel).toBe('This Week');
  });

  it('a null-label row from an old build counts as week when it spans one', async () => {
    const repo = new RopeteamRepository();
    await repo.saveReport(
      mk('us', '2026-08-03T04:00:00.000Z', undefined, 7, '2026-08-03T09:00:00.000Z'),
    );
    const got = await repo.listReportsForWindow(IST);
    expect(got.map((r) => r.memberId)).toEqual(['us']);
  });

  it('a null-label MONDAY-keyed row counts even when generated the same day', async () => {
    // windowTo is the generation time, so a week report written on Monday
    // spans under a day — span can never be the discriminator.
    const repo = new RopeteamRepository();
    await repo.saveReport(
      mk('us', '2026-08-03T04:00:00.000Z', undefined, 0.5, '2026-08-03T09:00:00.000Z'),
    );
    const got = await repo.listReportsForWindow(IST);
    expect(got.map((r) => r.memberId)).toEqual(['us']);
  });

  it("a null-label TUESDAY row (the org tz's next Today) stays out", async () => {
    const repo = new RopeteamRepository();
    await repo.saveReport(
      mk('m', '2026-08-03T18:30:00.000Z', undefined, 0.4, '2026-08-04T05:00:00.000Z'),
    );
    const got = await repo.listReportsForWindow(IST);
    expect(got).toHaveLength(0);
  });
});
