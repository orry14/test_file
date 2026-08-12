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

/**
 * The single-member read used to be an exact point lookup, so an IST member's
 * report (keyed 18:30Z) answered an IST manager and told a US manager (asking
 * 04:00Z) "no report yet" — same rule as the digest read now, same file.
 */
describe('getReport — week asks match by range', () => {
  const IST = '2026-08-02T18:30:00.000Z';
  const US = '2026-08-03T04:00:00.000Z';
  const rep = (
    memberId: string,
    windowFrom: string,
    windowLabel: string | undefined,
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

  it("finds another machine's Monday when the exact bucket misses", async () => {
    const repo = new RopeteamRepository();
    await repo.saveReport(rep('m', IST, 'This Week'));
    const got = await repo.getReport('m', US, 'This Week');
    expect(got?.windowFrom).toBe(IST);
  });

  it('prefers the exact bucket when both exist', async () => {
    const repo = new RopeteamRepository();
    await repo.saveReport(rep('m', IST, 'This Week', '2026-08-03T12:00:00.000Z'));
    await repo.saveReport(rep('m', US, 'This Week', '2026-08-03T09:00:00.000Z'));
    const got = await repo.getReport('m', US, 'This Week');
    expect(got?.windowFrom).toBe(US);
  });

  it("never returns a Monday 'Today' row for a week ask", async () => {
    const repo = new RopeteamRepository();
    await repo.saveReport(rep('m', US, 'Today'));
    expect(await repo.getReport('m', IST, 'This Week')).toBeNull();
  });

  it("never returns a same-bucket 'Today' row either — Mondays share a windowFrom", async () => {
    const repo = new RopeteamRepository();
    await repo.saveReport(rep('m', US, 'Today'));
    expect(await repo.getReport('m', US, 'This Week')).toBeNull();
  });

  it('a same-bucket Today row never outranks a real week report nearby', async () => {
    const repo = new RopeteamRepository();
    await repo.saveReport(rep('m', US, 'Today', '2026-08-03T12:00:00.000Z'));
    await repo.saveReport(rep('m', IST, 'This Week', '2026-08-03T09:00:00.000Z'));
    const got = await repo.getReport('m', US, 'This Week');
    expect(got?.windowFrom).toBe(IST);
    expect(got?.windowLabel).toBe('This Week');
  });

  it('refuses the adjacent week', async () => {
    const repo = new RopeteamRepository();
    await repo.saveReport(rep('m', '2026-07-26T18:30:00.000Z', 'This Week'));
    expect(await repo.getReport('m', US, 'This Week')).toBeNull();
  });

  it('counts a null-label row from an old build', async () => {
    const repo = new RopeteamRepository();
    await repo.saveReport(rep('m', US, undefined));
    const got = await repo.getReport('m', IST, 'This Week');
    expect(got?.windowFrom).toBe(US);
  });

  it("keeps a null-label TUESDAY row (the org tz's next Today) out", async () => {
    const repo = new RopeteamRepository();
    await repo.saveReport(rep('m', '2026-08-03T18:30:00.000Z', undefined));
    expect(await repo.getReport('m', IST, 'This Week')).toBeNull();
  });

  it('never crosses members', async () => {
    const repo = new RopeteamRepository();
    await repo.saveReport(rep('other', IST, 'This Week'));
    expect(await repo.getReport('m', US, 'This Week')).toBeNull();
  });

  it('a Today ask stays an exact read', async () => {
    const repo = new RopeteamRepository();
    await repo.saveReport(rep('m', IST, 'Today'));
    expect(await repo.getReport('m', US, 'Today')).toBeNull();
  });
});
