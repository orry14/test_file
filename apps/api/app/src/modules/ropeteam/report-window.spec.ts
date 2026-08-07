import { resolveReportWindow, previousReportWindow, EPOCH } from './report-window.js';

const at = (iso: string) => new Date(iso);
// Wednesday 29 July 2026, mid-day UTC — the same frozen instant the service
// specs pin, so the canonical starts quoted here match theirs.
const NOW = at('2026-07-29T12:00:00.000Z');

describe('resolveReportWindow — labels name the kind', () => {
  it('resolves each label to its span in the owning timezone', () => {
    expect(resolveReportWindow({ label: 'Today' }, 'UTC', NOW)).toEqual({
      kind: 'day',
      label: 'Today',
      from: '2026-07-29T00:00:00.000Z',
      to: '2026-07-30T00:00:00.000Z',
      date: '2026-07-29',
    });
    expect(resolveReportWindow({ label: 'This Week' }, 'UTC', NOW)).toMatchObject({
      from: '2026-07-27T00:00:00.000Z',
      to: '2026-08-03T00:00:00.000Z',
      date: '2026-07-27',
    });
    expect(resolveReportWindow({ label: 'This Month' }, 'UTC', NOW)).toMatchObject({
      from: '2026-07-01T00:00:00.000Z',
      to: '2026-08-01T00:00:00.000Z',
    });
    expect(resolveReportWindow({ label: 'Quarter' }, 'UTC', NOW)).toMatchObject({
      from: '2026-07-01T00:00:00.000Z',
      to: '2026-10-01T00:00:00.000Z',
    });
    expect(resolveReportWindow({ label: 'Year' }, 'UTC', NOW)).toMatchObject({
      from: '2026-01-01T00:00:00.000Z',
      to: '2027-01-01T00:00:00.000Z',
    });
    expect(resolveReportWindow({ label: 'All Time' }, 'UTC', NOW)).toMatchObject({
      from: EPOCH,
    });
  });

  it("uses the OWNING zone's midnight, not the caller's", () => {
    expect(resolveReportWindow({ label: 'Today' }, 'Asia/Kolkata', NOW)).toMatchObject({
      from: '2026-07-28T18:30:00.000Z',
      to: '2026-07-29T18:30:00.000Z',
      date: '2026-07-29',
    });
    expect(resolveReportWindow({ label: 'Today' }, 'America/New_York', NOW)).toMatchObject({
      from: '2026-07-29T04:00:00.000Z',
      date: '2026-07-29',
    });
  });

  it("Yesterday is day-kind one date back, stored under the day bucket's label", () => {
    expect(resolveReportWindow({ label: 'Yesterday' }, 'UTC', NOW)).toEqual({
      kind: 'day',
      label: 'Today',
      from: '2026-07-28T00:00:00.000Z',
      to: '2026-07-29T00:00:00.000Z',
      date: '2026-07-28',
    });
  });
});

describe('resolveReportWindow — an explicit date is the clean path', () => {
  it('maps a date to that day in the owning zone', () => {
    expect(resolveReportWindow({ date: '2026-07-27' }, 'Asia/Kolkata', NOW)).toMatchObject({
      kind: 'day',
      from: '2026-07-26T18:30:00.000Z',
      to: '2026-07-27T18:30:00.000Z',
      date: '2026-07-27',
    });
  });

  it('a labeled date resolves the period containing it', () => {
    expect(
      resolveReportWindow({ date: '2026-07-29', label: 'This Week' }, 'UTC', NOW),
    ).toMatchObject({ kind: 'week', from: '2026-07-27T00:00:00.000Z', date: '2026-07-27' });
  });

  it("a date ahead of the member's calendar clamps to their current day", () => {
    // The asker's zone is ahead of the member's: their "today" is a day the
    // member has not started. The freshest honest answer is the member's day.
    expect(resolveReportWindow({ date: '2026-07-30' }, 'UTC', NOW)).toMatchObject({
      date: '2026-07-29',
    });
  });
});

describe("resolveReportWindow — the viewer's from picks WHICH period they meant", () => {
  it('a viewer whose clock still says yesterday gets the finished day', () => {
    // 20:30Z is 02:00 in Kolkata (their July 30 has begun) and 16:30 in New
    // York (still July 29). The New York viewer's Today must be the member's
    // completed July 29, not the two-hour-old July 30.
    const lateNight = at('2026-07-29T20:30:00.000Z');
    expect(
      resolveReportWindow(
        { from: '2026-07-29T04:00:00.000Z', label: 'Today' },
        'Asia/Kolkata',
        lateNight,
      ),
    ).toMatchObject({ from: '2026-07-28T18:30:00.000Z', date: '2026-07-29' });
  });

  it('viewers on the same date get the current period', () => {
    expect(
      resolveReportWindow({ from: '2026-07-29T04:00:00.000Z', label: 'Today' }, 'UTC', NOW),
    ).toMatchObject({ date: '2026-07-29' });
    expect(
      resolveReportWindow({ from: '2026-07-27T04:00:00.000Z', label: 'This Week' }, 'UTC', NOW),
    ).toMatchObject({ from: '2026-07-27T00:00:00.000Z' });
  });
});

describe('resolveReportWindow — legacy and degenerate input', () => {
  it('a bare from snaps to the nearest canonical start', () => {
    expect(resolveReportWindow({ from: '2026-07-29T04:00:00.000Z' }, 'UTC', NOW)).toMatchObject({
      kind: 'day',
      from: '2026-07-29T00:00:00.000Z',
    });
    expect(resolveReportWindow({ from: '2026-07-26T18:30:00.000Z' }, 'UTC', NOW)).toMatchObject({
      kind: 'week',
      from: '2026-07-27T00:00:00.000Z',
    });
  });

  it('nothing to go on, or anything near 1970, is all time', () => {
    expect(resolveReportWindow({}, 'UTC', NOW).from).toBe(EPOCH);
    expect(resolveReportWindow({ from: new Date(0).toISOString() }, 'UTC', NOW).from).toBe(EPOCH);
    expect(resolveReportWindow({ from: 'not-a-date' }, 'UTC', NOW).from).toBe(EPOCH);
  });

  it('an unknown label falls through to the from; an unusable zone to UTC', () => {
    expect(
      resolveReportWindow({ from: '2026-07-29T04:00:00.000Z', label: 'Fortnight' }, 'UTC', NOW),
    ).toMatchObject({ from: '2026-07-29T00:00:00.000Z' });
    expect(resolveReportWindow({ label: 'Today' }, 'Not/AZone', NOW)).toMatchObject({
      from: '2026-07-29T00:00:00.000Z',
    });
  });
});

describe('previousReportWindow — what the fallback read serves', () => {
  it('steps one period back per kind', () => {
    const day = resolveReportWindow({ label: 'Today' }, 'UTC', NOW);
    expect(previousReportWindow(day, 'UTC')).toMatchObject({ date: '2026-07-28' });
    const week = resolveReportWindow({ label: 'This Week' }, 'UTC', NOW);
    expect(previousReportWindow(week, 'UTC')).toMatchObject({
      from: '2026-07-20T00:00:00.000Z',
      to: '2026-07-27T00:00:00.000Z',
    });
    const month = resolveReportWindow({ label: 'This Month' }, 'UTC', NOW);
    expect(previousReportWindow(month, 'UTC')).toMatchObject({
      from: '2026-06-01T00:00:00.000Z',
    });
  });

  it('all time has no previous', () => {
    const all = resolveReportWindow({ label: 'All Time' }, 'UTC', NOW);
    expect(previousReportWindow(all, 'UTC')).toBeNull();
  });
});
