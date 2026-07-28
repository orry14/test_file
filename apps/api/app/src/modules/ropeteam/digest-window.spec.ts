import { digestWindowFrom } from './digest-window.js';

const at = (iso: string) => new Date(iso);

describe('digestWindowFrom', () => {
  it('returns Monday midnight UTC for a UTC org', () => {
    // Wednesday 30 July 2026, 14:00 UTC → Monday 27 July 00:00 UTC.
    expect(digestWindowFrom('UTC', at('2026-07-29T14:00:00.000Z'))).toBe(
      '2026-07-27T00:00:00.000Z',
    );
  });

  it('uses the org’s Monday, not the server’s', () => {
    // Asia/Kolkata is UTC+5:30, so their Monday starts 18:30 the Sunday before.
    expect(digestWindowFrom('Asia/Kolkata', at('2026-07-29T14:00:00.000Z'))).toBe(
      '2026-07-26T18:30:00.000Z',
    );
  });

  it('keeps Monday-morning work in the week it happened, not the one before', () => {
    // 03:00 Monday in Kolkata is still Sunday 21:30 UTC. Keying off UTC would
    // file that work under the PREVIOUS week — the exact off-by-one the history
    // floor already had to be taught about.
    const iso = digestWindowFrom('Asia/Kolkata', at('2026-07-26T21:30:00.000Z'));
    expect(iso).toBe('2026-07-26T18:30:00.000Z');
  });

  it('treats Sunday as the end of the week, not the start', () => {
    // Sunday 2 Aug 2026 belongs to the week beginning Monday 27 July.
    expect(digestWindowFrom('UTC', at('2026-08-02T23:00:00.000Z'))).toBe(
      '2026-07-27T00:00:00.000Z',
    );
  });

  it('returns Monday itself unchanged at the very start of the week', () => {
    expect(digestWindowFrom('UTC', at('2026-07-27T00:00:00.000Z'))).toBe(
      '2026-07-27T00:00:00.000Z',
    );
  });

  it('handles a zone behind UTC', () => {
    // America/New_York in July is UTC-4. Monday 00:00 there is 04:00 UTC.
    expect(digestWindowFrom('America/New_York', at('2026-07-29T14:00:00.000Z'))).toBe(
      '2026-07-27T04:00:00.000Z',
    );
  });

  it('falls back to UTC for a missing or unusable zone rather than throwing', () => {
    const expected = '2026-07-27T00:00:00.000Z';
    expect(digestWindowFrom(undefined, at('2026-07-29T14:00:00.000Z'))).toBe(expected);
    expect(digestWindowFrom('', at('2026-07-29T14:00:00.000Z'))).toBe(expected);
    expect(digestWindowFrom('Not/AZone', at('2026-07-29T14:00:00.000Z'))).toBe(expected);
  });

  it('is stable across a whole week — every day maps to the same bucket', () => {
    const days = [
      '2026-07-27T00:00:00.000Z',
      '2026-07-28T09:00:00.000Z',
      '2026-07-29T23:59:00.000Z',
      '2026-07-31T12:00:00.000Z',
      '2026-08-02T18:00:00.000Z',
    ];
    const keys = new Set(days.map((d) => digestWindowFrom('UTC', at(d))));
    expect([...keys]).toEqual(['2026-07-27T00:00:00.000Z']);
  });
});
