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
