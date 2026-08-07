import { resolveReportWindow, EPOCH } from './report-window.js';

const at = (iso: string) => new Date(iso);
// Wednesday 29 July 2026, mid-day UTC — the same frozen instant the service
// specs pin, so the canonical starts quoted here match theirs.
const NOW = at('2026-07-29T12:00:00.000Z');

const from = (window: { from?: string; label?: string }, zone: string | undefined) =>
  resolveReportWindow(window, zone, NOW).from;

describe('resolveReportWindow — label names the window', () => {
  it('resolves each label to its start in the org timezone', () => {
    expect(from({ label: 'Today' }, 'UTC')).toBe('2026-07-29T00:00:00.000Z');
    expect(from({ label: 'This Week' }, 'UTC')).toBe('2026-07-27T00:00:00.000Z');
    expect(from({ label: 'This Month' }, 'UTC')).toBe('2026-07-01T00:00:00.000Z');
    expect(from({ label: 'Quarter' }, 'UTC')).toBe('2026-07-01T00:00:00.000Z');
    expect(from({ label: 'Year' }, 'UTC')).toBe('2026-01-01T00:00:00.000Z');
    expect(from({ label: 'All Time' }, 'UTC')).toBe(EPOCH);
  });

  it("uses the ORG's midnight, not the caller's", () => {
    // Kolkata's Wednesday begins 18:30Z Tuesday; New York's begins 04:00Z.
    expect(from({ label: 'Today' }, 'Asia/Kolkata')).toBe('2026-07-28T18:30:00.000Z');
    expect(from({ label: 'Today' }, 'America/New_York')).toBe('2026-07-29T04:00:00.000Z');
  });

  it('beats a from that disagrees — the label is the intent', () => {
    expect(from({ from: '2026-07-29T04:00:00.000Z', label: 'Today' }, 'UTC')).toBe(
      '2026-07-29T00:00:00.000Z',
    );
  });

  it('canonicalizes the label spelling on the way through', () => {
    const win = resolveReportWindow({ label: ' this week ' }, 'UTC', NOW);
    expect(win).toEqual({ label: 'This Week', from: '2026-07-27T00:00:00.000Z' });
  });
});

describe('resolveReportWindow — a label-less from snaps to the nearest start', () => {
  // Older desktop builds drop the label on the read path; their from is that
  // machine's local rendition of one of the six windows.
  it("a New York viewer's Today lands in the org's Today", () => {
    expect(resolveReportWindow({ from: '2026-07-29T04:00:00.000Z' }, 'UTC', NOW)).toEqual({
      label: 'Today',
      from: '2026-07-29T00:00:00.000Z',
    });
  });

  it("an IST device's Monday lands in the org's week", () => {
    expect(resolveReportWindow({ from: '2026-07-26T18:30:00.000Z' }, 'UTC', NOW)).toEqual({
      label: 'This Week',
      from: '2026-07-27T00:00:00.000Z',
    });
  });

  it('an exact canonical start resolves to itself', () => {
    expect(from({ from: '2026-07-27T00:00:00.000Z' }, 'UTC')).toBe('2026-07-27T00:00:00.000Z');
  });

  it('anything keyed near 1970 means all time', () => {
    expect(from({ from: '1970-01-01T00:00:00.000Z' }, 'UTC')).toBe(EPOCH);
    expect(from({ from: new Date(0).toISOString() }, 'UTC')).toBe(EPOCH);
  });
});

describe('resolveReportWindow — nothing to go on', () => {
  it('no from and no label is all time, as before', () => {
    expect(resolveReportWindow({}, 'UTC', NOW)).toEqual({ label: 'All Time', from: EPOCH });
  });

  it('an unparseable from is all time rather than a throw', () => {
    expect(from({ from: 'not-a-date' }, 'UTC')).toBe(EPOCH);
  });

  it('an unknown label falls through to the from', () => {
    expect(from({ from: '2026-07-29T04:00:00.000Z', label: 'Fortnight' }, 'UTC')).toBe(
      '2026-07-29T00:00:00.000Z',
    );
  });

  it('an unusable zone degrades to UTC rather than throwing', () => {
    expect(from({ label: 'Today' }, 'Not/AZone')).toBe('2026-07-29T00:00:00.000Z');
  });
});
